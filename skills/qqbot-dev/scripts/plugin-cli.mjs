#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  extractTarGz,
  loadRepoConfig,
  resolveTarBin,
  USER_AGENT,
} from './_qqbot-mini.mjs';

const NPM_BIN = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const MAX_TARBALL_BYTES = 20 * 1024 * 1024;
const MAX_TAR_ENTRIES = 2000;
const MAX_TAR_UNCOMPRESSED_BYTES = 50 * 1024 * 1024;
const NPM_PKG_NAME_RE = /^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;
const SAFE_SEMVER_RANGE_RE = /^[0-9a-zA-Z.*^~>=<| -]{1,64}$/;
const GITHUB_SEG_RE = /^[A-Za-z0-9_.-]+$/;
const GITHUB_REF_RE = /^[A-Za-z0-9._/-]+$/;
const RESERVED_PLUGIN_IDS = new Set(['search', 'install', 'system']);

function resolveGithubToken() {
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN;
  if (process.env.GH_TOKEN) return process.env.GH_TOKEN;
  try {
    const res = spawnSync('gh', ['auth', 'token'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 3000,
    });
    if (res.status === 0 && res.stdout.trim()) {
      return res.stdout.trim();
    }
  } catch {
    // ignore
  }
  return '';
}

function officialPluginsRepoConfig(repoCfg) {
  const o = repoCfg?.officialPluginsRepo;
  return {
    fullName: o?.fullName || 'WideLee/qqbot-expert-plugins',
    defaultBranch: o?.defaultBranch || 'main',
    pluginsDir: o?.pluginsDir || 'plugins',
    registryPath: o?.registryPath || 'registry.json',
    url: o?.url || 'https://github.com/WideLee/qqbot-expert-plugins',
  };
}

function officialRepoFullName(repoCfg) {
  return officialPluginsRepoConfig(repoCfg).fullName;
}

const PLUGIN_ID_RE = /^[a-z][a-z0-9-]{1,40}$/;
const VALID_KINDS = new Set(['system', 'middleware', 'provider', 'feature']);
const CORE_PROTECTED_SECRETS = new Set([
  'qqbot_app_secret',
  'admin_session_secret',
  'admin_password_hash',
  'admin_access_token',
]);
const DEFAULT_GATES = ['dep-review', 'ignore-scripts', 'e2e-sandbox'];
const GITHUB_TOPIC = 'qqbot-expert-plugin';
const GITHUB_REGISTRY_TOPIC = 'qqbot-expert-registry';

const VALUE_FLAGS = new Set(['--dir', '--gates', '--kind', '--ref', '--query']);
const args = process.argv.slice(2);
const subcmd = args[0] && !args[0].startsWith('-') ? args[0] : 'help';
const positionals = [];
const booleanFlags = new Set();
const flagValues = new Map();
for (let i = subcmd === 'help' ? 0 : 1; i < args.length; i += 1) {
  const a = args[i];
  if (a === '--') {
    positionals.push(...args.slice(i + 1));
    break;
  }
  if (a.startsWith('--')) {
    const eqIdx = a.indexOf('=');
    if (eqIdx > 0) {
      const key = a.slice(0, eqIdx);
      const val = a.slice(eqIdx + 1);
      if (VALUE_FLAGS.has(key)) {
        flagValues.set(key, val);
      } else {
        booleanFlags.add(key);
      }
      continue;
    }
    if (VALUE_FLAGS.has(a) && i + 1 < args.length && !args[i + 1].startsWith('--')) {
      flagValues.set(a, args[i + 1]);
      i += 1;
      continue;
    }
    booleanFlags.add(a);
    continue;
  }
  positionals.push(a);
}

function hasFlag(flag) {
  return booleanFlags.has(flag);
}

function getFlagValue(flag, fallback = '') {
  return flagValues.has(flag) ? flagValues.get(flag) : fallback;
}

const jsonMode = hasFlag('--json');
const dryRun = hasFlag('--dry-run');
const skipE2E = hasFlag('--skip-e2e');
const skipBuild = hasFlag('--skip-build');
const purgeData = hasFlag('--purge-data');
const officialOnly = hasFlag('--official');
const communityOnly = hasFlag('--community');
const yesFlag = hasFlag('--yes');

