import { BotRuntime } from './runtime.js';
import { listenStarterServer } from './index.js';
import { loadDiscoveredPlugins } from './plugin-loader.js';

async function main(): Promise<void> {
  const { modules, systemPlugins, failed } = await loadDiscoveredPlugins();
  for (const f of failed) {
    console.warn(`[starter] Plugin "${f.id}" skipped (${f.source}): ${f.error}`);
  }
  const runtime = new BotRuntime({ modules, systemPlugins, failedPlugins: failed });
  await runtime.start({ enableRealTimers: true });

  const port = Number(process.env.PORT ?? 3210);
  const started = await listenStarterServer({ runtime, port });
  const loadedSummary = modules.map((m) => m.id).join(',') || 'none';
  console.log(`QQBot Starter running at ${started.url} (mode=${runtime.getStatus().mode}, modules=${loadedSummary})`);
  if (started.initialAdminCredentials) {
    console.log('');
    console.log('=== QQBot 控制台首次启动初始管理员账号（仅显示一次）===');
    console.log(`  地址: ${started.url}`);
    console.log(`  用户名: ${started.initialAdminCredentials.username}`);
    console.log(`  初始密码: ${started.initialAdminCredentials.password}`);
    console.log('  提示: 登录后请尽快修改密码；忘记密码可运行 npm run admin:reset 重置。');
    console.log('');
  }

  const shutdown = async () => {
    await started.close();
    await runtime.stop();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

main().catch((err) => {
  console.error('[starter] fatal:', err);
  process.exit(1);
});
