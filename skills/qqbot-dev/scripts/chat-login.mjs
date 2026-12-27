import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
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

const once = args.includes('--once');
const noAscii = args.includes('--no-ascii');
const port = Number(getFlagValue('--port', process.env.PORT ?? '3210'));
const timeoutSec = Math.max(15, Number(getFlagValue('--timeout', '300')) || 300);

const dirs = resolveLocalDirs(process.cwd());
const localDir = dirs.localDir;
const outPath = path.resolve(getFlagValue('--out', path.join(localDir, 'qr-bind.png')));
const experienceOutPath = path.resolve(getFlagValue('--experience-out', path.join(localDir, 'qr-experience.png')));
const dbPath = dirs.dbPath;
const secretsPath = dirs.secretsPath;

const QRCode = tryLoadQrCode([dirs.starterDir, process.cwd(), path.resolve(import.meta.dirname, '../../..')]);

function maskSecret(val) {
  if (!val) return '';
  if (val.length <= 6) return '••••••';
  return `${val.slice(0, 3)}••••••${val.slice(-3)}`;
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

async function tryHotReload(appId, appSecret) {
  if (!dirs.isStarterRoot) return false;
  try {
    const authHeader = buildLocalAdminAuthHeader(localDir);
    const res = await fetch(`http://127.0.0.1:${port}/api/settings`, {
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

let stopped = false;
const stopHandler = () => {
  stopped = true;
};
process.on('SIGINT', stopHandler);
process.on('SIGTERM', stopHandler);

const deadlineMs = Date.now() + timeoutSec * 1000;
fs.mkdirSync(path.dirname(outPath), { recursive: true });

try {
  while (!stopped && Date.now() < deadlineMs) {
    const task = await createQrBindTask({ source: 'qqbot-expert' });
    let qrPngPath = '';
    if (QRCode) {
      await QRCode.toFile(outPath, task.connectUrl, {
        type: 'png',
        width: 320,
        margin: 2,
      });
      qrPngPath = outPath;
    }

    console.log(
      `QR_READY ${JSON.stringify({
        event: 'QR_READY',
        taskId: task.taskId,
        qrPngPath,
        connectUrl: task.connectUrl,
        standalone: !dirs.isStarterRoot,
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

    if (once) {
      process.exit(0);
    }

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
        const appSecret = decryptQrBindSecret(polled.botEncryptSecret, task.key);
        persistCredentials(polled.botAppId, appSecret);
        const hotReloaded = await tryHotReload(polled.botAppId, appSecret);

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
            fs.mkdirSync(path.dirname(experienceOutPath), { recursive: true });
            await QRCode.toFile(experienceOutPath, shareUrl, {
              type: 'png',
              width: 320,
              margin: 2,
            });
            experienceQrPngPath = experienceOutPath;
          }
        } catch {
          // Non-fatal metadata fetch
        }

        console.log(
          `QR_COMPLETED ${JSON.stringify({
            event: 'QR_COMPLETED',
            appId: polled.botAppId,
            appSecretMasked: maskSecret(appSecret),
            userOpenid: polled.userOpenid,
            botName,
            shareUrl,
            experienceQrPngPath,
            secretsPath,
            hotReloaded,
          })}`,
        );
        process.exit(0);
      }

      if (polled.status === QrBindStatus.EXPIRED) {
        expired = true;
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
