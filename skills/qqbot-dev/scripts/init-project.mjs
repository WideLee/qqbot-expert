import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  extractTarGz,
  fetchRepoSourceToTemp,
  loadRepoConfig,
  resolveLatestGithubRef,
} from './_qqbot-mini.mjs';

const args = process.argv.slice(2);
function getFlagValue(flag, fallback) {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
}

const repoConfig = loadRepoConfig();
const skillDir = path.resolve(import.meta.dirname, '..');
const bundledTemplatePath = path.join(skillDir, 'assets/starter-template.tar.gz');
const targetDir = path.resolve(getFlagValue('--dir', process.cwd()));
const requestedRef = getFlagValue('--ref', '');
const sourceOverride = getFlagValue('--source', '');
const sourceKindOverride = getFlagValue('--source-kind', '');
const offlineOnly = args.includes('--offline');
const timeoutSec = Math.max(2, Number(getFlagValue('--timeout', '8')) || 8);
const withExample = args.includes('--with-example');
const skipInstall = args.includes('--skip-install');
const force = args.includes('--force');

const SKIP_DIRS = new Set(['node_modules', 'dist', 'local', '.git', '.qqbot-local']);
const PROJECT_SCRIPTS = [
  '_qqbot-mini.mjs',
  'chat-login.mjs',
  'share-qr.mjs',
  'lookup-wiki.mjs',
  'diagnose.mjs',
  'share-community.mjs',
  'verify-project.mjs',
  'upgrade-base.mjs',
];

function copyCleanTree(src, dest) {
  fs.cpSync(src, dest, {
    recursive: true,
    filter: (itemPath) => {
      const base = path.basename(itemPath);
      if (SKIP_DIRS.has(base)) return false;
      if (base.startsWith('._') || base === '.DS_Store') return false;
      if (base.endsWith('.db') || base.endsWith('.db-wal') || base.endsWith('.db-shm')) return false;
      if (base === 'secrets.json') return false;
      return true;
    },
  });
}

function copyProjectOpsScripts(destDir, preferredSkillDir) {
  const opsRoot = path.join(destDir, 'scripts/qqbot');
  const opsScriptsDir = path.join(opsRoot, 'scripts');
  const opsAssetsDir = path.join(opsRoot, 'assets');
  fs.mkdirSync(opsScriptsDir, { recursive: true });
  fs.mkdirSync(opsAssetsDir, { recursive: true });

  const pickSkillDir =
    preferredSkillDir && fs.existsSync(path.join(preferredSkillDir, 'repo.json'))
      ? preferredSkillDir
      : skillDir;

  const repoJsonSrc = path.join(pickSkillDir, 'repo.json');
  if (fs.existsSync(repoJsonSrc)) {
    fs.copyFileSync(repoJsonSrc, path.join(opsRoot, 'repo.json'));
  }

  const qrAssetSrc = path.join(pickSkillDir, 'assets/qqbot-support-assistant-qr.png');
  if (fs.existsSync(qrAssetSrc)) {
    fs.copyFileSync(qrAssetSrc, path.join(opsAssetsDir, 'qqbot-support-assistant-qr.png'));
  }

  for (const scriptName of PROJECT_SCRIPTS) {
    const src = path.join(pickSkillDir, 'scripts', scriptName);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(opsScriptsDir, scriptName));
    }
  }
}

function buildOpsScriptEntries() {
  return {
    'login:chat': 'node scripts/qqbot/scripts/chat-login.mjs',
    'share:qr': 'node scripts/qqbot/scripts/share-qr.mjs',
    'docs:lookup': 'node scripts/qqbot/scripts/lookup-wiki.mjs',
    doctor: 'node scripts/qqbot/scripts/diagnose.mjs',
    'report:issue': 'node scripts/qqbot/scripts/diagnose.mjs --github-issue',
    'share:community': 'node scripts/qqbot/scripts/share-community.mjs',
    verify: 'node scripts/qqbot/scripts/verify-project.mjs',
    'upgrade:base': 'node scripts/qqbot/scripts/upgrade-base.mjs',
  };
}

