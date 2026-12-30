import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import {
  QrBindStatus,
  buildLocalAdminAuthHeader,
  createQQBotUrlLink,
  createQrBindTask,
  decryptQrBindSecret,
  fetchQQBotInfo,
  getQQBotAccessToken,
  pollQrBindResult,
  resolveLocalDirs,
  tryLoadQrCode,
} from './_qqbot-mini.mjs';

const args = process.argv.slice(2);
function getFlagValue(flag, fallback) {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
}

const checkMode = args.includes('--check');
const watchMode = args.includes('--watch');
const noBgMode = args.includes('--no-bg');
const allowOffline = args.includes('--allow-offline');
const waitMode = args.includes('--wait');
const onceMode = args.includes('--once');
const bgPollTaskId = getFlagValue('--bg-poll', '');
const noAscii = args.includes('--no-ascii');
const port = Number(getFlagValue('--port', process.env.PORT ?? '3210'));
const timeoutSec = Math.max(15, Number(getFlagValue('--timeout', '300')) || 300);

const dirs = resolveLocalDirs(process.cwd());
const localDir = dirs.localDir;
const outPath = path.resolve(getFlagValue('--out', path.join(localDir, 'qr-bind.png')));
const experienceOutPath = path.resolve(getFlagValue('--experience-out', path.join(localDir, 'qr-experience.png')));
const dbPath = dirs.dbPath;
const secretsPath = dirs.secretsPath;
const pendingStatePath = path.join(localDir, 'pending-qr-bind.json');

const QRCode = tryLoadQrCode([dirs.starterDir, process.cwd(), path.resolve(import.meta.dirname, '../../..')]);

const QR_PNG_OPTIONS = { type: 'png', width: 320, margin: 2, color: { dark: '#000000', light: '#FFFFFF' } };

async function writeQrPng(text, targetPath) {
  if (!QRCode) return '';
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  await QRCode.toFile(targetPath, text, QR_PNG_OPTIONS);
  if (!fs.existsSync(targetPath) || fs.statSync(targetPath).size <= 200) return '';
  return targetPath;
}

function toRelativeIfInside(p) {
  if (!p) return '';
  const rel = path.relative(process.cwd(), p);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : p;
}

async function isBotServerHealthy(targetPort) {
  try {
    const res = await fetch(`http://127.0.0.1:${targetPort}/api/health`, { signal: AbortSignal.timeout(2000) });
    return res.ok;
  } catch {
    return false;
  }
}

async function ensureBotServerRunning() {
  if (allowOffline) return;
  if (await isBotServerHealthy(port)) return;
  console.log(
    `QR_SERVER_NOT_RUNNING ${JSON.stringify({
      event: 'QR_SERVER_NOT_RUNNING',
      port,
      startCommand: 'npm run bot:restart -w @qqbot/starter',
      message: '机器人服务尚未启动，请先启动服务（确认 /api/health 在线）后再生成绑定二维码，否则用户扫码后会一直停在「连接中」状态。',
    })}`,
  );
  process.exit(1);
}

function maskSecret(val) {
  if (!val) return '';
  if (val.length <= 6) return '••••••';
  return `${val.slice(0, 3)}••••••${val.slice(-3)}`;
}

function readPendingState() {
  if (!fs.existsSync(pendingStatePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(pendingStatePath, 'utf8'));
  } catch {
    return null;
  }
}

function writePendingState(state) {
  fs.mkdirSync(localDir, { recursive: true });
  fs.writeFileSync(pendingStatePath, JSON.stringify(state, null, 2), { mode: 0o600 });
}

