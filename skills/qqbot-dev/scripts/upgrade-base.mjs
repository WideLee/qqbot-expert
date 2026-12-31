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
const offlineOnly = args.includes('--offline');
const timeoutSec = Math.max(2, Number(getFlagValue('--timeout', '8')) || 8);
const dryRun = args.includes('--dry-run');
const skipInstall = args.includes('--skip-install');

const sdkDir = path.join(targetDir, 'packages/sdk');
const starterDir = path.join(targetDir, 'packages/starter');
if (!fs.existsSync(sdkDir) || !fs.existsSync(starterDir)) {
  console.error(`目标目录不是 QQBot Starter 项目（缺少 packages/sdk 或 packages/starter）: ${targetDir}`);
  process.exit(1);
}

const baseMetaPath = path.join(targetDir, '.qqbot-base.json');
let currentMeta = { repo: repoConfig.fullName, ref: 'unknown', withExample: false };
if (fs.existsSync(baseMetaPath)) {
  try {
    currentMeta = { ...currentMeta, ...JSON.parse(fs.readFileSync(baseMetaPath, 'utf8')) };
  } catch {
    // keep default
  }
}

const SKIP_DIRS = new Set(['node_modules', 'dist', 'local', '.git', '.qqbot-local']);
const PRESERVED_FILES = [
  'packages/starter/server/main.ts',
  'packages/starter/server/cli-e2e.ts',
  'packages/starter/web/modules/registry.tsx',
];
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