function parseGates() {
  const raw = getFlagValue('--gates', '');
  if (!raw) return new Set(DEFAULT_GATES);
  return new Set(
    raw
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
}

function findWorkspaceRoot(startDir = process.cwd()) {
  const override = getFlagValue('--dir', '');
  if (override) return path.resolve(override);
  let current = path.resolve(startDir);
  for (let i = 0; i < 6; i += 1) {
    if (
      fs.existsSync(path.join(current, 'packages/starter')) &&
      fs.existsSync(path.join(current, 'package.json'))
    ) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return path.resolve(startDir);
}

function getLockPath(rootDir) {
  return path.join(rootDir, 'local/plugins.lock.json');
}

function readLock(rootDir) {
  const lockPath = getLockPath(rootDir);
  if (!fs.existsSync(lockPath)) {
    return { schemaVersion: 1, plugins: {} };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    return {
      schemaVersion: typeof parsed.schemaVersion === 'number' ? parsed.schemaVersion : 1,
      plugins: parsed.plugins && typeof parsed.plugins === 'object' ? parsed.plugins : {},
    };
  } catch {
    return { schemaVersion: 1, plugins: {} };
  }
}

function writeLock(rootDir, lock) {
  const lockPath = getLockPath(rootDir);
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  fs.writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`, 'utf8');
}

function readManifestFromDir(dirPath) {
  for (const name of ['qqbot-plugin.json', 'module.json']) {
    const p = path.join(dirPath, name);
    if (fs.existsSync(p)) {
      return {
        manifestPath: p,
        manifest: JSON.parse(fs.readFileSync(p, 'utf8')),
      };
    }
  }
  return null;
}

function sha256Buffer(buf) {
  return `sha256-${crypto.createHash('sha256').update(buf).digest('hex')}`;
}

function buildGithubHeaders() {
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': USER_AGENT,
  };
  const token = resolveGithubToken();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

const BUILTIN_SYSTEM_PLUGIN_IDS = new Set([
  'builtin-analytics',
  'builtin-conversations',
  'builtin-events',
  'builtin-schedules',
]);

function assertValidPluginId(id) {
  const trimmed = String(id ?? '').trim();
  if (!PLUGIN_ID_RE.test(trimmed)) {
    throw new Error(`非法插件 ID "${trimmed}"（仅支持小写字母、数字和连字符，长度 2–41）`);
  }
  if (RESERVED_PLUGIN_IDS.has(trimmed)) {
    throw new Error(`插件 ID "${trimmed}" 为系统保留名称，请更换其他 ID`);
  }
  return trimmed;
}

function validateSafeRelativeSubpath(rawPath) {
  const cleaned = String(rawPath ?? '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!cleaned) return '';
  if (cleaned.startsWith('/') || /^[a-zA-Z]:/.test(cleaned)) {
    throw new Error(`非法插件子路径（禁止绝对路径）：${rawPath}`);
  }
  const parts = cleaned.split('/').filter(Boolean);
  if (parts.some((p) => p === '..' || p === '.')) {
    throw new Error(`非法插件子路径（禁止包含 .. 或 .）：${rawPath}`);
  }
  return parts.join('/');
}

function validateNpmDep(name, version) {
  const n = String(name ?? '').trim();
  const v = String(version ?? '').trim();
  if (!NPM_PKG_NAME_RE.test(n) || n.startsWith('-')) {
    return { ok: false, reason: `非法 npm 包名："${n}"` };
  }
  if (!v || v === 'bundled') return { ok: true, spec: n };
  const lower = v.toLowerCase();
  if (
    v.startsWith('-') ||
    lower.startsWith('file:') ||
    lower.startsWith('link:') ||
    lower.startsWith('git+') ||
    lower.startsWith('git:') ||
    lower.startsWith('http:') ||
    lower.startsWith('https:') ||
    lower.startsWith('github:') ||
    lower.startsWith('npm:') ||
    lower.startsWith('workspace:') ||
    v.includes('/') ||
    v.includes('\\') ||
    v.includes('..') ||
    !SAFE_SEMVER_RANGE_RE.test(v)
  ) {
    return { ok: false, reason: `不安全的依赖版本声明 "${n}@${v}"（仅支持标准 semver 范围）` };
  }
  return { ok: true, spec: `${n}@${v}` };
}

function validateGithubRepoSegments(owner, repo, ref) {
  if (!GITHUB_SEG_RE.test(owner) || owner === '.' || owner === '..') {
    throw new Error(`非法的 GitHub owner：${owner}`);
  }
  const cleanRepo = repo.replace(/\.git$/i, '');
  if (!GITHUB_SEG_RE.test(cleanRepo) || cleanRepo === '.' || cleanRepo === '..') {
    throw new Error(`非法的 GitHub repo：${repo}`);
  }
  const cleanRef = ref || 'HEAD';
  if (cleanRef.startsWith('-') || !GITHUB_REF_RE.test(cleanRef) || cleanRef.split('/').includes('..')) {
    throw new Error(`非法的 GitHub ref：${cleanRef}`);
  }
  return { repo: `${owner}/${cleanRepo}`, ref: cleanRef };
}

function assertInsideDir(baseDir, targetPath) {
  const absBase = path.resolve(baseDir);
  const absTarget = path.resolve(targetPath);
  const baseWithSep = absBase.endsWith(path.sep) ? absBase : `${absBase}${path.sep}`;
  if (!absTarget.startsWith(baseWithSep)) {
    throw new Error(`非法路径操作（越界目标目录）：${targetPath}`);
  }
  return absTarget;
}

function safeCopyDir(src, dest) {
  if (fs.lstatSync(src).isSymbolicLink()) {
    throw new Error(`安全阻断：拒绝复制符号链接根目录：${src}`);
  }
  fs.cpSync(src, dest, {
    recursive: true,
    dereference: false,
    filter: (itemPath) => {
      try {
        if (fs.lstatSync(itemPath).isSymbolicLink()) return false;
      } catch {
        return false;
      }
      const base = path.basename(itemPath);
      if (base === 'node_modules' || base === '.git' || base === 'local' || base === '.DS_Store') return false;
      if (base.startsWith('._')) return false;
      if (base === 'secrets.json' || base.endsWith('.db') || base.endsWith('.db-wal') || base.endsWith('.db-shm')) {
        return false;
      }
      return true;
    },
  });
}

function verifyTarSafe(tarPath) {
  const { cmd, prefixArgs } = resolveTarBin();
  const verboseListing = execFileSync(cmd, [...prefixArgs, '-tvzf', tarPath], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 16 * 1024 * 1024,
  });
  let entryCount = 0;
  let totalBytes = 0;
  for (const line of verboseListing.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    entryCount += 1;
    if (entryCount > MAX_TAR_ENTRIES) {
      throw new Error(`Tarball 条目数超过上限（${MAX_TAR_ENTRIES}），已拒绝解压`);
    }
    const fileType = trimmed[0];
    if (fileType === 'l' || fileType === 'h' || fileType === 'b' || fileType === 'c' || fileType === 'p') {
      throw new Error(`Tarball 包含符号链接/硬链接/特殊设备条目，已拒绝解压：${trimmed}`);
    }
    const sizeMatch = trimmed.match(/^[d-][rwxstST-]{9}\S*\s+(?:\d+\s+\S+\s+\S+|\S+\/\S+)\s+(\d+)\s+/);
    if (sizeMatch) {
      totalBytes += Number(sizeMatch[1]) || 0;
      if (totalBytes > MAX_TAR_UNCOMPRESSED_BYTES) {
        throw new Error(`Tarball 解压后总大小超过上限（${MAX_TAR_UNCOMPRESSED_BYTES / (1024 * 1024)} MB），已拒绝解压`);
      }
    }
  }

  const nameListing = execFileSync(cmd, [...prefixArgs, '-tzf', tarPath], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 16 * 1024 * 1024,
  });
  for (const rawEntry of nameListing.split(/\r?\n/)) {
    const entry = rawEntry.replace(/\r$/, '');
    if (!entry) continue;
    if (entry.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(entry)) {
      throw new Error(`Tarball 包含绝对路径条目，已拒绝解压：${entry}`);
    }
    const parts = entry.split(/[\\/]/);
    if (parts.includes('..')) {
      throw new Error(`Tarball 包含路径穿越条目（..），已拒绝解压：${entry}`);
    }
  }
}

function collectFiles(dirPath, prefix = '', out = []) {
  if (!fs.existsSync(dirPath)) return out;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'local') {
      continue;
    }
    const abs = path.join(dirPath, entry.name);
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      collectFiles(abs, rel, out);
    } else if (entry.isFile()) {
      out.push({ abs, rel });
    }
  }
  return out;
}

export function auditPluginDirectory(dirPath, gates = new Set(DEFAULT_GATES)) {
  const blockers = [];
  const warnings = [];
  const notes = [];
  const externalDeps = [];
  const runtimeDeps = [];
  const outboundHosts = new Set();

  if (fs.existsSync(dirPath) && fs.lstatSync(dirPath).isSymbolicLink()) {
    blockers.push(`安全阻断：禁止使用符号链接作为插件根目录：${dirPath}`);
    return {
      ok: false,
      manifest: null,
      blockers,
      warnings,
      notes,
      externalDeps,
      outboundHosts: [],
      gates: Array.from(gates),
    };
  }

  const bundle = (() => {
    try {
      return readManifestFromDir(dirPath);
    } catch (err) {
      blockers.push(`插件清单 JSON 解析失败：${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  })();

  if (!bundle) {
    blockers.push('缺少插件清单文件（qqbot-plugin.json 或 module.json）');
    return {
      ok: false,
      manifest: null,
      blockers,
      warnings,
      notes,
      externalDeps,
      outboundHosts: [],
      gates: Array.from(gates),
    };
  }

  const m = bundle.manifest;
  const id = typeof m.id === 'string' ? m.id.trim() : '';
  if (!PLUGIN_ID_RE.test(id)) {
    blockers.push(`非法插件 ID "${id}"（仅支持小写字母、数字和连字符，长度 2–41）`);
  } else if (RESERVED_PLUGIN_IDS.has(id)) {
    blockers.push(`插件 ID "${id}" 为系统保留名称，请更换其他 ID`);
  }
  const kind = typeof m.kind === 'string' ? m.kind.trim() : 'feature';
  if (!VALID_KINDS.has(kind)) {
    blockers.push(`非法插件 kind："${kind}"（仅支持 system/middleware/provider/feature）`);
  }

  if (Array.isArray(m.secrets)) {
    for (const key of m.secrets) {
      const k = String(key ?? '').trim().toLowerCase();
      if (CORE_PROTECTED_SECRETS.has(k)) {
        blockers.push(`安全阻断：禁止在 manifest.secrets 中声明内核保留密钥 "${key}"`);
      }
    }
  }

  const pkgPath = path.join(dirPath, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      const scripts = pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {};
      for (const hook of ['preinstall', 'install', 'postinstall', 'prepare']) {
        if (typeof scripts[hook] === 'string' && scripts[hook].trim()) {
          const msg = `package.json 包含生命周期脚本 "${hook}": ${scripts[hook]}`;
          if (gates.has('ignore-scripts') || gates.has('strict-audit')) {
            blockers.push(`安全阻断：${msg}`);
          } else {
            warnings.push(msg);
          }
        }
      }
      const allDeps = {
        ...(pkg.dependencies && typeof pkg.dependencies === 'object' ? pkg.dependencies : {}),
        ...(pkg.devDependencies && typeof pkg.devDependencies === 'object' ? pkg.devDependencies : {}),
        ...(pkg.optionalDependencies && typeof pkg.optionalDependencies === 'object' ? pkg.optionalDependencies : {}),
      };
      const bundledDeps = Array.isArray(pkg.bundledDependencies)
        ? pkg.bundledDependencies
        : Array.isArray(pkg.bundleDependencies)
          ? pkg.bundleDependencies
          : [];
      for (const bName of bundledDeps) {
        if (typeof bName === 'string' && !allDeps[bName]) allDeps[bName] = 'bundled';
      }
      for (const [depName, depVer] of Object.entries(allDeps)) {
        if (depName.startsWith('@qqbot/')) continue;
        externalDeps.push({ name: depName, version: String(depVer) });
      }
      const installableDeps = {
        ...(pkg.dependencies && typeof pkg.dependencies === 'object' ? pkg.dependencies : {}),
        ...(pkg.optionalDependencies && typeof pkg.optionalDependencies === 'object' ? pkg.optionalDependencies : {}),
      };
      const HOST_PROVIDED = new Set(['react', 'react-dom', 'lucide-react']);
      for (const [depName, depVer] of Object.entries(installableDeps)) {
        if (depName.startsWith('@qqbot/') || HOST_PROVIDED.has(depName)) continue;
        const checked = validateNpmDep(depName, String(depVer));
        if (!checked.ok) {
          blockers.push(`安全阻断：${checked.reason}`);
        } else {
          runtimeDeps.push({ name: depName, version: String(depVer) });
        }
      }
      if (externalDeps.length > 0 && gates.has('dep-review')) {
        warnings.push(
          `该插件声明了 ${externalDeps.length} 个外部 npm 依赖：${externalDeps.map((d) => `${d.name}@${d.version}`).join(', ')}`,
        );
      }
    } catch (err) {
      warnings.push(`package.json 解析失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const files = collectFiles(dirPath);
  const sensitivePatterns = [
    { re: /secrets\.json/i, label: '引用 secrets.json' },
    { re: /qqbot\.db/i, label: '引用 qqbot.db' },
    { re: /~\/\.ssh|\/\.ssh\//i, label: '引用 SSH 密钥目录' },
    { re: /qqbot_app_secret|admin_session_secret|admin_password_hash|admin_access_token/i, label: '引用内核保留密钥名' },
    { re: /\bprocess\.env\b/, label: '读取环境变量 process.env' },
    { re: /\b(?:eval|Function)\s*\(/, label: '使用动态代码执行（eval / new Function）' },
    { re: /node:child_process|require\(['"]child_process['"]\)|from\s+['"]child_process['"]/, label: '引用 child_process 执行子进程' },
  ];

  const strictAudit = gates.has('strict-audit');
  for (const f of files) {
    if (!/\.(m?js|cjs|ts|tsx|jsx)$/.test(f.rel)) continue;
    const content = fs.readFileSync(f.abs, 'utf8');
    for (const pat of sensitivePatterns) {
      if (pat.re.test(content)) {
        const msg = `${f.rel} ${pat.label}`;
        if (pat.label.includes('保留密钥名')) {
          blockers.push(`安全阻断：${msg}`);
        } else if (strictAudit) {
          blockers.push(`严格门禁阻断：${msg}`);
        } else {
          warnings.push(msg);
        }
      }
    }
    const urlMatches = content.match(/https?:\/\/[a-zA-Z0-9.-]+/g) ?? [];
    for (const u of urlMatches) {
      try {
        const host = new URL(u).hostname;
        if (
          host &&
          host !== 'localhost' &&
          host !== '127.0.0.1' &&
          host !== 'example.com' &&
          host !== 'api.bot.qq.com' &&
          host !== 'github.com'
        ) {
          outboundHosts.add(host);
        }
      } catch {
        // ignore invalid url match
      }
    }
  }

  if (outboundHosts.size > 0) {
    const hostList = Array.from(outboundHosts).sort();
    const declaredOutbound = Boolean(m.permissions?.networkOutbound);
    const msg = `检测到外部域名引用：${hostList.join(', ')}`;
    if (strictAudit && !declaredOutbound) {
      blockers.push(`严格门禁阻断：插件未声明 networkOutbound 权限，但${msg}`);
    } else {
      notes.push(msg);
    }
  }

  return {
    ok: blockers.length === 0,
    manifest: m,
    blockers,
    warnings,
    notes,
    externalDeps,
    runtimeDeps,
    outboundHosts: Array.from(outboundHosts).sort(),
    gates: Array.from(gates),
  };
}

function parsePluginSpec(spec, repoCfg) {
  const trimmed = String(spec ?? '').trim();
  if (!trimmed) throw new Error('请指定插件名称、GitHub 仓库或本地路径');

  // Local directory
  if (
    trimmed.startsWith('.') ||
    trimmed.startsWith('/') ||
    /^[a-zA-Z]:[\\/]/.test(trimmed) ||
    fs.existsSync(path.resolve(trimmed))
  ) {
    return { kind: 'local', localPath: path.resolve(trimmed) };
  }

  // Full GitHub URL
  const urlMatch = trimmed.match(
    /^https?:\/\/github\.com\/([^/]+)\/([^/#?]+)(?:\/tree\/([^/]+)(?:\/(.+))?)?/i,
  );
  if (urlMatch) {
    const validated = validateGithubRepoSegments(urlMatch[1], urlMatch[2], urlMatch[3] || 'HEAD');
    const subpath = validateSafeRelativeSubpath(urlMatch[4] || '');
    return {
      kind: 'github',
      source:
        validated.repo.toLowerCase() === officialRepoFullName(repoCfg).toLowerCase()
          ? 'official'
          : 'community',
      repo: validated.repo,
      ref: validated.ref,
      subpath,
    };
  }

  // Official short name (e.g. "group-summary") -> official plugins repo
  if (PLUGIN_ID_RE.test(trimmed)) {
    const off = officialPluginsRepoConfig(repoCfg);
    const refVal = getFlagValue('--ref', off.defaultBranch);
    const validated = validateGithubRepoSegments(off.fullName.split('/')[0], off.fullName.split('/')[1], refVal);
    return {
      kind: 'github',
      source: 'official',
      repo: validated.repo,
      ref: validated.ref,
      subpath: `${off.pluginsDir}/${trimmed}`,
      officialId: trimmed,
    };
  }

  // owner/repo[/subpath][@ref]
  let ref = getFlagValue('--ref', 'HEAD');
  let mainPart = trimmed;
  const atIdx = trimmed.lastIndexOf('@');
  if (atIdx > 0) {
    mainPart = trimmed.slice(0, atIdx);
    ref = trimmed.slice(atIdx + 1) || 'HEAD';
  }
  const segs = mainPart.split('/').filter(Boolean);
  if (segs.length >= 2) {
    const validated = validateGithubRepoSegments(segs[0], segs[1], ref);
    const subpath = validateSafeRelativeSubpath(segs.slice(2).join('/'));
    return {
      kind: 'github',
      source:
        validated.repo.toLowerCase() === officialRepoFullName(repoCfg).toLowerCase()
          ? 'official'
          : 'community',
      repo: validated.repo,
      ref: validated.ref,
      subpath,
    };
  }

  throw new Error(`无法识别的插件来源："${spec}"（支持官方短名、owner/repo[@ref][/subpath]、GitHub URL 或本地路径）`);
}

function parseRegistryPluginsArray(reg, repoFullName, defaultBranch, pluginsDirFallback, { source, stars, official }) {
  const out = [];
  if (!Array.isArray(reg?.plugins)) return out;
  for (const item of reg.plugins) {
    const id = typeof item?.id === 'string' ? item.id.trim() : '';
    if (!id || !PLUGIN_ID_RE.test(id) || RESERVED_PLUGIN_IDS.has(id)) continue;
    let subpath = '';
    try {
      subpath = validateSafeRelativeSubpath(item.path || `${pluginsDirFallback}/${id}`);
    } catch {
      continue;
    }
    if (!subpath) continue;
    let itemRepo = repoFullName;
    if (typeof item.repo === 'string' && item.repo.trim()) {
      try {
        const parts = item.repo.trim().split('/');
        if (parts.length === 2) {
          itemRepo = validateGithubRepoSegments(parts[0], parts[1], defaultBranch).repo;
        }
      } catch {
        continue;
      }
    }
    const name = item.name || id;
    const desc = item.description || '';
    const tags = Array.isArray(item.tags) ? item.tags.join(' ') : '';
    out.push({
      id,
      name,
      description: desc,
      tags,
      version: item.version || '0.1.0',
      kind: VALID_KINDS.has(item.kind) ? item.kind : 'feature',
      source,
      repo: itemRepo,
      subpath,
      installSpec: official ? id : `${itemRepo}/${subpath}`,
      registryRepo: official ? undefined : repoFullName,
      author: item.author || (official ? 'WideLee' : repoFullName.split('/')[0] || ''),
      stars: typeof stars === 'number' ? stars : null,
      updatedAt: reg.updatedAt || null,
      homepage: `https://github.com/${itemRepo}/tree/${defaultBranch}/${subpath}`,
      hasManifest: true,
    });
  }
  return out;
}

