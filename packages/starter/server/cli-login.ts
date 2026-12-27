import path from 'node:path';
import { startQrConnect } from '@qqbot/sdk';
import QRCode from 'qrcode';
import { FileSecretStore, maskSecretValue } from './secrets.js';
import { SqliteStorageAdapter } from './storage/sqlite.js';

const starterRoot = path.resolve(import.meta.dirname, '../..');
const dbPath = process.env.DB_PATH ?? path.join(starterRoot, 'local/qqbot.db');
const secretsPath = process.env.SECRETS_PATH ?? path.join(starterRoot, 'local/secrets.json');

console.log('正在向 QQ 开放平台申请扫码绑定二维码...\n');

await new Promise<void>((resolve, reject) => {
  startQrConnect(
    {
      onQrDisplayed(url) {
        void QRCode.toString(url, { type: 'terminal', small: true })
          .then((ascii) => {
            console.log(ascii);
            console.log('请使用手机 QQ 扫描上方二维码完成机器人创建/绑定。');
            console.log(`如果终端二维码显示错位，可直接打开链接：\n${url}\n`);
          })
          .catch(() => {
            console.log(`请打开以下链接并用手机 QQ 扫码绑定：\n${url}\n`);
          });
      },
      onQrExpired() {
        console.log('二维码已过期，正在自动刷新...\n');
      },
      onSuccess(creds) {
        const first = creds[0];
        if (!first) {
          reject(new Error('未获取到机器人凭证'));
          return;
        }
        const storage = new SqliteStorageAdapter(dbPath);
        const secrets = new FileSecretStore(secretsPath);
        const existing = storage.getModuleKv<Record<string, unknown>>('core', 'runtime_config') ?? {};
        storage.setModuleKv('core', 'runtime_config', {
          ...existing,
          appId: first.appId,
          transportMode: 'websocket',
        });
        secrets.setSecret('qqbot_app_secret', first.appSecret);
        storage.close();

        console.log('✅ 扫码绑定成功！');
        console.log(`   AppID:     ${first.appId}`);
        console.log(`   AppSecret: ${maskSecretValue(first.appSecret)}（已安全保存到 local/secrets.json）`);
        console.log('   运行通道:  WebSocket（本地直连）');
        console.log('\n下一步：运行 `npm run start:starter` 或重启控制台即可自动连接 QQ。');
        resolve();
      },
      onFailure(err) {
        reject(err);
      },
    },
    { source: 'qqbot-expert' },
  );
}).catch((err) => {
  console.error(`扫码绑定失败：${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});

process.exit(0);