function readExistingCredentials() {
  let appId = (process.env.QQBOT_APP_ID ?? '').trim();
  let appSecret = (process.env.QQBOT_SECRET_QQBOT_APP_SECRET ?? process.env.QQBOT_APP_SECRET ?? '').trim();

  if (!appId && fs.existsSync(dbPath)) {
    let db;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true });
      const row = db
        .prepare("SELECT value_json FROM module_kv WHERE namespace = 'core' AND key = 'runtime_config'")
        .get();
      if (row && typeof row.value_json === 'string') {
        const cfg = JSON.parse(row.value_json);
        if (typeof cfg?.appId === 'string') appId = cfg.appId.trim();
      }
    } catch {
      // ignore
    } finally {
      try {
        db?.close();
      } catch {
        // ignore
      }
    }
  }

  const standaloneCfg = path.join(localDir, 'app-config.json');
  if (!appId && fs.existsSync(standaloneCfg)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(standaloneCfg, 'utf8'));
      if (typeof cfg?.appId === 'string') appId = cfg.appId.trim();
    } catch {
      // ignore
    }
  }

  if (!appSecret && fs.existsSync(secretsPath)) {
    try {
      const secrets = JSON.parse(fs.readFileSync(secretsPath, 'utf8'));
      if (typeof secrets?.qqbot_app_secret === 'string') appSecret = secrets.qqbot_app_secret.trim();
    } catch {
      // ignore
    }
  }

  return { appId, appSecret };
}