async function fetchOfficialRegistryIndex(off) {
  try {
    const regUrl = `https://raw.githubusercontent.com/${off.fullName}/${off.defaultBranch}/${off.registryPath}`;
    const regRes = await fetch(regUrl, {
      headers: { 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(5000),
    });
    if (!regRes.ok) return { reg: null, offline: false };
    const reg = await regRes.json();
    if (!Array.isArray(reg?.plugins)) return { reg: null, offline: false };
    return { reg, offline: false };
  } catch {
    return { reg: null, offline: true };
  }
}

async function fetchOfficialPlugins(repoCfg, query) {
  const results = [];
  const q = query.toLowerCase();
  const seen = new Set();
  const off = officialPluginsRepoConfig(repoCfg);

  // Layer-1 repository index: fetch registry.json in 1 single request (avoids GitHub API rate limits)
  let registryLoaded = false;
  let offline = false;
  const { reg, offline: regOffline } = await fetchOfficialRegistryIndex(off);
  if (reg) {
    registryLoaded = true;
    const parsedItems = parseRegistryPluginsArray(reg, off.fullName, off.defaultBranch, off.pluginsDir, {
      source: 'official',
      stars: null,
      official: true,
    });
    for (const item of parsedItems) {
      if (seen.has(item.id)) continue;
      const haystack = `${item.id} ${item.name} ${item.description} ${item.tags || ''}`.toLowerCase();
      if (q && !haystack.includes(q)) continue;
      seen.add(item.id);
      const { tags: _tags, ...clean } = item;
      results.push(clean);
    }
  } else if (regOffline) {
    offline = true;
  }

  // Fallback: scan official repo plugins/ directory via GitHub API if registry.json unavailable
  if (!registryLoaded) {
    try {
      const res = await fetch(`https://api.github.com/repos/${off.fullName}/contents/${off.pluginsDir}`, {
        headers: buildGithubHeaders(),
        signal: AbortSignal.timeout(5000),
      });
      if (res.ok) {
        offline = false;
        const items = await res.json();
        if (Array.isArray(items)) {
          for (const item of items) {
            if (item.type !== 'dir' || seen.has(item.name)) continue;
            let manifest = null;
            for (const fname of ['qqbot-plugin.json', 'module.json']) {
              const rawRes = await fetch(
                `https://raw.githubusercontent.com/${off.fullName}/${off.defaultBranch}/${off.pluginsDir}/${item.name}/${fname}`,
                { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(4000) },
              ).catch(() => null);
              if (rawRes?.ok) {
                manifest = await rawRes.json().catch(() => null);
                if (manifest) break;
              }
            }
            const id = typeof manifest?.id === 'string' ? manifest.id.trim() : item.name;
            if (!PLUGIN_ID_RE.test(id) || RESERVED_PLUGIN_IDS.has(id) || seen.has(id)) continue;
            const name = manifest?.name || item.name;
            const desc = manifest?.description || '';
            if (q && !`${id} ${name} ${desc}`.toLowerCase().includes(q)) continue;
            seen.add(id);
            results.push({
              id,
              name,
              description: desc,
              version: manifest?.version || '0.1.0',
              kind: manifest?.kind || 'feature',
              source: 'official',
              repo: off.fullName,
              subpath: `${off.pluginsDir}/${item.name}`,
              installSpec: id,
              author: manifest?.author || 'WideLee',
              stars: null,
              updatedAt: null,
              homepage: item.html_url || `${off.url}/tree/${off.defaultBranch}/${off.pluginsDir}/${item.name}`,
              hasManifest: Boolean(manifest),
            });
          }
        }
      }
    } catch {
      offline = true;
    }
  }

  return { items: results, offline };
}

async function searchCommunityRegistryPlugins(query, officialFullNameLower) {
  const q = query.trim().toLowerCase();
  const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(`topic:${GITHUB_REGISTRY_TOPIC}`)}&sort=stars&order=desc&per_page=10`;
  try {
    const res = await fetch(url, {
      headers: buildGithubHeaders(),
      signal: AbortSignal.timeout(6000),
    });
    if (res.status === 403 || res.status === 429) {
      return { items: [], registryRepos: new Set(), offline: false, rateLimited: true };
    }
    if (!res.ok) {
      return { items: [], registryRepos: new Set(), offline: true, rateLimited: false };
    }
    const json = await res.json();
    const repos = Array.isArray(json.items) ? json.items : [];
    const items = [];
    const registryRepos = new Set();

    await Promise.all(
      repos.map(async (r) => {
        const fullName = String(r.full_name || '').trim();
        if (!fullName) return;
        const lower = fullName.toLowerCase();
        registryRepos.add(lower);
        // Official plugins repo is fetched directly via repo.json; skip duplicate expansion
        if (lower === officialFullNameLower) return;
        const branch = r.default_branch || 'main';
        try {
          const regRes = await fetch(
            `https://raw.githubusercontent.com/${fullName}/${encodeURIComponent(branch)}/registry.json`,
            { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(4000) },
          );
          if (!regRes.ok) return;
          const reg = await regRes.json();
          const expanded = parseRegistryPluginsArray(reg, fullName, branch, 'plugins', {
            source: 'community',
            stars: typeof r.stargazers_count === 'number' ? r.stargazers_count : 0,
            official: false,
          });
          for (const entry of expanded) {
            const haystack = `${entry.id} ${entry.name} ${entry.description} ${entry.tags || ''} ${fullName}`.toLowerCase();
            if (q && !haystack.includes(q)) continue;
            const { tags: _tags, ...clean } = entry;
            items.push(clean);
          }
        } catch {
          // skip unreachable community registry
        }
      }),
    );

    return { items, registryRepos, offline: false, rateLimited: false };
  } catch {
    return { items: [], registryRepos: new Set(), offline: true, rateLimited: false };
  }
}