function writeCleanStarterFiles(destDir) {
  const pkgPath = path.join(destDir, 'package.json');
  const cleanPkg = {
    name: path.basename(destDir) || 'my-qqbot-app',
    private: true,
    version: '0.1.0',
    type: 'module',
    workspaces: ['packages/*', 'modules/*'],
    engines: {
      node: '>=22.5.0',
    },
    scripts: {
      build: 'npm run build -w @qqbot/sdk && npm run build -w @qqbot/starter && npm run build:web -w @qqbot/starter',
      test: 'npm test -w @qqbot/sdk',
      'test:e2e': 'node packages/starter/dist/server/cli-e2e.js',
      'ui:check-colors': 'node packages/starter/scripts/check-color-tokens.mjs',
      'ui:check-buttons': 'node packages/starter/scripts/check-button-styles.mjs',
      'dev:starter': 'npm run dev -w @qqbot/starter',
      'start:starter': 'npm run start -w @qqbot/starter',
      'admin:reset': 'npm run admin:reset -w @qqbot/starter',
      login: 'npm run login -w @qqbot/starter',
      ...buildOpsScriptEntries(),
    },
  };
  fs.writeFileSync(pkgPath, `${JSON.stringify(cleanPkg, null, 2)}\n`, 'utf8');

  fs.writeFileSync(
    path.join(destDir, 'packages/starter/server/main.ts'),
    `import { BotRuntime } from './runtime.js';
import { listenStarterServer } from './index.js';
import type { BotModule } from './types.js';

async function loadModules(): Promise<BotModule[]> {
  // 在这里静态注册你的业务模块，例如：
  // const mod = await import('@qqbot/module-my-feature');
  // return [mod.myFeatureModule];
  return [];
}

async function main(): Promise<void> {
  const modules = await loadModules();
  const runtime = new BotRuntime({ modules });
  await runtime.start({ enableRealTimers: true });

  const port = Number(process.env.PORT ?? 3210);
  const started = await listenStarterServer({ runtime, port });
  console.log(\`QQBot Starter running at \${started.url} (mode=\${runtime.getStatus().mode}, modules=\${modules.map((m) => m.id).join(',') || 'none'})\`);
  if (started.initialAdminCredentials) {
    console.log('');
    console.log('=== QQBot 控制台首次启动初始管理员账号（仅显示一次）===');
    console.log(\`  地址: \${started.url}\`);
    console.log(\`  用户名: \${started.initialAdminCredentials.username}\`);
    console.log(\`  初始密码: \${started.initialAdminCredentials.password}\`);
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
`,
    'utf8',
  );

  fs.writeFileSync(
    path.join(destDir, 'packages/starter/server/cli-e2e.ts'),
    `import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BotRuntime } from './runtime.js';
import { listenStarterServer } from './index.js';
import type { BotModule } from './types.js';

async function loadModules(): Promise<BotModule[]> {
  // 在这里接入你的业务模块 E2E 测试套件
  return [];
}

async function main(): Promise<void> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qqbot-e2e-'));
  const dbPath = path.join(tmpDir, 'e2e.db');
  const mediaDir = path.join(tmpDir, 'media');
  const secretsPath = path.join(tmpDir, 'secrets.json');

  const modules = await loadModules();
  const runtime = new BotRuntime({
    dbPath,
    mediaDir,
    secretsPath,
    modules,
    useSimulator: true,
  });

  await runtime.start({ enableRealTimers: false });
  const started = await listenStarterServer({ runtime, port: 0, host: '127.0.0.1', disableAuth: true });

  let passed = 0;
  let failed = 0;

  async function runCase(label: string, fn: () => Promise<void>): Promise<void> {
    try {
      await fn();
      passed += 1;
      console.log(\`  PASS  \${label}\`);
    } catch (err) {
      failed += 1;
      console.error(\`  FAIL  \${label}\`);
      console.error(\`        \${err instanceof Error ? err.stack ?? err.message : String(err)}\`);
    }
  }

  console.log(\`\\nRunning QQBot Headless E2E Suite (\${started.url})\`);

  await runCase('core: health and overview endpoints respond 200', async () => {
    const h = await fetch(\`\${started.url}/api/health\`);
    assert.equal(h.status, 200);
    const hj = (await h.json()) as { ok: boolean; status: { mode: string } };
    assert.equal(hj.ok, true);
    assert.equal(hj.status.mode, 'mock');

    const o = await fetch(\`\${started.url}/api/overview\`);
    assert.equal(o.status, 200);
  });

  const suites = runtime.getModuleE2ESuites();
  for (const suite of suites) {
    console.log(\`\\nModule: \${suite.moduleId} (\${suite.moduleName})\`);
    for (const testCase of suite.cases) {
      await runCase(\`\${suite.moduleId}: \${testCase.name}\`, () =>
        testCase.run({
          simulator: runtime.simulator,
          baseUrl: started.url,
          storage: runtime.storage,
          triggerSchedule: (modId, schId) => runtime.triggerSchedule(modId, schId),
          getClient: () => runtime.getClient(),
          listEvents: (filter) => runtime.storage.listEvents(filter),
        }),
      );
    }
  }

  await runCase('core: events API exposes recorded decision chain', async () => {
    const res = await fetch(\`\${started.url}/api/events?limit=50\`);
    assert.equal(res.status, 200);
    const json = (await res.json()) as { items: Array<{ decision: string }> };
    assert.ok(Array.isArray(json.items), 'Expected events items array');
    if (suites.length > 0) {
      assert.ok(json.items.length >= 1, 'Expected recorded events in observability store');
    }
  });

  await runCase('core: admin login, cookie auth, and session protection', async () => {
    const authDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qqbot-auth-e2e-'));
    const authRuntime = new BotRuntime({
      dbPath: path.join(authDir, 'auth.db'),
      mediaDir: path.join(authDir, 'media'),
      secretsPath: path.join(authDir, 'secrets.json'),
      modules: [],
      useSimulator: true,
    });
    await authRuntime.start({ enableRealTimers: false });
    const authServer = await listenStarterServer({ runtime: authRuntime, port: 0, host: '127.0.0.1' });
    try {
      const initCreds = authServer.initialAdminCredentials;
      assert.ok(initCreds && initCreds.username && initCreds.password.length >= 12);
      const unauth = await fetch(\`\${authServer.url}/api/overview\`);
      assert.equal(unauth.status, 401);
      const loginRes = await fetch(\`\${authServer.url}/api/auth/login\`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: initCreds.username, password: initCreds.password }),
      });
      assert.equal(loginRes.status, 200);
      const setCookie = loginRes.headers.get('set-cookie') ?? '';
      assert.ok(setCookie.includes('qqbot_session=') && /HttpOnly/i.test(setCookie));
      const authed = await fetch(\`\${authServer.url}/api/overview\`, {
        headers: { Cookie: setCookie.split(';')[0] },
      });
      assert.equal(authed.status, 200);
    } finally {
      await authServer.close();
      await authRuntime.stop();
      fs.rmSync(authDir, { recursive: true, force: true });
    }
  });

  await started.close();
  await runtime.stop();
  fs.rmSync(tmpDir, { recursive: true, force: true });

  console.log(\`\\nE2E Summary: \${passed} passed, \${failed} failed\\n\`);
  if (failed > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('[e2e] fatal:', err);
  process.exit(1);
});
`,
    'utf8',
  );

  fs.writeFileSync(
    path.join(destDir, 'packages/starter/web/modules/registry.tsx'),
    `import React from 'react';

export interface RegisteredModulePage {
  id: string;
  path: string;
  label: string;
  icon: React.ReactNode;
  component: React.FC;
}

// 在这里注册业务模块的侧边栏导航与管理端页面组件
export const REGISTERED_MODULE_PAGES: RegisteredModulePage[] = [];
`,
    'utf8',
  );

  fs.writeFileSync(
    path.join(destDir, 'packages/starter/Dockerfile'),
    `# CloudBase CloudRun production image for QQBot Starter
FROM node:22-slim AS builder
WORKDIR /app

COPY package.json tsconfig.base.json ./
COPY packages/sdk/package.json ./packages/sdk/
COPY packages/starter/package.json ./packages/starter/
COPY modules ./modules
RUN npm install

COPY packages ./packages
RUN npm run build

FROM node:22-slim AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8080
ENV HOST=0.0.0.0
ENV BOT_TRANSPORT=webhook
ENV PUBLIC_ADMIN_UI=false

RUN apt-get update && apt-get install -y --no-install-recommends fonts-noto-cjk && rm -rf /var/lib/apt/lists/*

COPY --from=builder /app /app
EXPOSE 8080
CMD ["node", "packages/starter/dist/server/main.js"]
`,
    'utf8',
  );

  fs.mkdirSync(path.join(destDir, 'modules'), { recursive: true });
  fs.writeFileSync(path.join(destDir, 'modules/.gitkeep'), '', 'utf8');
}

