import path from 'node:path';
import { AdminAuthManager } from './admin-auth.js';
import { FileSecretStore } from './secrets.js';
import { SqliteStorageAdapter } from './storage/sqlite.js';

const args = process.argv.slice(2);
function getFlagValue(flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : undefined;
}

const starterRoot = path.resolve(import.meta.dirname, '../..');
const defaultLocalDir = process.env.LOCAL_DIR
  ? path.resolve(process.env.LOCAL_DIR)
  : path.join(starterRoot, 'local');
const dbPath = process.env.DB_PATH ?? path.join(defaultLocalDir, 'qqbot.db');
const secretsPath = process.env.SECRETS_PATH ?? path.join(defaultLocalDir, 'secrets.json');

const storage = new SqliteStorageAdapter(dbPath);
const secrets = new FileSecretStore(secretsPath);
const auth = new AdminAuthManager(storage, secrets);

const username = getFlagValue('--username');
const password = getFlagValue('--password');

if (password && (password.trim().length < 8 || password.length > 256)) {
  console.error('错误：自定义密码长度需在 8–256 位之间（且不能全为空格）');
  storage.close();
  process.exit(1);
}

const creds = auth.resetPassword({ username, password });
storage.close();

console.log('');
console.log('=== QQBot 控制台管理员密码已重置 ===');
console.log(`  数据目录: ${defaultLocalDir}`);
console.log(`  用户名: ${creds.username}`);
console.log(`  新密码: ${creds.password}`);
console.log('  提示: 旧的登录会话已全部失效，请在浏览器重新登录（运行中服务会自动读取新密码）。');
console.log('');