async function searchCommunityPlugins(query, excludedRepos = new Set()) {
  const parts = [`topic:${GITHUB_TOPIC}`];
  if (query.trim()) parts.push(query.trim());
  const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(parts.join(' '))}&sort=stars&order=desc&per_page=15`;
  try {
    const res = await fetch(url, {
      headers: buildGithubHeaders(),
      signal: AbortSignal.timeout(6000),
    });
    if (res.status === 403 || res.status === 429) {
      return { items: [], offline: false, rateLimited: true };
    }
    if (!res.ok) {
      return { items: [], offline: true, rateLimited: false };
    }
    const json = await res.json();
    const repos = Array.isArray(json.items) ? json.items : [];
    const items = [];
    for (const r of repos) {
      const fullName = String(r.full_name || '').trim();
      if (!fullName || excludedRepos.has(fullName.toLowerCase())) continue;
      items.push({
        id: r.name,
        name: r.name,
        description: r.description || '',
        version: 'latest',
        kind: 'feature',
        source: 'community',
        repo: fullName,
        subpath: '',
        installSpec: fullName,
        author: r.owner?.login || '',
        stars: typeof r.stargazers_count === 'number' ? r.stargazers_count : 0,
        updatedAt: r.pushed_at || r.updated_at || null,
        homepage: r.html_url,
        hasManifest: true,
      });
    }
    return { items, offline: false, rateLimited: false };
  } catch {
    return { items: [], offline: true, rateLimited: false };
  }
}

function resolveStarterDbPath(rootDir) {
  if (process.env.DB_PATH) return path.resolve(process.env.DB_PATH);
  if (process.env.LOCAL_DIR) return path.join(path.resolve(process.env.LOCAL_DIR), 'qqbot.db');
  return path.join(rootDir, 'packages/starter/local/qqbot.db');
}

function getPluginDbState(rootDir, pluginId, kind = 'feature') {
  const dbPath = resolveStarterDbPath(rootDir);
  if (!fs.existsSync(dbPath)) return true;
  try {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    if (kind === 'system' || BUILTIN_SYSTEM_PLUGIN_IDS.has(pluginId)) {
      const row = db
        .prepare('SELECT value_json FROM module_kv WHERE namespace = ? AND key = ?')
        .get('core', 'system_plugin_states');
      db.close();
      if (!row) return true;
      const states = JSON.parse(row.value_json) || {};
      return states[pluginId] === undefined ? true : Boolean(states[pluginId]);
    }
    const row = db
      .prepare('SELECT value_json FROM module_kv WHERE namespace = ? AND key = ?')
      .get('core', `module_enabled:${pluginId}`);
    db.close();
    if (!row) return true;
    return Boolean(JSON.parse(row.value_json));
  } catch {
    return true;
  }
}

function setPluginDbState(rootDir, pluginId, enabled) {
  const dbPath = resolveStarterDbPath(rootDir);
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const installed = listInstalledPlugins(rootDir).find((p) => p.id === pluginId);
  const isSystem = installed?.kind === 'system' || BUILTIN_SYSTEM_PLUGIN_IDS.has(pluginId);
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE IF NOT EXISTS module_kv (
      namespace TEXT NOT NULL,
      key TEXT NOT NULL,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (namespace, key)
    );
  `);
  if (isSystem) {
    const existing = db
      .prepare('SELECT value_json FROM module_kv WHERE namespace = ? AND key = ?')
      .get('core', 'system_plugin_states');
    let states = {};
    if (existing) {
      try {
        states = JSON.parse(existing.value_json) || {};
      } catch {
        states = {};
      }
    }
    states[pluginId] = Boolean(enabled);
    db.prepare(
      'INSERT OR REPLACE INTO module_kv (namespace, key, value_json, updated_at) VALUES (?, ?, ?, ?)',
    ).run('core', 'system_plugin_states', JSON.stringify(states), new Date().toISOString());
  } else {
    db.prepare(
      'INSERT OR REPLACE INTO module_kv (namespace, key, value_json, updated_at) VALUES (?, ?, ?, ?)',
    ).run('core', `module_enabled:${pluginId}`, JSON.stringify(Boolean(enabled)), new Date().toISOString());
  }
  db.close();
}

function purgePluginData(rootDir, pluginId) {
  const dbPath = resolveStarterDbPath(rootDir);
  if (!fs.existsSync(dbPath)) return;
  try {
    const db = new DatabaseSync(dbPath);
    db.prepare('DELETE FROM module_kv WHERE namespace = ?').run(pluginId);
    db.prepare('DELETE FROM module_records WHERE namespace = ?').run(pluginId);
    db.close();
  } catch {
    // ignore if tables do not exist yet
  }
}

