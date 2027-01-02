import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const REPO_CONFIG_PATH = path.resolve(import.meta.dirname, '../repo.json');

function resolveFrameworkVersion() {
  const candidates = [
    path.resolve(import.meta.dirname, '../SKILL.md'),
    path.resolve(import.meta.dirname, '../../../package.json'),
  ];
  for (const file of candidates) {
    try {
      if (!fs.existsSync(file)) continue;
      const content = fs.readFileSync(file, 'utf8');
      if (file.endsWith('.json')) {
        const parsed = JSON.parse(content);
        if (parsed && typeof parsed.version === 'string' && parsed.version.trim()) {
          return parsed.version.trim();
        }
      } else {
        const m = content.match(/^\s*version:\s*["']?([^"'\s]+)["']?/m);
        if (m && m[1]) return m[1];
      }
    } catch {
      // fallback below
    }
  }
  return '0.3.1';
}

export const QQBOT_EXPERT_VERSION = resolveFrameworkVersion();
export const USER_AGENT = `QQBotExpert/${QQBOT_EXPERT_VERSION}`;

export function loadRepoConfig() {
  try {
    const raw = JSON.parse(fs.readFileSync(REPO_CONFIG_PATH, 'utf8'));
    if (raw && typeof raw.fullName === 'string') return raw;
  } catch {
    // Fallback below
  }
  return {
    owner: 'WideLee',
    repo: 'qqbot-expert',
    fullName: 'WideLee/qqbot-expert',
    defaultBranch: 'main',
    url: 'https://github.com/WideLee/qqbot-expert',
    cloneUrl: 'https://github.com/WideLee/qqbot-expert.git',
    issuesUrl: 'https://github.com/WideLee/qqbot-expert/issues',
    newIssueUrl: 'https://github.com/WideLee/qqbot-expert/issues/new',
    discussionsUrl: 'https://github.com/WideLee/qqbot-expert/discussions',
    newDiscussionUrl: 'https://github.com/WideLee/qqbot-expert/discussions/new',
    releasesApiUrl: 'https://api.github.com/repos/WideLee/qqbot-expert/releases/latest',
    supportAssistant: {
      name: 'QQ机器人开放平台小助手',
      uin: '3889000008',
      url: 'https://bot.q.qq.com/s/uckE84ipNe',
    },
  };
}

export function redactSecrets(text) {
  return String(text ?? '')
    .replace(/(clientSecret|appSecret|qqbot_app_secret|api_?key|admin_?access_?token|authorization)["']?\s*[:=]\s*["']?[^\s"',}]+/gi, '$1=***REDACTED***')
    .replace(/sk-[a-zA-Z0-9_-]{10,}/g, 'sk-***REDACTED***')
    .replace(/gh[pousr]_[a-zA-Z0-9_]{20,}/g, 'gh***REDACTED***')
    .replace(/QQBot\s+[a-zA-Z0-9._-]{12,}/gi, 'QQBot ***REDACTED***');
}