if (fs.existsSync(path.join(targetDir, 'packages/starter')) && !force) {
  console.error(`目标目录已存在 packages/starter: ${targetDir}（如需覆盖请加 --force，或升级请用 upgrade-base.mjs）`);
  process.exit(1);
}

let tempRoot = null;
let sourceDir = null;
let resolvedRef = requestedRef || 'local';
let sourceKind = 'local';

try {
  if (sourceOverride) {
    sourceDir = path.resolve(sourceOverride);
    if (!fs.existsSync(path.join(sourceDir, 'packages/starter'))) {
      throw new Error(`--source 目录缺少 packages/starter: ${sourceDir}`);
    }
    resolvedRef = requestedRef || 'local';
    sourceKind = 'local';
  } else if (offlineOnly) {
    if (!fs.existsSync(bundledTemplatePath)) {
      throw new Error(`未找到内置离线模板: ${bundledTemplatePath}（请先运行 npm run template:pack）`);
    }
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'qqbot-init-offline-'));
    console.log(`正在使用内置离线模板初始化底座: ${bundledTemplatePath}`);
    sourceDir = extractTarGz(bundledTemplatePath, path.join(tempRoot, 'bundled'));
    resolvedRef = 'bundled';
    sourceKind = 'bundled';
  } else {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'qqbot-init-'));
    const timeoutMs = timeoutSec * 1000;
    try {
      resolvedRef = requestedRef || (await resolveLatestGithubRef(repoConfig, Math.min(timeoutMs, 4000)));
      console.log(`正在从 GitHub (${repoConfig.fullName}@${resolvedRef}) 拉取底座源码（超时 ${timeoutSec}s）...`);
      sourceDir = await fetchRepoSourceToTemp(repoConfig, resolvedRef, tempRoot, { timeoutMs });
      sourceKind = 'github';
    } catch (err) {
      if (!fs.existsSync(bundledTemplatePath)) {
        throw err;
      }
      console.warn(
        `GitHub 拉取失败（${err instanceof Error ? err.message : String(err)}），自动无缝回退至内置离线模板...`,
      );
      sourceDir = extractTarGz(bundledTemplatePath, path.join(tempRoot, 'bundled'));
      resolvedRef = 'bundled';
      sourceKind = 'bundled-fallback';
    }
  }

  fs.mkdirSync(targetDir, { recursive: true });
  copyCleanTree(path.join(sourceDir, 'packages/sdk'), path.join(targetDir, 'packages/sdk'));
  copyCleanTree(path.join(sourceDir, 'packages/starter'), path.join(targetDir, 'packages/starter'));

  for (const fileName of ['tsconfig.base.json', '.gitignore', '.dockerignore', '.editorconfig', '.nvmrc']) {
    const srcFile = path.join(sourceDir, fileName);
    if (fs.existsSync(srcFile)) {
      fs.copyFileSync(srcFile, path.join(targetDir, fileName));
    }
  }

  const preferredSkillDir = fs.existsSync(path.join(sourceDir, 'skills/qqbot-dev/repo.json'))
    ? path.join(sourceDir, 'skills/qqbot-dev')
    : skillDir;
  copyProjectOpsScripts(targetDir, preferredSkillDir);

  const hasExampleModule = Boolean(withExample && fs.existsSync(path.join(sourceDir, 'modules/group-summary')));
  if (hasExampleModule) {
    copyCleanTree(path.join(sourceDir, 'modules/group-summary'), path.join(targetDir, 'modules/group-summary'));
    const srcPkg = JSON.parse(fs.readFileSync(path.join(sourceDir, 'package.json'), 'utf8'));
    srcPkg.name = path.basename(targetDir) || 'my-qqbot-app';
    const cleanedScripts = { ...(srcPkg.scripts ?? {}), ...buildOpsScriptEntries() };
    delete cleanedScripts['template:pack'];
    delete cleanedScripts['experts:sync'];
    delete cleanedScripts['init:project'];
    srcPkg.scripts = cleanedScripts;
    fs.writeFileSync(path.join(targetDir, 'package.json'), `${JSON.stringify(srcPkg, null, 2)}\n`, 'utf8');
  } else {
    if (withExample) {
      console.warn('提示：当前模板不包含示例模块 modules/group-summary，已自动初始化为干净底座。');
    }
    writeCleanStarterFiles(targetDir);
  }

  const baseMeta = {
    repo: repoConfig.fullName,
    ref: resolvedRef,
    sourceKind: sourceKindOverride || sourceKind,
    withExample: hasExampleModule,
    initializedAt: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(targetDir, '.qqbot-base.json'), `${JSON.stringify(baseMeta, null, 2)}\n`, 'utf8');

  if (!skipInstall) {
    console.log('正在安装依赖（npm install，仅拉取公共三方包，无需发布私有 npm）...');
    execSync('npm install', { cwd: targetDir, stdio: 'inherit' });
  }

  console.log(`\nINIT_OK ${JSON.stringify({ dir: targetDir, ...baseMeta })}`);
  console.log('下一步：');
  console.log(`  cd ${targetDir}`);
  if (skipInstall) console.log('  npm install');
  console.log('  npm run build && npm run start:starter');
  console.log('  常用运维命令已就绪: npm run login:chat / doctor / report:issue / share:qr / share:community / upgrade:base');
} finally {
  if (tempRoot && fs.existsSync(tempRoot)) {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}
