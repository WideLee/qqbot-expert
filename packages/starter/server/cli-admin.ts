import path from 'node:path';
import { AdminAuthManager } from './admin-auth.js';
import { FileSecretStore } from './secrets.js';
import { SqliteStorageAdapter } from './storage/sqlite.js';

const args = process.argv.slice(2);
function getFlagValue(flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : undefined;
}

const isLinkMode = args[0] === 'link' || args.includes('--link');
const isJson = args.includes('--json');
const port = Number(process.env.PORT) || 3210;
const baseUrl = (getFlagValue('--base-url') ?? `http://127.0.0.1:${port}`).replace(/\/+$/, '');
const ttlSec = Number(getFlagValue('--ttl') ?? 600);

const starterRoot = path.resolve(import.meta.dirname, '../..');
const defaultLocalDir = process.env.LOCAL_DIR
  ? path.resolve(process.env.LOCAL_DIR)
  : path.join(starterRoot, 'local');
const dbPath = process.env.DB_PATH ?? path.join(defaultLocalDir, 'qqbot.db');
const secretsPath = process.env.SECRETS_PATH ?? path.join(defaultLocalDir, 'secrets.json');

const storage = new SqliteStorageAdapter(dbPath);
const secrets = new FileSecretStore(secretsPath);
const auth = new AdminAuthManager(storage, secrets);

if (isLinkMode) {
  const initRes = auth.ensureInitialized();
  const magic = auth.issueMagicLoginToken(ttlSec);
  const magicUrl = `${baseUrl}/#magic=${magic.token}`;
  storage.close();

  if (isJson) {
    console.log(
      JSON.stringify({
        ok: true,
        url: magicUrl,
        baseUrl,
        username: magic.username,
        expiresInSec: magic.expiresInSec,
        initialCredentials: initRes.initialCredentials,
      }),
    );
  } else {
    const ttlLabel =
      magic.expiresInSec >= 60 && magic.expiresInSec % 60 === 0
        ? `${magic.expiresInSec / 60} 分钟`
        : `${magic.expiresInSec} 秒`;
    console.log('');
    console.log(`=== QQBot 控制台一键直达链接（一次性，有效 ${ttlLabel}）===`);
    console.log(`  一键直达链接: ${magicUrl}`);
    console.log(`  用户名: ${magic.username}`);
    if (initRes.initialCredentials) {
      console.log(`  首次初始密码: ${initRes.initialCredentials.password}`);
    }
    console.log(`  提示: 点开链接后会自动建立 7 天登录态并清掉地址栏凭证；链接失效后可重跑 npm run admin:link。`);
    console.log('');
  }
  process.exit(0);
}

const username = getFlagValue('--username');
const password = getFlagValue('--password');

if (password && (password.trim().length < 8 || password.length > 256)) {
  console.error('错误：自定义密码长度需在 8–256 位之间（且不能全为空格）');
  storage.close();
  process.exit(1);
}

const creds = auth.resetPassword({ username, password });
const magic = auth.issueMagicLoginToken(ttlSec);
const magicUrl = `${baseUrl}/#magic=${magic.token}`;
storage.close();

console.log('');
console.log('=== QQBot 控制台管理员密码已重置 ===');
console.log(`  数据目录: ${defaultLocalDir}`);
console.log(`  用户名: ${creds.username}`);
console.log(`  新密码: ${creds.password}`);
console.log(`  一键直达链接: ${magicUrl}`);
console.log('  提示: 旧的登录会话已全部失效，可直接点一键直达链接免输密码登录（运行中服务会自动读取新状态）。');
console.log('');
