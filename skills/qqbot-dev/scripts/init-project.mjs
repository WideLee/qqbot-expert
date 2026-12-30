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
  'plugin-cli.mjs',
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
    'plugin:search': 'node scripts/qqbot/scripts/plugin-cli.mjs search',
    'plugin:audit': 'node scripts/qqbot/scripts/plugin-cli.mjs audit',
    'plugin:add': 'node scripts/qqbot/scripts/plugin-cli.mjs add',
    'plugin:list': 'node scripts/qqbot/scripts/plugin-cli.mjs list',
    'plugin:enable': 'node scripts/qqbot/scripts/plugin-cli.mjs enable',
    'plugin:disable': 'node scripts/qqbot/scripts/plugin-cli.mjs disable',
    'plugin:update': 'node scripts/qqbot/scripts/plugin-cli.mjs update',
    'plugin:remove': 'node scripts/qqbot/scripts/plugin-cli.mjs remove',
    'plugin:eject': 'node scripts/qqbot/scripts/plugin-cli.mjs eject',
    'plugin:scaffold': 'node scripts/qqbot/scripts/plugin-cli.mjs scaffold',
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
      build: 'npm run build -w @qqbot/sdk && npm run build -w @qqbot/starter && node packages/starter/scripts/build-plugins.mjs && npm run build:web -w @qqbot/starter',
      'build:plugins': 'node packages/starter/scripts/build-plugins.mjs',
      test: 'npm test -w @qqbot/sdk',
      'test:e2e': 'node packages/starter/dist/server/cli-e2e.js',
      'ui:check-colors': 'node packages/starter/scripts/check-color-tokens.mjs',
      'ui:check-buttons': 'node packages/starter/scripts/check-button-styles.mjs',
      'dev:starter': 'npm run dev -w @qqbot/starter',
      'start:starter': 'npm run start -w @qqbot/starter',
      'admin:link': 'npm run admin:link -w @qqbot/starter',
      'admin:reset': 'npm run admin:reset -w @qqbot/starter',
      login: 'npm run login -w @qqbot/starter',
      ...buildOpsScriptEntries(),
    },
  };
  fs.writeFileSync(pkgPath, `${JSON.stringify(cleanPkg, null, 2)}\n`, 'utf8');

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
