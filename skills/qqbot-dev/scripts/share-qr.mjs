import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  createQQBotUrlLink,
  fetchQQBotInfo,
  getQQBotAccessToken,
  resolveLocalDirs,
  tryLoadQrCode,
} from './_qqbot-mini.mjs';

const args = process.argv.slice(2);
function getFlagValue(flag, fallback) {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
}

const noAscii = args.includes('--no-ascii');
const callbackData = getFlagValue('--callback', '');

const dirs = resolveLocalDirs(process.cwd());
const localDir = dirs.localDir;
const outPath = path.resolve(getFlagValue('--out', path.join(localDir, 'qr-experience.png')));
const dbPath = dirs.dbPath;
const secretsPath = dirs.secretsPath;

const QRCode = tryLoadQrCode([dirs.starterDir, process.cwd(), path.resolve(import.meta.dirname, '../../..')]);

function readCredentials() {
  let appId = process.env.QQBOT_APP_ID ?? '';
  let appSecret = process.env.QQBOT_SECRET_QQBOT_APP_SECRET ?? process.env.QQBOT_APP_SECRET ?? '';

  if (!appId && fs.existsSync(dbPath)) {
    let db;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true });
      const row = db
        .prepare("SELECT value_json FROM module_kv WHERE namespace = 'core' AND key = 'runtime_config'")
        .get();
      if (row && typeof row.value_json === 'string') {
        const cfg = JSON.parse(row.value_json);
        if (typeof cfg?.appId === 'string') appId = cfg.appId;
      }
    } catch {
      // ignore read errors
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
      if (typeof cfg?.appId === 'string') appId = cfg.appId;
    } catch {
      // ignore
    }
  }

  if (!appSecret && fs.existsSync(secretsPath)) {
    try {
      const secrets = JSON.parse(fs.readFileSync(secretsPath, 'utf8'));
      if (typeof secrets?.qqbot_app_secret === 'string') appSecret = secrets.qqbot_app_secret;
    } catch {
      // ignore parse errors
    }
  }

  return { appId: appId.trim(), appSecret: appSecret.trim() };
}

const { appId, appSecret } = readCredentials();
if (!appId || !appSecret) {
  console.error(
    `EXPERIENCE_QR_ERROR ${JSON.stringify({
      event: 'EXPERIENCE_QR_ERROR',
      message: '尚未绑定 QQ 机器人凭证，请先运行 npm run login:chat（或 node <skill>/scripts/chat-login.mjs）完成扫码绑定。',
    })}`,
  );
  process.exit(1);
}

try {
  const token = await getQQBotAccessToken(appId, appSecret);
  let botName = '';
  let shareUrl = '';
  let infoShareFallback = '';

  try {
    const info = await fetchQQBotInfo(token);
    botName = info?.username ?? '';
    infoShareFallback = info?.share_url ?? '';
    if (!callbackData && infoShareFallback) {
      shareUrl = infoShareFallback;
    }
  } catch {
    // fallback to generate_url_link below
  }

  if (!shareUrl) {
    try {
      const linkData = await createQQBotUrlLink(token, callbackData || undefined);
      if (linkData?.data?.url) {
        shareUrl = linkData.data.url;
      }
    } catch {
      // fallback to info share_url
    }
  }
  if (!shareUrl && infoShareFallback) {
    shareUrl = infoShareFallback;
  }

  if (!shareUrl) {
    throw new Error('未能获取到机器人分享链接，请确认凭证有效并稍后重试。');
  }

  let qrPngPath = '';
  if (QRCode) {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    await QRCode.toFile(outPath, shareUrl, {
      type: 'png',
      width: 320,
      margin: 2,
      color: { dark: '#000000', light: '#FFFFFF' },
    });
    if (fs.existsSync(outPath) && fs.statSync(outPath).size > 200) {
      qrPngPath = outPath;
    }
  }
  const relPath = qrPngPath ? path.relative(process.cwd(), qrPngPath) : '';
  const qrRelativePath = relPath && !relPath.startsWith('..') && !path.isAbsolute(relPath) ? relPath : qrPngPath;

  console.log(
    `EXPERIENCE_QR_READY ${JSON.stringify({
      event: 'EXPERIENCE_QR_READY',
      appId,
      botName,
      shareUrl,
      qrPngPath,
      qrRelativePath,
      qrGenerated: Boolean(qrPngPath),
    })}`,
  );

  if (!noAscii) {
    if (QRCode) {
      try {
        const ascii = await QRCode.toString(shareUrl, { type: 'terminal', small: true });
        console.log(ascii);
      } catch {
        // ignore terminal render failure
      }
    }
    console.log(`手机 QQ 扫码即可体验「${botName || appId}」或拉进你当群主的群：${shareUrl}`);
  }
} catch (err) {
  console.error(
    `EXPERIENCE_QR_ERROR ${JSON.stringify({
      event: 'EXPERIENCE_QR_ERROR',
      message: err instanceof Error ? err.message : String(err),
    })}`,
  );
  process.exit(1);
}