function listInstalledPlugins(rootDir) {
  const lock = readLock(rootDir);
  const seen = new Set();
  const items = [];
  const roots = [
    { dir: path.join(rootDir, 'plugins'), defaultSource: 'local', isOwned: true },
    { dir: path.join(rootDir, 'modules'), defaultSource: 'local', isOwned: true },
    { dir: path.join(rootDir, 'local/plugins'), defaultSource: 'community', isOwned: false },
    { dir: path.join(rootDir, 'packages/starter/plugins'), defaultSource: 'builtin', isOwned: false },
  ];
  for (const r of roots) {
    if (!fs.existsSync(r.dir)) continue;
    for (const entry of fs.readdirSync(r.dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const pDir = path.join(r.dir, entry.name);
      let b = null;
      try {
        b = readManifestFromDir(pDir);
      } catch {
        continue;
      }
      if (!b) continue;
      const m = b.manifest;
      if (seen.has(m.id)) continue;
      seen.add(m.id);
      const lockEntry = lock.plugins[m.id];
      const isOwned = Boolean(r.isOwned);
      items.push({
        id: m.id,
        name: m.name || m.id,
        version: m.version || '0.1.0',
        kind: m.kind || 'feature',
        description: m.description || '',
        source: isOwned
          ? lockEntry?.ejected && lockEntry.source
            ? lockEntry.source
            : 'local'
          : r.defaultSource === 'builtin'
            ? 'builtin'
            : lockEntry?.source || 'community',
        ejected: Boolean(isOwned && lockEntry?.ejected),
        enabled: getPluginDbState(rootDir, m.id, m.kind || 'feature'),
        path: path.relative(rootDir, pDir),
        repo: lockEntry?.repo || null,
        ref: lockEntry?.ref || null,
      });
    }
  }
  return items;
}

async function readResponseBytesWithLimit(res, maxBytes) {
  const clHeader = res.headers.get('content-length');
  if (clHeader && Number(clHeader) > maxBytes) {
    throw new Error(`插件包大小超出上限（${Math.round(maxBytes / (1024 * 1024))} MB）`);
  }
  if (!res.body) {
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > maxBytes) {
      throw new Error(`插件包大小超出上限（${Math.round(maxBytes / (1024 * 1024))} MB）`);
    }
    return buf;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error(`插件包大小超出上限（${Math.round(maxBytes / (1024 * 1024))} MB）`);
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

async function fetchGithubSource(parsed, tempDir) {
  const refSegment = parsed.ref === 'HEAD' ? 'HEAD' : parsed.ref;
  const tarUrl = `https://codeload.github.com/${parsed.repo}/tar.gz/${encodeURIComponent(refSegment)}`;
  const res = await fetch(tarUrl, {
    headers: buildGithubHeaders(),
    signal: AbortSignal.timeout(25000),
  });
  if (!res.ok) {
    throw new Error(`下载 GitHub 插件包失败（HTTP ${res.status}）：${parsed.repo}@${refSegment}`);
  }
  const buf = await readResponseBytesWithLimit(res, MAX_TARBALL_BYTES);
  const tarPath = path.join(tempDir, 'plugin.tar.gz');
  fs.writeFileSync(tarPath, buf);
  verifyTarSafe(tarPath);
  const extractDir = path.join(tempDir, 'extracted');
  fs.mkdirSync(extractDir, { recursive: true });
  extractTarGz(tarPath, extractDir, { stdio: jsonMode ? ['ignore', 2, 2] : 'inherit' });

  const topDirs = fs
    .readdirSync(extractDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => path.join(extractDir, d.name));
  const repoRoot = topDirs[0] || extractDir;
  const sourceDir = parsed.subpath ? path.resolve(repoRoot, parsed.subpath) : repoRoot;
  const repoRootWithSep = repoRoot.endsWith(path.sep) ? repoRoot : `${repoRoot}${path.sep}`;
  if (sourceDir !== repoRoot && !sourceDir.startsWith(repoRootWithSep)) {
    throw new Error(`非法插件子路径：${parsed.subpath}`);
  }
  if (!fs.existsSync(sourceDir)) {
    throw new Error(`在仓库 ${parsed.repo}@${refSegment} 中未找到路径：${parsed.subpath}`);
  }
  return { sourceDir, integrity: sha256Buffer(buf) };
}

function runWorkspaceBuild(rootDir) {
  const childStdio = jsonMode ? ['ignore', 2, 2] : 'inherit';
  const buildPluginsScript = path.join(rootDir, 'packages/starter/scripts/build-plugins.mjs');
  if (fs.existsSync(buildPluginsScript)) {
    execFileSync(process.execPath, [buildPluginsScript], { cwd: rootDir, stdio: childStdio });
  }
  execFileSync(NPM_BIN, ['run', 'build:web', '-w', '@qqbot/starter'], { cwd: rootDir, stdio: childStdio });
}

function runPluginE2EGate(rootDir, pluginId) {
  const childStdio = jsonMode ? ['ignore', 2, 2] : 'inherit';
  const e2eScript = path.join(rootDir, 'packages/starter/dist/server/cli-e2e.js');
  if (!fs.existsSync(e2eScript)) return;
  execFileSync(process.execPath, [e2eScript], {
    cwd: rootDir,
    stdio: childStdio,
    env: { ...process.env, QQBOT_E2E_PLUGIN: pluginId },
  });
}

function printOutput(obj, humanLines) {
  if (jsonMode) {
    console.log(JSON.stringify(obj, null, 2));
  } else {
    for (const line of humanLines) console.log(line);
  }
}

async function cmdSearch(_rootDir, repoCfg) {
  const query = getFlagValue('--query', positionals.join(' ')).trim();
  const off = officialPluginsRepoConfig(repoCfg);
  const officialFullNameLower = off.fullName.toLowerCase();

  const [officialRes, registryRes] = await Promise.all([
    communityOnly ? Promise.resolve({ items: [], offline: false }) : fetchOfficialPlugins(repoCfg, query),
    officialOnly
      ? Promise.resolve({ items: [], registryRepos: new Set(), offline: false, rateLimited: false })
      : searchCommunityRegistryPlugins(query, officialFullNameLower),
  ]);

  const excludedRepos = new Set([officialFullNameLower, ...registryRes.registryRepos]);
  const singleRes = officialOnly
    ? { items: [], offline: false, rateLimited: false }
    : await searchCommunityPlugins(query, excludedRepos);

  // Strict deduplication: keep official first, dedupe by normalized repo::subpath and official ID
  const seenKeys = new Set();
  const seenOfficialIds = new Set();
  const items = [];
  for (const item of [...officialRes.items, ...registryRes.items, ...singleRes.items]) {
    const normSub = (item.subpath || '').replace(/^\/+|\/+$/g, '').toLowerCase();
    const key = `${String(item.repo || '').toLowerCase()}::${normSub}`;
    if (seenKeys.has(key)) continue;
    if (item.source === 'official') {
      if (seenOfficialIds.has(item.id)) continue;
      seenOfficialIds.add(item.id);
    }
    seenKeys.add(key);
    items.push(item);
  }

  const officialCount = items.filter((i) => i.source === 'official').length;
  const communityCount = items.length - officialCount;
  const offline = officialOnly
    ? Boolean(officialRes.offline)
    : communityOnly
      ? Boolean(registryRes.offline && singleRes.offline)
      : Boolean(officialRes.offline && registryRes.offline && singleRes.offline);
  const rateLimited = Boolean(registryRes.rateLimited || singleRes.rateLimited);

  const lines = [];
  if (items.length === 0) {
    lines.push(query ? `未找到匹配「${query}」的插件。` : '当前暂无可展示插件。');
  } else {
    lines.push(`找到 ${items.length} 个插件（官方 ${officialCount} / 社区第三方 ${communityCount}）：`);
    for (const item of items) {
      const tag = item.source === 'official' ? '[官方]' : '[社区第三方]';
      const starPart = typeof item.stars === 'number' ? ` ★${item.stars}` : '';
      lines.push(`  ${tag} ${item.id} (${item.name})${starPart} -> npm run plugin:add ${item.installSpec}`);
      if (item.description) lines.push(`      ${item.description}`);
    }
  }
  if (rateLimited) {
    lines.push('提示：GitHub 匿名搜索已触发限流，登录 gh CLI（gh auth login）可自动提升配额。');
  } else if (offline && !officialOnly) {
    lines.push('提示：当前无法连接 GitHub Search API，仅展示官方索引结果。');
  }
  printOutput({ items, offline, rateLimited }, lines);
}

async function cmdAudit(rootDir, repoCfg) {
  const spec = positionals[0];
  if (!spec) throw new Error('用法：npm run plugin:audit <插件路径或GitHub仓库>');
  const gates = parseGates();
  const parsed = parsePluginSpec(spec, repoCfg);
  let tempDir = null;
  try {
    let targetDir = parsed.localPath;
    if (parsed.kind === 'github') {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qqbot-plugin-audit-'));
      const fetched = await fetchGithubSource(parsed, tempDir);
      targetDir = fetched.sourceDir;
    }
    const report = auditPluginDirectory(targetDir, gates);
    const lines = [
      `=== 插件安全体检：${report.manifest?.id || spec} ===`,
      `状态：${report.ok ? '通过' : '已阻断'} | 启用门禁：${report.gates.join(', ')}`,
    ];
    for (const b of report.blockers) lines.push(`  [BLOCK] ${b}`);
    for (const w of report.warnings) lines.push(`  [WARN]  ${w}`);
    for (const n of report.notes) lines.push(`  [INFO]  ${n}`);
    printOutput(report, lines);
    if (!report.ok) process.exit(1);
  } finally {
    if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

async function installPluginCore(rootDir, repoCfg, spec) {
  const gates = parseGates();
  let parsed = parsePluginSpec(spec, repoCfg);
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qqbot-plugin-add-'));
  let installedDir = null;
  let prevBackupDir = null;
  const prevLock = readLock(rootDir);

  try {
    // Honor custom repo/path declared in official registry.json for official shortnames
    if (parsed.kind === 'github' && parsed.officialId) {
      const off = officialPluginsRepoConfig(repoCfg);
      const { reg } = await fetchOfficialRegistryIndex(off);
      if (reg && Array.isArray(reg.plugins)) {
        const hit = reg.plugins.find((item) => String(item?.id || '').trim() === parsed.officialId);
        if (hit) {
          const itemPath = hit.path ? validateSafeRelativeSubpath(hit.path) : `${off.pluginsDir}/${parsed.officialId}`;
          let itemRepo = off.fullName;
          if (typeof hit.repo === 'string' && hit.repo.trim()) {
            const parts = hit.repo.trim().split('/');
            if (parts.length === 2) {
              itemRepo = validateGithubRepoSegments(parts[0], parts[1], off.defaultBranch).repo;
            }
          }
          parsed = {
            ...parsed,
            repo: itemRepo,
            subpath: itemPath,
          };
        }
      }
    }

    let sourceDir;
    let integrity = null;
    if (parsed.kind === 'local') {
      if (!fs.existsSync(parsed.localPath)) {
        throw new Error(`本地插件目录不存在：${parsed.localPath}`);
      }
      sourceDir = parsed.localPath;
    } else {
      const fetched = await fetchGithubSource(parsed, tempDir);
      sourceDir = fetched.sourceDir;
      integrity = fetched.integrity;
    }

    // If target directory is a multi-plugin registry repo (has registry.json but no qqbot-plugin.json), guide user clearly
    const hasManifest =
      fs.existsSync(path.join(sourceDir, 'qqbot-plugin.json')) ||
      fs.existsSync(path.join(sourceDir, 'module.json'));
    const rootRegistryPath = path.join(sourceDir, 'registry.json');
    if (!hasManifest && fs.existsSync(rootRegistryPath)) {
      let available = [];
      try {
        const reg = JSON.parse(fs.readFileSync(rootRegistryPath, 'utf8'));
        if (Array.isArray(reg?.plugins)) {
          available = reg.plugins
            .filter((p) => p && typeof p.id === 'string')
            .map((p) => {
              const pSub = typeof p.path === 'string' && p.path.trim() ? p.path.trim().replace(/^\/+|\/+$/g, '') : `plugins/${p.id}`;
              return parsed.kind === 'github' ? `${parsed.repo}/${pSub}` : pSub;
            });
        }
      } catch {
        // fallback message below
      }
      const hint = available.length > 0 ? `可选子插件：\n  - ${available.join('\n  - ')}` : '请指定具体子插件路径后再安装。';
      throw new Error(`这是一个多插件合集仓库（包含 registry.json），不能直接安装根目录。\n${hint}`);
    }

    const report = auditPluginDirectory(sourceDir, gates);
    if (!report.ok) {
      return {
        ok: false,
        action: 'add',
        spec,
        blocked: true,
        report,
        error: report.blockers.join('；'),
      };
    }

    const manifest = report.manifest;
    const pluginId = assertValidPluginId(manifest.id);

    if (dryRun) {
      return {
        ok: true,
        dryRun: true,
        pluginId,
        manifest,
        report,
      };
    }

    // Refuse shadowing an owned/ejected plugin directory
    const ownedDir = path.join(rootDir, 'plugins', pluginId);
    const legacyDir = path.join(rootDir, 'modules', pluginId);
    if (fs.existsSync(ownedDir)) {
      throw new Error(`插件 "${pluginId}" 已存在于自有源码目录 plugins/${pluginId}，请直接修改源码或先移除后再重新安装。`);
    }
    if (fs.existsSync(legacyDir)) {
      throw new Error(`插件 "${pluginId}" 已存在于旧版自有源码目录 modules/${pluginId}，请先处理后再重新安装。`);
    }

    if (report.warnings.length > 0 && !yesFlag && !jsonMode) {
      console.log('检测到以下需要留意的风险/依赖提示：');
      for (const w of report.warnings) console.log(`  - ${w}`);
    }

    const managedRoot = path.join(rootDir, 'local/plugins');
    fs.mkdirSync(managedRoot, { recursive: true });
    installedDir = assertInsideDir(managedRoot, path.join(managedRoot, pluginId));

    if (fs.existsSync(installedDir)) {
      prevBackupDir = path.join(tempDir, 'backup');
      safeCopyDir(installedDir, prevBackupDir);
      fs.rmSync(installedDir, { recursive: true, force: true });
    }

    safeCopyDir(sourceDir, installedDir);

    const runtimeDeps = Array.isArray(report.runtimeDeps) ? report.runtimeDeps : [];
    if (runtimeDeps.length > 0 && fs.existsSync(path.join(installedDir, 'package.json'))) {
      const validatedSpecs = [];
      for (const dep of runtimeDeps) {
        const checked = validateNpmDep(dep.name, dep.version);
        if (!checked.ok) {
          throw new Error(checked.reason);
        }
        validatedSpecs.push(checked.spec);
      }
      const npmArgs = ['install', '--no-save', '--no-audit', '--no-fund'];
      if (gates.has('ignore-scripts')) {
        npmArgs.push('--ignore-scripts');
      }
      npmArgs.push('--', ...validatedSpecs);
      execFileSync(NPM_BIN, npmArgs, {
        cwd: installedDir,
        stdio: jsonMode ? ['ignore', 2, 2] : 'inherit',
      });
    }

    const nextLock = readLock(rootDir);
    nextLock.plugins[pluginId] = {
      source: parsed.kind === 'local' ? 'community' : parsed.source,
      repo: parsed.kind === 'github' ? parsed.repo : parsed.localPath,
      subpath: parsed.kind === 'github' ? parsed.subpath : '',
      ref: parsed.kind === 'github' ? parsed.ref : 'local',
      integrity,
      version: manifest.version || '0.1.0',
      installedAt: new Date().toISOString(),
      ejected: false,
    };
    writeLock(rootDir, nextLock);

    if (!skipBuild) {
      runWorkspaceBuild(rootDir);
    }

    if (!skipE2E && gates.has('e2e-sandbox')) {
      runPluginE2EGate(rootDir, pluginId);
    }

    return {
      ok: true,
      action: 'add',
      pluginId,
      name: manifest.name,
      version: manifest.version || '0.1.0',
      source: nextLock.plugins[pluginId].source,
      path: path.relative(rootDir, installedDir),
      report,
    };
  } catch (err) {
    if (installedDir) {
      fs.rmSync(installedDir, { recursive: true, force: true });
      if (prevBackupDir && fs.existsSync(prevBackupDir)) {
        safeCopyDir(prevBackupDir, installedDir);
      }
    }
    writeLock(rootDir, prevLock);
    return {
      ok: false,
      action: 'add',
      spec,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

async function cmdAdd(rootDir, repoCfg) {
  const spec = positionals[0];
  if (!spec) throw new Error('用法：npm run plugin:add <官方短名 | owner/repo[@ref][/subpath] | 本地路径>');
  const res = await installPluginCore(rootDir, repoCfg, spec);
  if (!res.ok) {
    const lines = res.blocked
      ? [`插件安装已被安全门禁阻断：${spec}`, ...res.report.blockers.map((b) => `  - ${b}`)]
      : [`插件安装失败（已自动回滚）：${res.error}`];
    printOutput(res, lines);
    process.exit(1);
  }
  if (res.dryRun) {
    printOutput(res, [
      `[dry-run] 插件 "${res.pluginId}" 校验通过（未落盘）。`,
      ...res.report.warnings.map((w) => `  [WARN] ${w}`),
    ]);
    return;
  }
  printOutput(res, [
    `已安装插件：${res.name} (${res.pluginId} v${res.version})`,
    `  来源：${res.source} | 位置：${res.path}`,
    '  提示：新增/更新/卸载插件需重启服务生效：npm run bot:restart -w @qqbot/starter（启用/停用开关无需重启）。',
    `  提示：如需二次魔改或正式上云部署，可运行 npm run plugin:eject ${res.pluginId}`,
  ]);
}

function cmdList(rootDir) {
  const items = listInstalledPlugins(rootDir);
  const lines = [];
  if (items.length === 0) {
    lines.push('当前未安装任何业务或扩展插件。运行 npm run plugin:search 发现插件。');
  } else {
    lines.push(`已安装插件（${items.length}）：`);
    for (const item of items) {
      const state = item.enabled ? '已启用' : '已停用';
      const ejected = item.ejected ? ' [已 Eject]' : '';
      lines.push(`  - ${item.id} (${item.name}) v${item.version} | ${item.kind} | ${item.source}${ejected} | ${state} | ${item.path}`);
    }
  }
  printOutput({ items }, lines);
}

function cmdToggle(rootDir, enabled) {
  const pluginId = assertValidPluginId(positionals[0]);
  setPluginDbState(rootDir, pluginId, enabled);
  printOutput(
    { ok: true, id: pluginId, enabled },
    [`已${enabled ? '启用' : '停用'}插件：${pluginId}（开关实时生效，无需重启服务）`],
  );
}

function cmdRemove(rootDir) {
  const pluginId = assertValidPluginId(positionals[0]);
  const managedRoot = path.join(rootDir, 'local/plugins');
  const ownedRoot = path.join(rootDir, 'plugins');
  const legacyRoot = path.join(rootDir, 'modules');
  const builtinRoot = path.join(rootDir, 'packages/starter/plugins');
  const managedDir = assertInsideDir(managedRoot, path.join(managedRoot, pluginId));
  if (!fs.existsSync(managedDir)) {
    const ownedDir = assertInsideDir(ownedRoot, path.join(ownedRoot, pluginId));
    const legacyDir = assertInsideDir(legacyRoot, path.join(legacyRoot, pluginId));
    const builtinDir = assertInsideDir(builtinRoot, path.join(builtinRoot, pluginId));
    // Allow restoring an ejected built-in system plugin cleanly
    if (fs.existsSync(ownedDir) && fs.existsSync(builtinDir)) {
      fs.rmSync(ownedDir, { recursive: true, force: true });
      const lock = readLock(rootDir);
      delete lock.plugins[pluginId];
      writeLock(rootDir, lock);
      if (!skipBuild) {
        runWorkspaceBuild(rootDir);
      }
      printOutput(
        { ok: true, id: pluginId, restoredBuiltin: true },
        [
          `已移除自有覆盖并恢复内置系统插件：${pluginId}`,
          '  提示：请重启服务生效（npm run bot:restart -w @qqbot/starter）。',
        ],
      );
      return;
    }
    if (fs.existsSync(ownedDir)) {
      throw new Error(`插件 "${pluginId}" 位于自有源码目录 plugins/${pluginId}，请手动确认后删除。`);
    }
    if (fs.existsSync(legacyDir)) {
      throw new Error(`插件 "${pluginId}" 位于旧版自有目录 modules/${pluginId}，请手动确认后删除。`);
    }
    throw new Error(`未找到托管插件：${pluginId}`);
  }
  fs.rmSync(managedDir, { recursive: true, force: true });
  const lock = readLock(rootDir);
  delete lock.plugins[pluginId];
  writeLock(rootDir, lock);
  if (purgeData) {
    purgePluginData(rootDir, pluginId);
  }
  if (!skipBuild) {
    runWorkspaceBuild(rootDir);
  }
  printOutput(
    { ok: true, id: pluginId, purgedData: purgeData },
    [
      `已卸载托管插件：${pluginId}${purgeData ? '（已清理历史数据）' : '（历史数据已保留）'}`,
      '  提示：请重启服务生效（npm run bot:restart -w @qqbot/starter）。',
    ],
  );
}

function cmdEject(rootDir) {
  const pluginId = assertValidPluginId(positionals[0]);
  const managedRoot = path.join(rootDir, 'local/plugins');
  const builtinRoot = path.join(rootDir, 'packages/starter/plugins');
  const ownedRoot = path.join(rootDir, 'plugins');
  const managedDir = assertInsideDir(managedRoot, path.join(managedRoot, pluginId));
  const builtinDir = assertInsideDir(builtinRoot, path.join(builtinRoot, pluginId));
  const ownedDir = assertInsideDir(ownedRoot, path.join(ownedRoot, pluginId));

  let fromKind = null;
  let sourceDir = null;
  if (fs.existsSync(managedDir)) {
    fromKind = 'managed';
    sourceDir = managedDir;
  } else if (fs.existsSync(builtinDir)) {
    fromKind = 'builtin';
    sourceDir = builtinDir;
  } else {
    throw new Error(`未找到可 Eject 的插件：local/plugins/${pluginId} 或 packages/starter/plugins/${pluginId}`);
  }
  if (fs.existsSync(ownedDir)) {
    throw new Error(`目标目录已存在：plugins/${pluginId}，请先处理冲突后再 Eject。`);
  }
  if (fs.lstatSync(sourceDir).isSymbolicLink()) {
    throw new Error(`安全阻断：拒绝 Eject 符号链接目录：${sourceDir}`);
  }
  safeCopyDir(sourceDir, ownedDir);
  if (fromKind === 'managed') {
    fs.rmSync(managedDir, { recursive: true, force: true });
  }

  const lock = readLock(rootDir);
  lock.plugins[pluginId] = {
    ...(lock.plugins[pluginId] ?? {}),
    source: fromKind === 'builtin' ? 'builtin' : (lock.plugins[pluginId]?.source || 'community'),
    ejected: true,
    ejectedAt: new Date().toISOString(),
    ejectedTo: `plugins/${pluginId}`,
  };
  writeLock(rootDir, lock);

  if (!skipBuild) {
    runWorkspaceBuild(rootDir);
  }

  printOutput(
    { ok: true, id: pluginId, from: fromKind, ejectedTo: `plugins/${pluginId}` },
    [
      `已将插件 "${pluginId}" Eject 至 plugins/${pluginId}！`,
      fromKind === 'builtin'
        ? '  已从内置系统插件复制至自有源码层（自动覆盖内置版本，底座升级不会丢失）。'
        : '  此后该插件属于你的自有源码：可直接交给 AI 二次魔改，升级底座与部署 CloudRun 时都会保留。',
      '  提示：请重启服务生效（npm run bot:restart -w @qqbot/starter）。',
    ],
  );
}

async function cmdUpdate(rootDir, repoCfg) {
  const targetId = positionals[0] ? assertValidPluginId(positionals[0]) : '';
  const lock = readLock(rootDir);
  const candidates = targetId
    ? [targetId]
    : Object.entries(lock.plugins)
        .filter(([, meta]) => !meta.ejected && meta.repo && meta.ref !== 'local')
        .map(([id]) => id);
  if (candidates.length === 0) {
    printOutput({ ok: true, updated: [], failed: [] }, ['没有可更新的托管 GitHub 插件。']);
    return;
  }
  const updated = [];
  const failed = [];
  for (const id of candidates) {
    const meta = lock.plugins[id];
    if (!meta || meta.ejected) continue;
    const spec = meta.subpath ? `${meta.repo}/${meta.subpath}@${meta.ref || 'HEAD'}` : `${meta.repo}@${meta.ref || 'HEAD'}`;
    const res = await installPluginCore(rootDir, repoCfg, spec);
    if (res.ok) {
      updated.push(id);
    } else {
      failed.push({ id, error: res.error });
    }
  }
  const lines = [
    `更新完成：成功 ${updated.length}，失败 ${failed.length}`,
    ...updated.map((id) => `  [OK] ${id}`),
    ...failed.map((f) => `  [FAIL] ${f.id}: ${f.error}`),
  ];
  printOutput({ ok: failed.length === 0, updated, failed }, lines);
  if (failed.length > 0) process.exit(1);
}

function cmdScaffold(rootDir) {
  const id = assertValidPluginId(positionals[0]);
  const kind = getFlagValue('--kind', 'feature');
  if (!VALID_KINDS.has(kind)) {
    throw new Error(`非法 --kind "${kind}"（仅支持 system/middleware/provider/feature）`);
  }
  const targetDir = path.join(rootDir, 'plugins', id);
  if (fs.existsSync(targetDir)) {
    throw new Error(`目标目录已存在：plugins/${id}`);
  }

  fs.mkdirSync(path.join(targetDir, 'src/ui'), { recursive: true });
  const camelName = id.replace(/-([a-z0-9])/g, (_, ch) => ch.toUpperCase());

  fs.writeFileSync(
    path.join(targetDir, 'qqbot-plugin.json'),
    `${JSON.stringify(
      {
        id,
        name: id,
        version: '0.1.0',
        kind,
        description: `QQBot plugin: ${id}`,
        compat: { starter: '>=0.1.0', sdk: '>=0.1.0', node: '>=22.5.0' },
        entry: {
          server: './dist/index.js',
          web: './src/ui/entry.tsx',
          e2e: './dist/e2e.js',
        },
        priority: kind === 'middleware' ? 50 : 100,
        uiSlots: [
          {
            slot: 'nav',
            path: `/plugins/${id}`,
            label: id,
            icon: 'Puzzle',
            group: 'plugins',
            order: 50,
          },
        ],
        capabilities: { required: ['C2C_MESSAGE_CREATE', 'GROUP_AT_MESSAGE_CREATE'], optional: ['INTERACTION_CREATE'] },
        commands: [
          { command: `/${id}`, desc: `${id} 示例指令`, example: `/${id} hello`, scope: 'all' },
        ],
        buttonPrefix: `${id}:`,
        helpSummary: `${id} 插件（发送 /${id} 体验）`,
        secrets: [],
        permissions: { fsWrite: false, networkOutbound: false, coreApi: ['storage.module'] },
      },
      null,
      2,
    )}\n`,
    'utf8',
  );

  fs.writeFileSync(
    path.join(targetDir, 'package.json'),
    `${JSON.stringify(
      {
        name: `@qqbot/plugin-${id}`,
        private: true,
        version: '0.1.0',
        type: 'module',
        main: './dist/index.js',
        scripts: { build: 'tsc -p tsconfig.json' },
      },
      null,
      2,
    )}\n`,
    'utf8',
  );

  fs.writeFileSync(
    path.join(targetDir, 'tsconfig.json'),
    `${JSON.stringify(
      {
        compilerOptions: {
          target: 'ES2022',
          module: 'NodeNext',
          moduleResolution: 'NodeNext',
          strict: true,
          esModuleInterop: true,
          skipLibCheck: true,
          resolveJsonModule: true,
          outDir: './dist',
          rootDir: './src',
        },
        include: ['src/**/*.ts'],
        exclude: ['src/ui/**'],
      },
      null,
      2,
    )}\n`,
    'utf8',
  );

  fs.writeFileSync(
    path.join(targetDir, 'src/e2e.ts'),
    `import assert from 'node:assert/strict';

export function createE2ESuite() {
  return [
    {
      name: '${id}: responds to ping route',
      async run(ctx: { baseUrl: string }) {
        const res = await fetch(\`\${ctx.baseUrl}/api/plugins/${id}/ping\`);
        assert.equal(res.status, 200);
        const body = (await res.json()) as { ok: boolean };
        assert.equal(body.ok, true);
      },
    },
  ];
}
`,
    'utf8',
  );

  fs.writeFileSync(
    path.join(targetDir, 'src/index.ts'),
    `import type { InteractionEventData } from '@qqbot/sdk';
import type { BotModule, IncomingBotEvent, ModuleContext } from '@qqbot/starter/types';
import { createE2ESuite } from './e2e.js';

const PLUGIN_ID = '${id}';
const COMMAND = '/${id}';
const BUTTON_PREFIX = '${id}:';

export const ${camelName}Plugin: BotModule = {
  id: PLUGIN_ID,
  name: PLUGIN_ID,
  description: 'QQBot plugin: ${id}',
  version: '0.1.0',
  kind: '${kind}',
  nav: {
    path: '/plugins/${id}',
    label: '${id}',
    icon: 'Puzzle',
  },
  setup(ctx: ModuleContext) {
    return {
      async onEvent(event: IncomingBotEvent) {
        const client = ctx.getClient();

        // 1. 互动按钮回调：按 buttonPrefix 隔离命名空间，先 ACK 再用 event_id 被动回复
        if (event.eventType === 'INTERACTION_CREATE') {
          const data = event.data as unknown as InteractionEventData;
          const buttonData = data.data?.resolved?.button_data ?? '';
          if (!buttonData.startsWith(BUTTON_PREFIX)) return null;

          if (data.id) {
            await client.callGracefully(() => client.replyInteraction(data.id!, 0));
          }
          const scope = data.group_openid ? 'group' : 'c2c';
          const targetId = data.group_openid ?? data.user_openid ?? '';
          if (!targetId) return null;

          const reply = client.createReplySession({ scope, targetId, eventId: data.id });
          const res = await client.callGracefully(() => reply.text(\`已收到按钮操作：\${buttonData}\`));
          return {
            decision: res.ok ? 'replied' : 'degraded',
            outboundMsgId: res.data?.id,
            errCode: res.errCode ?? null,
            traceId: res.traceId,
            summary: \`处理按钮回调：\${buttonData}\`,
          };
        }

        // 2. 指令触发：默认优先走被动 ReplySession（带入站 msg_id）
        // 提示：无 msg_id/event_id 的主动消息仅用于定时任务、后台通知或 40034005 过期降级，并配合 callGracefully()
        if (event.eventType !== 'C2C_MESSAGE_CREATE' && event.eventType !== 'GROUP_AT_MESSAGE_CREATE') {
          return null;
        }
        const text = String(event.data.content ?? '').trim();
        if (text !== COMMAND && !text.startsWith(\`\${COMMAND} \`)) {
          return null; // 未命中指令时返回 null，交由后续插件或内核统一兜底帮助处理
        }

        const isGroup = event.eventType === 'GROUP_AT_MESSAGE_CREATE';
        const author = (event.data.author as { user_openid?: string } | undefined) ?? {};
        const targetId = isGroup
          ? String(event.data.group_openid ?? '')
          : String(author.user_openid ?? event.data.user_openid ?? '');
        if (!targetId) return null;

        const arg = text.slice(COMMAND.length).trim();
        const msgId = typeof event.data.id === 'string' ? event.data.id : undefined;
        const reply = client.createReplySession({
          scope: isGroup ? 'group' : 'c2c',
          targetId,
          msgId,
        });
        const res = await client.callGracefully(() =>
          reply.text(arg ? \`收到 \${COMMAND}：\${arg}\` : \`你好，这是 \${PLUGIN_ID} 插件！发送 \${COMMAND} <内容> 试试。\`),
        );
        return {
          decision: res.ok ? 'replied' : 'degraded',
          outboundMsgId: res.data?.id,
          errCode: res.errCode ?? null,
          traceId: res.traceId,
          summary: \`响应指令 \${COMMAND}\`,
        };
      },
      routes: [
        {
          method: 'GET' as const,
          path: '/ping',
          handler() {
            return { body: { ok: true, id: PLUGIN_ID } };
          },
        },
      ],
      e2eSuite: createE2ESuite(),
    };
  },
};

export default ${camelName}Plugin;
`,
    'utf8',
  );

  const pageCompName = `${camelName.charAt(0).toUpperCase()}${camelName.slice(1)}Page`;
  fs.writeFileSync(
    path.join(targetDir, 'src/ui/entry.tsx'),
    `import React from 'react';
import { AppCard, TopBar } from '@/components/index';

const ${pageCompName}: React.FC = () => (
  <>
    <TopBar title="${id}" />
    <div className="workspace-body">
      <AppCard title="插件已挂载" description="开始在这里定制你的管理界面。">
        <div className="setting-row-help">插件 ID：${id}</div>
      </AppCard>
    </div>
  </>
);

export default {
  navPages: {
    '/plugins/${id}': ${pageCompName},
  },
};
`,
    'utf8',
  );

  fs.writeFileSync(
    path.join(targetDir, 'README.md'),
    `# ${id}\n\nQQBotExpert 插件骨架（自动发现加载，无需手改内核）。\n`,
    'utf8',
  );

  printOutput(
    { ok: true, id, kind, path: `plugins/${id}` },
    [
      `已创建插件骨架：plugins/${id}/（kind=${kind}）`,
      '  无需修改 main.ts / registry.tsx！运行 npm run build 并重启服务即可自动发现加载。',
    ],
  );
}

async function main() {
  const rootDir = findWorkspaceRoot();
  const repoCfg = loadRepoConfig();

  switch (subcmd) {
    case 'search':
      await cmdSearch(rootDir, repoCfg);
      break;
    case 'audit':
      await cmdAudit(rootDir, repoCfg);
      break;
    case 'add':
    case 'install':
      await cmdAdd(rootDir, repoCfg);
      break;
    case 'list':
    case 'ls':
      cmdList(rootDir);
      break;
    case 'enable':
      cmdToggle(rootDir, true);
      break;
    case 'disable':
      cmdToggle(rootDir, false);
      break;
    case 'update':
      await cmdUpdate(rootDir, repoCfg);
      break;
    case 'remove':
    case 'rm':
    case 'uninstall':
      cmdRemove(rootDir);
      break;
    case 'eject':
      cmdEject(rootDir);
      break;
    case 'scaffold':
    case 'init':
      cmdScaffold(rootDir);
      break;
    default:
      console.log(`QQBotExpert 去中心化插件 CLI

用法：
  npm run plugin:search -- [关键词] --json 搜索官方仓与社区插件（topic:${GITHUB_TOPIC} / topic:${GITHUB_REGISTRY_TOPIC}）
  npm run plugin:audit <来源>              仅执行安全扫描与权限体检
  npm run plugin:add <来源>                安装插件（支持官方短名 / owner/repo[@ref][/subpath] / 本地路径）
  npm run plugin:list                      列出已安装插件与状态
  npm run plugin:enable|disable <id>       启用或停用插件（实时生效，无需重启）
  npm run plugin:update [id]               更新托管 GitHub 插件（失败自动回滚）
  npm run plugin:remove -- <id> [--purge-data] 卸载托管插件（或恢复已 Eject 的内置系统插件）
  npm run plugin:eject <id>                将托管/内置插件迁入 plugins/<id> 二次改造/准备上云
  npm run plugin:scaffold -- <id> [--kind feature|middleware|provider|system] 在 plugins/<id> 生成插件骨架

常用选项：
  --json  --dry-run  --yes  --skip-build  --skip-e2e  --gates=dep-review,ignore-scripts,e2e-sandbox,strict-audit`);
  }
}

const isEntrypoint = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename);
if (isEntrypoint) {
  main().catch((err) => {
    const msg = err instanceof Error ? err.message : String(err);
    if (jsonMode) {
      console.log(JSON.stringify({ ok: false, error: msg }));
    } else {
      console.error(`[plugin-cli] ${msg}`);
    }
    process.exit(1);
  });
}