const PLUGIN_PACKAGE_SCRIPTS = {
  'verify': 'node scripts/qqbot/scripts/verify-project.mjs',
  'admin:link': 'npm run admin:link -w @qqbot/starter',
  'build:plugins': 'node packages/starter/scripts/build-plugins.mjs',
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

function refreshProjectOpsScripts(destDir, sourceDir) {
  const opsRoot = path.join(destDir, 'scripts/qqbot');
  if (!fs.existsSync(opsRoot)) return false;

  const candidateSkillDir = fs.existsSync(path.join(sourceDir, 'skills/qqbot-dev/repo.json'))
    ? path.join(sourceDir, 'skills/qqbot-dev')
    : skillDir;

  const opsScriptsDir = path.join(opsRoot, 'scripts');
  const opsAssetsDir = path.join(opsRoot, 'assets');
  fs.mkdirSync(opsScriptsDir, { recursive: true });
  fs.mkdirSync(opsAssetsDir, { recursive: true });

  const repoJsonSrc = path.join(candidateSkillDir, 'repo.json');
  if (fs.existsSync(repoJsonSrc) && path.resolve(repoJsonSrc) !== path.resolve(path.join(opsRoot, 'repo.json'))) {
    fs.copyFileSync(repoJsonSrc, path.join(opsRoot, 'repo.json'));
  }

  const qrAssetSrc = path.join(candidateSkillDir, 'assets/qqbot-support-assistant-qr.png');
  const qrAssetDst = path.join(opsAssetsDir, 'qqbot-support-assistant-qr.png');
  if (fs.existsSync(qrAssetSrc) && path.resolve(qrAssetSrc) !== path.resolve(qrAssetDst)) {
    fs.copyFileSync(qrAssetSrc, qrAssetDst);
  }

  for (const scriptName of PROJECT_SCRIPTS) {
    const src = path.join(candidateSkillDir, 'scripts', scriptName);
    const dst = path.join(opsScriptsDir, scriptName);
    if (fs.existsSync(src) && path.resolve(src) !== path.resolve(dst)) {
      fs.copyFileSync(src, dst);
    }
  }
  return true;
}

let tempRoot = null;
let sourceDir = null;
let targetRef = requestedRef || '';
let sourceKind = 'local';

try {
  if (sourceOverride) {
    sourceDir = path.resolve(sourceOverride);
    if (!fs.existsSync(path.join(sourceDir, 'packages/starter'))) {
      throw new Error(`--source 目录缺少 packages/starter: ${sourceDir}`);
    }
    targetRef = requestedRef || 'local';
    sourceKind = 'local';
  } else if (offlineOnly) {
    if (!fs.existsSync(bundledTemplatePath)) {
      console.error(
        `未找到内置离线模板: ${bundledTemplatePath}\n` +
          '提示：新初始化的项目默认不重复拷贝离线模板包。请去掉 --offline 直接从 GitHub 升级，或通过 Skill 目录运行：\n' +
          '  node <skill-dir>/scripts/upgrade-base.mjs --offline --dir .',
      );
      process.exit(1);
    }
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'qqbot-upgrade-offline-'));
    console.log(`正在使用内置离线模板升级底座: ${bundledTemplatePath}`);
    sourceDir = extractTarGz(bundledTemplatePath, path.join(tempRoot, 'bundled'));
    targetRef = 'bundled';
    sourceKind = 'bundled';
  } else {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'qqbot-upgrade-'));
    const timeoutMs = timeoutSec * 1000;
    try {
      targetRef = requestedRef || (await resolveLatestGithubRef(repoConfig, Math.min(timeoutMs, 4000)));
      console.log(`正在拉取底座目标版本 (${repoConfig.fullName}@${targetRef}，超时 ${timeoutSec}s)...`);
      sourceDir = await fetchRepoSourceToTemp(repoConfig, targetRef, tempRoot, { timeoutMs });
      sourceKind = 'github';
    } catch (err) {
      if (!fs.existsSync(bundledTemplatePath)) {
        throw err;
      }
      console.warn(
        `GitHub 拉取失败（${err instanceof Error ? err.message : String(err)}），自动回退至内置离线模板...`,
      );
      sourceDir = extractTarGz(bundledTemplatePath, path.join(tempRoot, 'bundled'));
      targetRef = 'bundled';
      sourceKind = 'bundled-fallback';
    }
  }

  console.log(`当前底座版本: ${currentMeta.ref} -> 目标版本: ${targetRef} (${sourceKind})`);
  console.log('将严格保留: plugins/、旧版 modules/、packages/starter/local/ 以及现有自定义接线文件');

  if (dryRun) {
    console.log(`UPGRADE_DRY_RUN ${JSON.stringify({ dir: targetDir, from: currentMeta.ref, to: targetRef, sourceKind })}`);
    process.exit(0);
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupDir = path.join(targetDir, `.qqbot-backup-${stamp}`);
  fs.mkdirSync(path.join(backupDir, 'packages'), { recursive: true });
  fs.cpSync(sdkDir, path.join(backupDir, 'packages/sdk'), {
    recursive: true,
    filter: (p) => !['node_modules', 'dist'].includes(path.basename(p)),
  });
  fs.cpSync(starterDir, path.join(backupDir, 'packages/starter'), {
    recursive: true,
    filter: (p) => !['node_modules', 'dist', 'local'].includes(path.basename(p)),
  });

  // Preserve legacy manual wiring files only if they contain custom module imports
  const savedFiles = new Map();
  const changedUpstreamFiles = [];
  for (const rel of PRESERVED_FILES) {
    const abs = path.join(targetDir, rel);
    if (!fs.existsSync(abs)) continue;
    const text = fs.readFileSync(abs, 'utf8');
    const hasLegacyCustomWiring =
      (rel.endsWith('main.ts') || rel.endsWith('cli-e2e.ts') || rel.endsWith('registry.tsx')) &&
      /@qqbot\/module-|from\s+['"]\.\.\/\.\.\/\.\.\/\.\.\/(?:plugins|modules)\//.test(text);
    if (hasLegacyCustomWiring) {
      savedFiles.set(rel, Buffer.from(text, 'utf8'));
    }
  }

  // Replace SDK and Starter code while preserving local/
  const localDir = path.join(starterDir, 'local');
  const tempLocal = fs.existsSync(localDir) ? path.join(os.tmpdir(), `qqbot-local-preserve-${stamp}`) : null;
  if (tempLocal) {
    fs.cpSync(localDir, tempLocal, { recursive: true });
  }

  try {
    fs.rmSync(sdkDir, { recursive: true, force: true });
    fs.rmSync(starterDir, { recursive: true, force: true });
    copyCleanTree(path.join(sourceDir, 'packages/sdk'), sdkDir);
    copyCleanTree(path.join(sourceDir, 'packages/starter'), starterDir);
  } finally {
    if (tempLocal && fs.existsSync(tempLocal)) {
      fs.cpSync(tempLocal, localDir, { recursive: true });
      fs.rmSync(tempLocal, { recursive: true, force: true });
    }
  }

  for (const [rel, buf] of savedFiles.entries()) {
    const abs = path.join(targetDir, rel);
    const upstreamExists = fs.existsSync(abs);
    if (upstreamExists && !fs.readFileSync(abs).equals(buf)) {
      changedUpstreamFiles.push(rel);
    }
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, buf);
  }

  const opsScriptsRefreshed = refreshProjectOpsScripts(targetDir, sourceDir);

  // Ensure plugins/.gitkeep exists for unified plugins/ convention
  const pluginsDir = path.join(targetDir, 'plugins');
  if (!fs.existsSync(pluginsDir)) {
    fs.mkdirSync(pluginsDir, { recursive: true });
    fs.writeFileSync(path.join(pluginsDir, '.gitkeep'), '', 'utf8');
  }

  // Sync .dockerignore and Dockerfile safely (warn if legacy modules/ exists)
  const srcDockerIgnore = path.join(sourceDir, '.dockerignore');
  const dstDockerIgnore = path.join(targetDir, '.dockerignore');
  if (fs.existsSync(srcDockerIgnore) && !fs.existsSync(dstDockerIgnore)) {
    fs.copyFileSync(srcDockerIgnore, dstDockerIgnore);
  }
  const hasLegacyModulesDir = fs.existsSync(path.join(targetDir, 'modules'));
  for (const dfRel of ['Dockerfile', 'packages/starter/Dockerfile']) {
    const srcDf = path.join(sourceDir, dfRel);
    const dstDf = path.join(targetDir, dfRel);
    if (!fs.existsSync(srcDf)) continue;
    if (!fs.existsSync(dstDf)) {
      fs.mkdirSync(path.dirname(dstDf), { recursive: true });
      fs.copyFileSync(srcDf, dstDf);
    } else if (/COPY\s+modules\b/.test(fs.readFileSync(dstDf, 'utf8'))) {
      const bakTarget = path.join(backupDir, dfRel);
      fs.mkdirSync(path.dirname(bakTarget), { recursive: true });
      fs.copyFileSync(dstDf, bakTarget);
      fs.copyFileSync(srcDf, dstDf);
    }
  }

  // Merge missing workspaces, build script, and plugin:* scripts into package.json safely
  const rootPkgPath = path.join(targetDir, 'package.json');
  const addedScripts = [];
  let pkgChanged = false;
  if (fs.existsSync(rootPkgPath)) {
    try {
      const rootPkg = JSON.parse(fs.readFileSync(rootPkgPath, 'utf8'));
      if (Array.isArray(rootPkg.workspaces)) {
        if (!rootPkg.workspaces.includes('plugins/*')) {
          rootPkg.workspaces.push('plugins/*');
          pkgChanged = true;
        }
        if (hasLegacyModulesDir && !rootPkg.workspaces.includes('modules/*')) {
          rootPkg.workspaces.push('modules/*');
          pkgChanged = true;
        }
      }
      rootPkg.scripts = rootPkg.scripts && typeof rootPkg.scripts === 'object' ? rootPkg.scripts : {};
      if (
        typeof rootPkg.scripts.build === 'string' &&
        (!rootPkg.scripts.build.includes('build-plugins.mjs') ||
          !rootPkg.scripts.build.includes('build:web'))
      ) {
        rootPkg.scripts.build = 'npm run build -w @qqbot/sdk && npm run build -w @qqbot/starter && node packages/starter/scripts/build-plugins.mjs && npm run build:web -w @qqbot/starter';
        addedScripts.push('build');
        pkgChanged = true;
      }
      for (const [k, v] of Object.entries(PLUGIN_PACKAGE_SCRIPTS)) {
        if (!rootPkg.scripts[k]) {
          rootPkg.scripts[k] = v;
          addedScripts.push(k);
          pkgChanged = true;
        }
      }
      if (pkgChanged) {
        fs.writeFileSync(rootPkgPath, `${JSON.stringify(rootPkg, null, 2)}\n`, 'utf8');
      }
    } catch {
      // keep user package.json untouched on parse error
    }
  }

  const nextMeta = {
    ...currentMeta,
    repo: repoConfig.fullName,
    ref: targetRef,
    sourceKind,
    upgradedAt: new Date().toISOString(),
    lastBackupDir: path.basename(backupDir),
  };
  fs.writeFileSync(baseMetaPath, `${JSON.stringify(nextMeta, null, 2)}\n`, 'utf8');

  if (!skipInstall) {
    console.log('正在更新依赖（npm install）...');
    execSync('npm install', { cwd: targetDir, stdio: 'inherit' });
  }

  console.log(
    `\nUPGRADE_OK ${JSON.stringify({
      dir: targetDir,
      from: currentMeta.ref,
      to: targetRef,
      sourceKind,
      opsScriptsRefreshed,
      backupDir,
      changedUpstreamFiles,
    })}`,
  );
  if (changedUpstreamFiles.length > 0) {
    console.log('提示：以下旧版接线文件上游有更新，已按你的本地版本保留（新底座已支持插件自动发现，如无特殊定制可对照新版精简）：');
    for (const rel of changedUpstreamFiles) console.log(`  - ${rel}`);
  }
  if (addedScripts.length > 0) {
    console.log(`已自动补充/更新脚本：${addedScripts.join(', ')}`);
  }
  if (hasLegacyModulesDir) {
    console.log('提示：检测到旧版 modules/ 目录已完整保留。正式部署 CloudRun 前，请将 modules/<id> 迁入 plugins/<id> 以确保进入生产镜像。');
  }
  console.log('建议立即运行构建与无头回归测试：npm run build && npm test && npm run test:e2e');
} finally {
  if (tempRoot && fs.existsSync(tempRoot)) {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}