function persistCredentials(appId, appSecret) {
  fs.mkdirSync(localDir, { recursive: true });

  // 1. Update secrets.json (mode 0600)
  let secrets = {};
  if (fs.existsSync(secretsPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(secretsPath, 'utf8'));
      if (parsed && typeof parsed === 'object') secrets = parsed;
    } catch {
      secrets = {};
    }
  }
  secrets.qqbot_app_secret = appSecret;
  fs.writeFileSync(secretsPath, JSON.stringify(secrets, null, 2), { mode: 0o600 });

  // 2. Update runtime_config in SQLite when running inside Starter (creates table only if missing)
  if (!dirs.isStarterRoot) {
    fs.writeFileSync(
      path.join(localDir, 'app-config.json'),
      JSON.stringify({ appId, transportMode: 'websocket', updatedAt: new Date().toISOString() }, null, 2),
      { mode: 0o600 },
    );
    return;
  }

  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS module_kv (
        namespace TEXT NOT NULL,
        key TEXT NOT NULL,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (namespace, key)
      );
    `);
    const existingRow = db
      .prepare("SELECT value_json FROM module_kv WHERE namespace = 'core' AND key = 'runtime_config'")
      .get();
    let cfg = {};
    if (existingRow && typeof existingRow.value_json === 'string') {
      try {
        cfg = JSON.parse(existingRow.value_json);
      } catch {
        cfg = {};
      }
    }
    const nextCfg = {
      ...cfg,
      appId,
      transportMode: 'websocket',
    };
    db.prepare(`
      INSERT INTO module_kv (namespace, key, value_json, updated_at)
      VALUES ('core', 'runtime_config', ?, ?)
      ON CONFLICT(namespace, key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
    `).run(JSON.stringify(nextCfg), new Date().toISOString());
  } finally {
    db.close();
  }
}

async function tryHotReload(appId, appSecret, targetPort) {
  if (!dirs.isStarterRoot) return false;
  try {
    const authHeader = buildLocalAdminAuthHeader(localDir);
    const res = await fetch(`http://127.0.0.1:${targetPort}/api/settings`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        ...(authHeader ? { Authorization: authHeader } : {}),
      },
      body: JSON.stringify({
        appId,
        appSecret,
        transportMode: 'websocket',
      }),
      signal: AbortSignal.timeout(3000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function finalizeCompletedBind({ taskId, key, polled, targetPort, expOutPath }) {
  const existing = readPendingState();
  if (existing && existing.taskId === taskId && existing.status === 'completed' && existing.result) {
    return existing.result;
  }

  const appSecret = decryptQrBindSecret(polled.botEncryptSecret, key);
  persistCredentials(polled.botAppId, appSecret);
  const hotReloaded = await tryHotReload(polled.botAppId, appSecret, targetPort);

  let botName = '';
  let shareUrl = '';
  let experienceQrPngPath = '';
  try {
    const token = await getQQBotAccessToken(polled.botAppId, appSecret);
    const info = await fetchQQBotInfo(token);
    botName = info?.username ?? '';
    shareUrl = info?.share_url ?? '';
    if (!shareUrl) {
      const linkData = await createQQBotUrlLink(token);
      if (linkData?.data?.url) {
        shareUrl = linkData.data.url;
      }
    }
    if (shareUrl && QRCode) {
      experienceQrPngPath = await writeQrPng(shareUrl, expOutPath);
    }
  } catch {
    // Non-fatal metadata fetch
  }

  const result = {
    event: 'QR_COMPLETED',
    appId: polled.botAppId,
    appSecretMasked: maskSecret(appSecret),
    userOpenid: polled.userOpenid,
    botName,
    shareUrl,
    experienceQrPngPath,
    secretsPath,
    hotReloaded,
  };

  // Strip ephemeral decryption key once finalized
  writePendingState({
    status: 'completed',
    taskId,
    completedAt: new Date().toISOString(),
    result,
  });

  return result;
}

function markTaskExpired(taskId) {
  const current = readPendingState();
  if (current && current.taskId === taskId && current.status === 'pending') {
    writePendingState({
      status: 'expired',
      taskId,
      expiredAt: new Date().toISOString(),
    });
  }
}

async function emitQrReady(task, extra = {}) {
  const qrPngPath = await writeQrPng(task.connectUrl, outPath);

  console.log(
    `QR_READY ${JSON.stringify({
      event: 'QR_READY',
      taskId: task.taskId,
      qrPngPath,
      qrRelativePath: toRelativeIfInside(qrPngPath),
      qrGenerated: Boolean(qrPngPath),
      connectUrl: task.connectUrl,
      standalone: !dirs.isStarterRoot,
      ...extra,
    })}`,
  );

  if (!noAscii) {
    if (QRCode) {
      try {
        const ascii = await QRCode.toString(task.connectUrl, { type: 'terminal', small: true });
        console.log(ascii);
      } catch {
        // ignore terminal render failure
      }
    }
    console.log(`手机 QQ 扫码绑定链接（约 10 秒完成）：${task.connectUrl}`);
  }
  return qrPngPath;
}

// --- Mode 1: Background silent poller (--bg-poll <taskId>) ---
if (bgPollTaskId) {
  const deadlineMs = Date.now() + timeoutSec * 1000;
  try {
    while (Date.now() < deadlineMs) {
      await new Promise((r) => setTimeout(r, 2000));
      const state = readPendingState();
      if (!state || state.taskId !== bgPollTaskId || state.status !== 'pending' || !state.key) {
        process.exit(0);
      }
      let polled;
      try {
        polled = await pollQrBindResult(bgPollTaskId);
      } catch {
        continue;
      }
      if (polled.status === QrBindStatus.COMPLETED) {
        await finalizeCompletedBind({
          taskId: bgPollTaskId,
          key: state.key,
          polled,
          targetPort: Number(state.port) || port,
          expOutPath: state.experienceOutPath || experienceOutPath,
        });
        process.exit(0);
      }
      if (polled.status === QrBindStatus.EXPIRED) {
        markTaskExpired(bgPollTaskId);
        process.exit(0);
      }
    }
    markTaskExpired(bgPollTaskId);
  } catch {
    // Silent background exit
  }
  process.exit(0);
}

// --- Mode 2: Non-blocking check (--check) ---
if (checkMode) {
  const state = readPendingState();
  if (!state) {
    const { appId, appSecret } = readExistingCredentials();
    if (appId && appSecret) {
      console.log(`QR_ALREADY_BOUND ${JSON.stringify({ event: 'QR_ALREADY_BOUND', appId })}`);
    } else {
      console.log(`QR_NONE ${JSON.stringify({ event: 'QR_NONE' })}`);
    }
    process.exit(0);
  }

  if (state.status === 'completed' && state.result) {
    console.log(`QR_COMPLETED ${JSON.stringify(state.result)}`);
    process.exit(0);
  }

  if (state.status === 'expired') {
    console.log(`QR_EXPIRED ${JSON.stringify({ event: 'QR_EXPIRED', taskId: state.taskId })}`);
    process.exit(0);
  }

  if (state.status === 'pending' && state.taskId && state.key) {
    try {
      const polled = await pollQrBindResult(state.taskId);
      if (polled.status === QrBindStatus.COMPLETED) {
        const result = await finalizeCompletedBind({
          taskId: state.taskId,
          key: state.key,
          polled,
          targetPort: Number(state.port) || port,
          expOutPath: state.experienceOutPath || experienceOutPath,
        });
        console.log(`QR_COMPLETED ${JSON.stringify(result)}`);
        process.exit(0);
      }
      if (polled.status === QrBindStatus.EXPIRED) {
        markTaskExpired(state.taskId);
        console.log(`QR_EXPIRED ${JSON.stringify({ event: 'QR_EXPIRED', taskId: state.taskId })}`);
        process.exit(0);
      }
    } catch {
      // Transient error: keep pending
    }
    console.log(
      `QR_PENDING ${JSON.stringify({
        event: 'QR_PENDING',
        taskId: state.taskId,
        connectUrl: state.connectUrl,
        qrPngPath: state.qrPngPath,
      })}`,
    );
    process.exit(0);
  }

  console.log(`QR_NONE ${JSON.stringify({ event: 'QR_NONE' })}`);
  process.exit(0);
}

// --- Mode 2.5: Background-task watch on existing pending QR task (--watch) ---
if (watchMode) {
  const initialState = readPendingState();
  if (!initialState) {
    const { appId, appSecret } = readExistingCredentials();
    if (appId && appSecret) {
      console.log(`QR_ALREADY_BOUND ${JSON.stringify({ event: 'QR_ALREADY_BOUND', appId })}`);
    } else {
      console.log(`QR_NONE ${JSON.stringify({ event: 'QR_NONE' })}`);
    }
    process.exit(0);
  }

  const targetTaskId = initialState.taskId;
  const deadlineMs = Date.now() + timeoutSec * 1000;
  while (Date.now() < deadlineMs) {
    const state = readPendingState();
    if (!state) {
      console.log(`QR_NONE ${JSON.stringify({ event: 'QR_NONE' })}`);
      process.exit(0);
    }
    if (state.taskId !== targetTaskId) {
      // Superseded by a newer QR code task
      console.log(`QR_SUPERSEDED ${JSON.stringify({ event: 'QR_SUPERSEDED', oldTaskId: targetTaskId, newTaskId: state.taskId })}`);
      process.exit(0);
    }
    if (state.status === 'completed' && state.result) {
      console.log(`QR_COMPLETED ${JSON.stringify(state.result)}`);
      process.exit(0);
    }
    if (state.status === 'expired') {
      console.log(`QR_EXPIRED ${JSON.stringify({ event: 'QR_EXPIRED', taskId: state.taskId })}`);
      process.exit(0);
    }
    if (state.status === 'pending' && state.taskId && state.key) {
      try {
        const polled = await pollQrBindResult(state.taskId);
        if (polled.status === QrBindStatus.COMPLETED) {
          const result = await finalizeCompletedBind({
            taskId: state.taskId,
            key: state.key,
            polled,
            targetPort: Number(state.port) || port,
            expOutPath: state.experienceOutPath || experienceOutPath,
          });
          console.log(`QR_COMPLETED ${JSON.stringify(result)}`);
          process.exit(0);
        }
        if (polled.status === QrBindStatus.EXPIRED) {
          markTaskExpired(state.taskId);
          console.log(`QR_EXPIRED ${JSON.stringify({ event: 'QR_EXPIRED', taskId: state.taskId })}`);
          process.exit(0);
        }
      } catch {
        // Transient network error: keep watching
      }
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  markTaskExpired(targetTaskId);
  console.log(`QR_TIMEOUT ${JSON.stringify({ event: 'QR_TIMEOUT', taskId: targetTaskId, timeoutSec })}`);
  process.exit(1);
}

// --- Mode 3: Blocking interactive wait (--wait) ---
if (waitMode) {
  await ensureBotServerRunning();
  let stopped = false;
  const stopHandler = () => {
    stopped = true;
  };
  process.on('SIGINT', stopHandler);
  process.on('SIGTERM', stopHandler);

  const deadlineMs = Date.now() + timeoutSec * 1000;
  try {
    while (!stopped && Date.now() < deadlineMs) {
      const task = await createQrBindTask({ source: 'qqbot-expert' });
      const qrPngPath = await emitQrReady(task);
      writePendingState({
        status: 'pending',
        taskId: task.taskId,
        key: task.key,
        connectUrl: task.connectUrl,
        qrPngPath,
        experienceOutPath,
        port,
        createdAt: new Date().toISOString(),
      });

      let expired = false;
      while (!stopped && Date.now() < deadlineMs) {
        await new Promise((r) => setTimeout(r, 2000));
        if (stopped) break;
        let polled;
        try {
          polled = await pollQrBindResult(task.taskId);
        } catch {
          continue;
        }
        if (polled.status === QrBindStatus.COMPLETED) {
          const result = await finalizeCompletedBind({
            taskId: task.taskId,
            key: task.key,
            polled,
            targetPort: port,
            expOutPath: experienceOutPath,
          });
          console.log(`QR_COMPLETED ${JSON.stringify(result)}`);
          process.exit(0);
        }
        if (polled.status === QrBindStatus.EXPIRED) {
          expired = true;
          markTaskExpired(task.taskId);
          console.log(`QR_EXPIRED ${JSON.stringify({ event: 'QR_EXPIRED', taskId: task.taskId })}`);
          break;
        }
      }
      if (!expired) break;
    }

    if (stopped) {
      console.log(`QR_CANCELLED ${JSON.stringify({ event: 'QR_CANCELLED' })}`);
      process.exit(130);
    }
    console.log(`QR_TIMEOUT ${JSON.stringify({ event: 'QR_TIMEOUT', timeoutSec })}`);
    process.exit(1);
  } catch (err) {
    console.error(`QR_ERROR ${JSON.stringify({ event: 'QR_ERROR', message: err instanceof Error ? err.message : String(err) })}`);
    process.exit(1);
  }
}

// --- Mode 4 (DEFAULT & --once): Non-blocking QR creation + detached background poller ---
await ensureBotServerRunning();
try {
  const task = await createQrBindTask({ source: 'qqbot-expert' });
  const qrPngPath = await writeQrPng(task.connectUrl, outPath);

  let pollerPid = null;
  if (!onceMode) {
    const state = {
      status: 'pending',
      taskId: task.taskId,
      key: task.key,
      connectUrl: task.connectUrl,
      qrPngPath,
      experienceOutPath,
      port,
      createdAt: new Date().toISOString(),
    };
    writePendingState(state);

    if (!noBgMode) {
      try {
        const selfScript = fileURLToPath(import.meta.url);
        const child = spawn(
          process.execPath,
          [
            selfScript,
            '--bg-poll',
            task.taskId,
            '--port',
            String(port),
            '--timeout',
            String(timeoutSec),
            '--experience-out',
            experienceOutPath,
          ],
          {
            cwd: process.cwd(),
            detached: true,
            windowsHide: true,
            stdio: 'ignore',
          },
        );
        child.unref();
        pollerPid = child.pid ?? null;
        writePendingState({ ...state, pollerPid });
      } catch {
        // Background spawn optional; --check / --watch still poll live
      }
    }
  }

  console.log(
    `QR_READY ${JSON.stringify({
      event: 'QR_READY',
      taskId: task.taskId,
      qrPngPath,
      qrRelativePath: toRelativeIfInside(qrPngPath),
      qrGenerated: Boolean(qrPngPath),
      connectUrl: task.connectUrl,
      standalone: !dirs.isStarterRoot,
      backgroundPollerPid: pollerPid,
      watchCommand: 'npm run login:chat -- --watch',
      checkCommand: 'npm run login:chat -- --check',
    })}`,
  );

  if (!noAscii) {
    if (QRCode) {
      try {
        const ascii = await QRCode.toString(task.connectUrl, { type: 'terminal', small: true });
        console.log(ascii);
      } catch {
        // ignore terminal render failure
      }
    }
    console.log(`手机 QQ 扫码绑定链接（约 10 秒完成）：${task.connectUrl}`);
  }
  process.exit(0);
} catch (err) {
  console.error(`QR_ERROR ${JSON.stringify({ event: 'QR_ERROR', message: err instanceof Error ? err.message : String(err) })}`);
  process.exit(1);
}