export function checkGhStatus() {
  const ver = spawnSync('gh', ['--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  if (ver.error || ver.status !== 0) {
    return { installed: false, authenticated: false };
  }
  const auth = spawnSync('gh', ['auth', 'status'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return {
    installed: true,
    authenticated: auth.status === 0,
  };
}

export function copyToClipboard(text) {
  const candidates =
    process.platform === 'darwin'
      ? [['pbcopy', []]]
      : process.platform === 'win32'
        ? [
            [
              'powershell',
              [
                '-NoProfile',
                '-Command',
                '[Console]::InputEncoding = [System.Text.Encoding]::UTF8; Set-Clipboard -Value ([Console]::In.ReadToEnd())',
              ],
            ],
            ['clip', []],
          ]
        : [
            ['wl-copy', []],
            ['xclip', ['-selection', 'clipboard']],
            ['xsel', ['--clipboard', '--input']],
          ];

  for (const [cmd, cmdArgs] of candidates) {
    const res = spawnSync(cmd, cmdArgs, { input: text, encoding: 'utf8', stdio: ['pipe', 'ignore', 'ignore'] });
    if (!res.error && res.status === 0) {
      return true;
    }
  }
  return false;
}

export function tryLoadQrCode(searchRoots = []) {
  for (const root of searchRoots) {
    if (!root) continue;
    const pkgPath = path.join(root, 'package.json');
    if (!fs.existsSync(pkgPath)) continue;
    try {
      const req = createRequire(pkgPath);
      return req('qrcode');
    } catch {
      // try next root
    }
  }
  return null;
}

export function resolveLocalDirs(cwd = process.cwd()) {
  const hasStarterRepo = fs.existsSync(path.join(cwd, 'packages/starter'));
  const starterDir = hasStarterRepo ? path.join(cwd, 'packages/starter') : cwd;
  const isStarterRoot =
    hasStarterRepo || fs.existsSync(path.join(cwd, 'dist/server/main.js')) || fs.existsSync(path.join(cwd, 'server/main.ts'));
  const localDir = isStarterRoot ? path.join(starterDir, 'local') : path.join(cwd, '.qqbot-local');
  return {
    hasStarterRepo,
    isStarterRoot,
    repoRoot: hasStarterRepo ? cwd : cwd,
    starterDir,
    localDir,
    dbPath: path.join(localDir, 'qqbot.db'),
    secretsPath: path.join(localDir, 'secrets.json'),
    pidPath: path.join(localDir, 'bot.pid'),
    logPath: path.join(localDir, 'bot.log'),
  };
}

function base64UrlEncode(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

export function buildLocalAdminAuthHeader(localDir) {
  const envToken = (process.env.ADMIN_ACCESS_TOKEN ?? '').trim();
  if (envToken) return `Bearer ${envToken}`;

  const secretsPath = path.join(localDir, 'secrets.json');
  if (!fs.existsSync(secretsPath)) return '';
  let sessionSecret = '';
  try {
    const secrets = JSON.parse(fs.readFileSync(secretsPath, 'utf8'));
    if (typeof secrets?.admin_session_secret === 'string' && secrets.admin_session_secret.length >= 32) {
      sessionSecret = secrets.admin_session_secret;
    }
  } catch {
    return '';
  }
  if (!sessionSecret) return '';

  let username = 'admin';
  let tokenVersion = 1;
  const dbPath = path.join(localDir, 'qqbot.db');
  if (fs.existsSync(dbPath)) {
    let db;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true });
      const row = db
        .prepare("SELECT value_json FROM module_kv WHERE namespace = 'core' AND key = 'admin_auth'")
        .get();
      if (row && typeof row.value_json === 'string') {
        const meta = JSON.parse(row.value_json);
        if (typeof meta?.username === 'string' && meta.username.trim()) username = meta.username.trim();
        if (Number.isInteger(meta?.tokenVersion) && meta.tokenVersion > 0) tokenVersion = meta.tokenVersion;
      }
    } catch {
      // fall back to defaults
    } finally {
      try {
        db?.close();
      } catch {
        // ignore
      }
    }
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = base64UrlEncode(JSON.stringify({ sub: username, ver: tokenVersion, iat: nowSec, exp: nowSec + 60 }));
  const signingInput = `${header}.${payload}`;
  const sig = base64UrlEncode(crypto.createHmac('sha256', sessionSecret).update(signingInput).digest());
  return `Bearer ${signingInput}.${sig}`;
}

// --- Zero-dependency QQBot QR Bind & OpenAPI helpers ---

export const QrBindStatus = {
  NONE: 0,
  PENDING: 1,
  COMPLETED: 2,
  EXPIRED: 3,
};

function getAuthHost(env = 'production') {
  return env === 'test' ? 'test.q.qq.com' : 'q.qq.com';
}

export function generateBindKey() {
  return crypto.randomBytes(32).toString('base64');
}

export function decryptQrBindSecret(encryptedBase64, keyBase64) {
  const key = Buffer.from(keyBase64, 'base64');
  const buf = Buffer.from(encryptedBase64, 'base64');
  if (key.length !== 32) {
    throw new Error(`Invalid bind key length: expected 32 bytes, got ${key.length}`);
  }
  if (buf.length <= 28) {
    throw new Error('Encrypted secret payload is too short');
  }
  const iv = buf.subarray(0, 12);
  const authTag = buf.subarray(buf.length - 16);
  const ciphertext = buf.subarray(12, buf.length - 16);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

export function buildQrConnectUrl(taskId, source = 'qqbot-expert') {
  return `https://q.qq.com/qqbot/openclaw/connect.html?task_id=${encodeURIComponent(taskId)}&source=${encodeURIComponent(source)}&_wv=2`;
}

async function postJson(url, body, headers = {}) {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'User-Agent': USER_AGENT,
      ...headers,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} from ${url}: ${text.slice(0, 200)}`);
  }
  return JSON.parse(text);
}

export async function createQrBindTask({ env = 'production', source = 'qqbot-expert' } = {}) {
  const host = getAuthHost(env);
  const key = generateBindKey();
  const data = await postJson(`https://${host}/lite/create_bind_task`, { key });
  if (data.retcode !== 0) {
    throw new Error(data.msg ?? `create_bind_task failed (retcode=${data.retcode})`);
  }
  const taskId = data.data?.task_id;
  if (!taskId) {
    throw new Error('create_bind_task: missing task_id');
  }
  return {
    taskId,
    key,
    connectUrl: buildQrConnectUrl(taskId, source),
  };
}

export async function pollQrBindResult(taskId, { env = 'production' } = {}) {
  const host = getAuthHost(env);
  const data = await postJson(`https://${host}/lite/poll_bind_result`, { task_id: taskId });
  if (data.retcode !== 0) {
    throw new Error(data.msg ?? `poll_bind_result failed (retcode=${data.retcode})`);
  }
  return {
    status: data.data?.status ?? QrBindStatus.NONE,
    botAppId: String(data.data?.bot_appid ?? ''),
    botEncryptSecret: data.data?.bot_encrypt_secret ?? '',
    userOpenid: data.data?.user_openid || undefined,
  };
}

export async function getQQBotAccessToken(appId, clientSecret) {
  const data = await postJson('https://bots.qq.com/app/getAppAccessToken', {
    appId,
    clientSecret,
  });
  if (!data.access_token) {
    throw new Error(data.message || '未能获取 QQBot access_token，请确认 AppID / AppSecret 有效。');
  }
  return data.access_token;
}

export async function fetchQQBotInfo(accessToken) {
  const response = await fetch('https://api.bot.qq.com/users/@me', {
    headers: {
      Authorization: `QQBot ${accessToken}`,
      Accept: 'application/json',
      'User-Agent': USER_AGENT,
    },
    signal: AbortSignal.timeout(10000),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`GET /users/@me HTTP ${response.status}: ${text.slice(0, 200)}`);
  }
  return JSON.parse(text);
}

export async function createQQBotUrlLink(accessToken, callbackData) {
  const body = callbackData ? { callback_data: callbackData.slice(0, 32) } : {};
  return postJson('https://api.bot.qq.com/v2/generate_url_link', body, {
    Authorization: `QQBot ${accessToken}`,
  });
}

export function resolveTarBin() {
  if (process.platform === 'win32') {
    const winTar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
    if (fs.existsSync(winTar)) {
      return { cmd: winTar, prefixArgs: [] };
    }
    return { cmd: 'tar', prefixArgs: ['--force-local'] };
  }
  return { cmd: 'tar', prefixArgs: [] };
}

export function extractTarGz(tarFile, extractDir, { stdio = 'inherit' } = {}) {
  fs.mkdirSync(extractDir, { recursive: true });
  const { cmd, prefixArgs } = resolveTarBin();
  execFileSync(cmd, [...prefixArgs, '-xzf', tarFile, '-C', extractDir], { stdio });
  const entries = fs.readdirSync(extractDir).filter((name) => !name.startsWith('.'));
  if (entries.length === 1) {
    const candidate = path.join(extractDir, entries[0]);
    if (fs.statSync(candidate).isDirectory()) {
      return candidate;
    }
  }
  return extractDir;
}

export async function resolveLatestGithubRef(repoConfig, timeoutMs = 4000) {
  try {
    const res = await fetch(repoConfig.releasesApiUrl, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': USER_AGENT,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.ok) {
      const data = await res.json();
      if (data && typeof data.tag_name === 'string' && data.tag_name.trim()) {
        return data.tag_name.trim();
      }
    }
  } catch {
    // Offline or no releases yet
  }
  return repoConfig.defaultBranch || 'main';
}

export async function fetchRepoSourceToTemp(repoConfig, ref, tempRoot, opts = {}) {
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 8000;
  const archiveCandidates = [
    `https://github.com/${repoConfig.fullName}/archive/refs/tags/${encodeURIComponent(ref)}.tar.gz`,
    `https://github.com/${repoConfig.fullName}/archive/refs/heads/${encodeURIComponent(ref)}.tar.gz`,
  ];

  let downloaded = false;
  const tarFile = path.join(tempRoot, 'source.tar.gz');
  for (const url of archiveCandidates) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': USER_AGENT },
        redirect: 'follow',
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) continue;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 100) continue;
      fs.writeFileSync(tarFile, buf);
      downloaded = true;
      break;
    } catch {
      // try next URL
    }
  }

  const extractDir = path.join(tempRoot, 'extracted');
  if (downloaded) {
    try {
      return extractTarGz(tarFile, extractDir);
    } catch {
      // Fallback to git clone below
    }
  }

  const cloneDir = path.join(tempRoot, 'cloned');
  execFileSync('git', ['clone', '--depth', '1', '--branch', ref, repoConfig.cloneUrl, cloneDir], {
    stdio: 'inherit',
    timeout: timeoutMs,
  });
  return cloneDir;
}
