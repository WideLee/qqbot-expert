import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isCoreProtectedSecret } from './secrets.js';
import type {
  BotModule,
  FailedPluginInfo,
  PluginKind,
  PluginManifest,
  PluginSource,
  SystemPluginInfo,
} from './types.js';

const PLUGIN_ID_RE = /^[a-z][a-z0-9-]{1,40}$/;
const RESERVED_PLUGIN_IDS = new Set(['search', 'install', 'system']);
const VALID_KINDS = new Set<PluginKind>(['system', 'middleware', 'provider', 'feature']);

export interface PluginsLockEntry {
  source?: PluginSource;
  repo?: string;
  subpath?: string;
  ref?: string;
  resolvedCommit?: string;
  integrity?: string;
  version?: string;
  installedAt?: string;
  ejected?: boolean;
  ejectedAt?: string;
  ejectedTo?: string;
}

export interface PluginsLockFile {
  schemaVersion: number;
  plugins: Record<string, PluginsLockEntry>;
}

export interface DiscoveredPlugin {
  id: string;
  dirPath: string;
  manifestPath: string;
  source: PluginSource;
  ejected: boolean;
  manifest: PluginManifest;
}

export interface LoadedPluginsResult {
  modules: BotModule[];
  systemPlugins: Array<Omit<SystemPluginInfo, 'enabled'>>;
  failed: FailedPluginInfo[];
  discovered: DiscoveredPlugin[];
}

export function findWorkspaceRoot(startDir = path.resolve(import.meta.dirname, '../../../..')): string {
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
  return path.resolve(import.meta.dirname, '../../../..');
}

export function readPluginsLock(rootDir: string): PluginsLockFile {
  const lockPath = path.join(rootDir, 'local/plugins.lock.json');
  if (!fs.existsSync(lockPath)) {
    return { schemaVersion: 1, plugins: {} };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(lockPath, 'utf8')) as Partial<PluginsLockFile>;
    return {
      schemaVersion: typeof parsed.schemaVersion === 'number' ? parsed.schemaVersion : 1,
      plugins: parsed.plugins && typeof parsed.plugins === 'object' ? parsed.plugins : {},
    };
  } catch {
    return { schemaVersion: 1, plugins: {} };
  }
}

export function validatePluginManifest(raw: unknown, dirPath: string): {
  ok: true;
  manifest: PluginManifest;
} | {
  ok: false;
  error: string;
  idHint: string;
} {
  const fallbackId = path.basename(dirPath);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: '插件清单必须是 JSON 对象', idHint: fallbackId };
  }
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === 'string' ? obj.id.trim() : '';
  if (!PLUGIN_ID_RE.test(id)) {
    return {
      ok: false,
      error: `非法插件 ID "${id}"（需符合 ${PLUGIN_ID_RE.source}）`,
      idHint: id || fallbackId,
    };
  }
  if (RESERVED_PLUGIN_IDS.has(id)) {
    return {
      ok: false,
      error: `插件 ID "${id}" 为系统保留名称，请更换其他 ID`,
      idHint: id,
    };
  }

  const name = typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : id;
  const version = typeof obj.version === 'string' && obj.version.trim() ? obj.version.trim() : '0.1.0';
  const description = typeof obj.description === 'string' ? obj.description : '';
  const rawKind = typeof obj.kind === 'string' ? obj.kind.trim() : 'feature';
  if (!VALID_KINDS.has(rawKind as PluginKind)) {
    return {
      ok: false,
      error: `插件 "${id}" 的 kind 非法："${rawKind}"（仅支持 system/middleware/provider/feature）`,
      idHint: id,
    };
  }
  const kind = rawKind as PluginKind;

  const secrets: string[] = [];
  if (Array.isArray(obj.secrets)) {
    for (const item of obj.secrets) {
      if (typeof item !== 'string' || !item.trim()) continue;
      const key = item.trim();
      if (isCoreProtectedSecret(key)) {
        return {
          ok: false,
          error: `安全拦截：插件 "${id}" 禁止声明内核保留密钥 "${key}"`,
          idHint: id,
        };
      }
      if (!secrets.includes(key)) secrets.push(key);
    }
  }

  const capsObj =
    obj.capabilities && typeof obj.capabilities === 'object' && !Array.isArray(obj.capabilities)
      ? (obj.capabilities as Record<string, unknown>)
      : null;
  const requiredCaps = Array.isArray(capsObj?.required)
    ? capsObj.required.filter((x): x is string => typeof x === 'string')
    : Array.isArray(obj.requiredCapabilities)
      ? obj.requiredCapabilities.filter((x): x is string => typeof x === 'string')
      : [];
  const optionalCaps = Array.isArray(capsObj?.optional)
    ? capsObj.optional.filter((x): x is string => typeof x === 'string')
    : Array.isArray(obj.optionalCapabilities)
      ? obj.optionalCapabilities.filter((x): x is string => typeof x === 'string')
      : [];

  const entryObj =
    obj.entry && typeof obj.entry === 'object' && !Array.isArray(obj.entry)
      ? (obj.entry as Record<string, unknown>)
      : null;

  const defaultPriority = kind === 'middleware' ? 50 : kind === 'provider' ? 60 : 100;
  const priority =
    typeof obj.priority === 'number' && Number.isFinite(obj.priority)
      ? obj.priority
      : defaultPriority;

  const manifest: PluginManifest = {
    id,
    name,
    version,
    kind,
    description,
    author: typeof obj.author === 'string' ? obj.author : undefined,
    license: typeof obj.license === 'string' ? obj.license : undefined,
    homepage: typeof obj.homepage === 'string' ? obj.homepage : undefined,
    compat:
      obj.compat && typeof obj.compat === 'object'
        ? (obj.compat as PluginManifest['compat'])
        : undefined,
    entry: entryObj
      ? {
          server: typeof entryObj.server === 'string' ? entryObj.server : undefined,
          web: typeof entryObj.web === 'string' ? entryObj.web : undefined,
          e2e: typeof entryObj.e2e === 'string' ? entryObj.e2e : undefined,
        }
      : undefined,
    priority,
    uiSlots: Array.isArray(obj.uiSlots) ? (obj.uiSlots as PluginManifest['uiSlots']) : undefined,
    capabilities: { required: requiredCaps, optional: optionalCaps },
    businessEvents: Array.isArray(obj.businessEvents)
      ? obj.businessEvents.filter((x): x is string => typeof x === 'string')
      : undefined,
    commands: Array.isArray(obj.commands)
      ? obj.commands
          .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object' && !Array.isArray(x)))
          .map((c) => {
            const command = typeof c.command === 'string' ? c.command.trim() : '';
            const desc = typeof c.desc === 'string' ? c.desc.trim() : '';
            if (!command || !desc) return null;
            const rawScope = typeof c.scope === 'string' ? c.scope.trim() : 'all';
            const scope: 'c2c' | 'group' | 'all' =
              rawScope === 'c2c' || rawScope === 'group' ? rawScope : 'all';
            const example = typeof c.example === 'string' && c.example.trim() ? c.example.trim() : undefined;
            return { command, desc, example, scope };
          })
          .filter((c): c is NonNullable<typeof c> => Boolean(c))
      : undefined,
    buttonPrefix: typeof obj.buttonPrefix === 'string' && obj.buttonPrefix.trim() ? obj.buttonPrefix.trim() : undefined,
    helpSummary: typeof obj.helpSummary === 'string' && obj.helpSummary.trim() ? obj.helpSummary.trim() : undefined,
    secrets,
    permissions:
      obj.permissions && typeof obj.permissions === 'object'
        ? (obj.permissions as PluginManifest['permissions'])
        : undefined,
  };

  return { ok: true, manifest };
}

function readManifestFromDir(dirPath: string): {
  manifestPath: string;
  raw: unknown;
} | null {
  for (const fileName of ['qqbot-plugin.json', 'module.json']) {
    const candidate = path.join(dirPath, fileName);
    if (fs.existsSync(candidate)) {
      const raw = JSON.parse(fs.readFileSync(candidate, 'utf8'));
      return { manifestPath: candidate, raw };
    }
  }
  return null;
}

export function discoverPluginDirs(rootDir = findWorkspaceRoot()): {
  discovered: DiscoveredPlugin[];
  failed: FailedPluginInfo[];
} {
  const lock = readPluginsLock(rootDir);
  const seenIds = new Set<string>();
  const discovered: DiscoveredPlugin[] = [];
  const failed: FailedPluginInfo[] = [];

  const scanRoots: Array<{ dir: string; defaultSource: PluginSource; isOwned?: boolean }> = [
    { dir: path.join(rootDir, 'plugins'), defaultSource: 'local', isOwned: true },
    { dir: path.join(rootDir, 'modules'), defaultSource: 'local', isOwned: true }, // legacy compat
    { dir: path.join(rootDir, 'local/plugins'), defaultSource: 'community' },
    { dir: path.join(rootDir, 'packages/starter/plugins'), defaultSource: 'builtin' },
  ];

  for (const scanRoot of scanRoots) {
    if (!fs.existsSync(scanRoot.dir)) continue;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(scanRoot.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;

      const pluginDir = path.join(scanRoot.dir, entry.name);
      let manifestBundle: { manifestPath: string; raw: unknown } | null = null;
      try {
        manifestBundle = readManifestFromDir(pluginDir);
      } catch (err) {
        failed.push({
          id: entry.name,
          name: entry.name,
          version: '0.0.0',
          description: '',
          kind: 'feature',
          source: scanRoot.defaultSource,
          dirPath: pluginDir,
          error: `读取清单 JSON 失败：${err instanceof Error ? err.message : String(err)}`,
        });
        continue;
      }

      if (!manifestBundle) continue;

      const validated = validatePluginManifest(manifestBundle.raw, pluginDir);
      if (!validated.ok) {
        failed.push({
          id: validated.idHint,
          name: validated.idHint,
          version: '0.0.0',
          description: '',
          kind: 'feature',
          source: scanRoot.defaultSource,
          dirPath: pluginDir,
          error: validated.error,
        });
        continue;
      }

      const { manifest } = validated;
      if (seenIds.has(manifest.id)) {
        // Precedence: plugins/ > legacy modules/ > local/plugins/ > packages/starter/plugins/
        continue;
      }
      seenIds.add(manifest.id);

      const lockEntry = lock.plugins[manifest.id];
      const isOwnedDir = Boolean(scanRoot.isOwned);
      const source: PluginSource = isOwnedDir
        ? lockEntry?.ejected && lockEntry.source
          ? lockEntry.source
          : 'local'
        : scanRoot.defaultSource === 'builtin'
          ? 'builtin'
          : lockEntry?.source === 'official'
            ? 'official'
            : 'community';

      discovered.push({
        id: manifest.id,
        dirPath: pluginDir,
        manifestPath: manifestBundle.manifestPath,
        source,
        ejected: Boolean(isOwnedDir && lockEntry?.ejected),
        manifest,
      });
    }
  }

  return { discovered, failed };
}

function resolveSafeSubpath(baseDir: string, relativePath: string): string | null {
  const resolved = path.resolve(baseDir, relativePath);
  const baseWithSep = baseDir.endsWith(path.sep) ? baseDir : `${baseDir}${path.sep}`;
  if (resolved !== baseDir && !resolved.startsWith(baseWithSep)) {
    return null;
  }
  if (fs.existsSync(resolved)) {
    try {
      const realBase = fs.realpathSync(baseDir);
      const realTarget = fs.realpathSync(resolved);
      const realBaseWithSep = realBase.endsWith(path.sep) ? realBase : `${realBase}${path.sep}`;
      if (realTarget !== realBase && !realTarget.startsWith(realBaseWithSep)) {
        return null;
      }
    } catch {
      return null;
    }
  }
  return resolved;
}

function resolveServerEntry(plugin: DiscoveredPlugin): string | null {
  const declared = plugin.manifest.entry?.server;
  const candidates = declared ? [declared] : ['./dist/index.js', './dist/src/index.js'];
  for (const rel of candidates) {
    const resolved = resolveSafeSubpath(plugin.dirPath, rel);
    if (resolved && fs.existsSync(resolved)) {
      return resolved;
    }
  }
  return null;
}

function extractModuleExport(modNs: Record<string, unknown>, pluginId: string): BotModule | null {
  if (modNs.default && typeof modNs.default === 'object' && 'setup' in modNs.default) {
    return modNs.default as BotModule;
  }
  const camelId = pluginId.replace(/-([a-z0-9])/g, (_, ch: string) => ch.toUpperCase());
  const candidates = [modNs.plugin, modNs.module, modNs[`${camelId}Module`], modNs[`${camelId}Plugin`]];
  for (const c of candidates) {
    if (c && typeof c === 'object' && 'setup' in c && typeof (c as BotModule).setup === 'function') {
      return c as BotModule;
    }
  }
  for (const val of Object.values(modNs)) {
    if (val && typeof val === 'object' && 'id' in val && 'setup' in val && typeof (val as BotModule).setup === 'function') {
      return val as BotModule;
    }
  }
  return null;
}

export function buildSystemPluginMetas(
  discovered: DiscoveredPlugin[],
): Array<Omit<SystemPluginInfo, 'enabled'>> {
  const items: Array<{ order: number; meta: Omit<SystemPluginInfo, 'enabled'> }> = [];
  for (const plugin of discovered) {
    if (plugin.manifest.kind !== 'system') continue;
    const navSlot = (plugin.manifest.uiSlots ?? []).find((s) => s.slot === 'nav' && s.path);
    items.push({
      order: navSlot?.order ?? plugin.manifest.priority ?? 100,
      meta: {
        id: plugin.id,
        name: plugin.manifest.name,
        description: plugin.manifest.description,
        path: navSlot?.path ?? `/plugins/${plugin.id}`,
        icon: navSlot?.icon ?? 'Puzzle',
        source: plugin.source,
        ejected: plugin.ejected,
      },
    });
  }
  items.sort((a, b) => a.order - b.order || a.meta.id.localeCompare(b.meta.id));
  return items.map((x) => x.meta);
}

export function discoverSystemPluginMetas(
  rootDir = findWorkspaceRoot(),
): Array<Omit<SystemPluginInfo, 'enabled'>> {
  const { discovered } = discoverPluginDirs(rootDir);
  return buildSystemPluginMetas(discovered);
}

export async function loadDiscoveredPlugins(opts?: {
  rootDir?: string;
}): Promise<LoadedPluginsResult> {
  const rootDir = opts?.rootDir ?? findWorkspaceRoot();
  const { discovered, failed } = discoverPluginDirs(rootDir);
  const systemPlugins = buildSystemPluginMetas(discovered);
  const modules: BotModule[] = [];

  for (const plugin of discovered) {
    const entryFile = resolveServerEntry(plugin);
    if (!entryFile) {
      // Pure UI plugins without a server entry are valid; otherwise report error if server entry was explicitly declared.
      if (plugin.manifest.entry?.server) {
        failed.push({
          id: plugin.id,
          name: plugin.manifest.name,
          version: plugin.manifest.version,
          description: plugin.manifest.description,
          kind: plugin.manifest.kind,
          source: plugin.source,
          dirPath: plugin.dirPath,
          error: `未找到声明的服务端入口：${plugin.manifest.entry.server}（请先构建插件）`,
        });
      } else if (plugin.manifest.kind !== 'system') {
        const navSlot = (plugin.manifest.uiSlots ?? []).find((s) => s.slot === 'nav' && s.path);
        modules.push({
          id: plugin.manifest.id,
          name: plugin.manifest.name,
          description: plugin.manifest.description,
          version: plugin.manifest.version,
          kind: plugin.manifest.kind,
          priority: plugin.manifest.priority ?? 100,
          source: plugin.source,
          ejected: plugin.ejected,
          manifest: plugin.manifest,
          nav: {
            path: navSlot?.path ?? `/plugins/${plugin.manifest.id}`,
            label: navSlot?.label ?? plugin.manifest.name,
            icon: navSlot?.icon ?? 'Puzzle',
          },
          setup: () => ({}),
        });
      }
      continue;
    }

    try {
      const modNs = (await import(pathToFileURL(entryFile).href)) as Record<string, unknown>;
      const exported = extractModuleExport(modNs, plugin.id);
      if (!exported) {
        failed.push({
          id: plugin.id,
          name: plugin.manifest.name,
          version: plugin.manifest.version,
          description: plugin.manifest.description,
          kind: plugin.manifest.kind,
          source: plugin.source,
          dirPath: plugin.dirPath,
          error: `插件入口 ${path.basename(entryFile)} 未导出合法的 BotModule/QQBotPlugin（需包含 setup()）`,
        });
        continue;
      }

      modules.push({
        ...exported,
        id: plugin.manifest.id,
        name: plugin.manifest.name || exported.name,
        description: plugin.manifest.description || exported.description,
        version: plugin.manifest.version || exported.version,
        kind: plugin.manifest.kind,
        priority: plugin.manifest.priority ?? exported.priority ?? 100,
        source: plugin.source,
        ejected: plugin.ejected,
        manifest: plugin.manifest,
      });
    } catch (err) {
      failed.push({
        id: plugin.id,
        name: plugin.manifest.name,
        version: plugin.manifest.version,
        description: plugin.manifest.description,
        kind: plugin.manifest.kind,
        source: plugin.source,
        dirPath: plugin.dirPath,
        error: `加载插件失败：${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  modules.sort((a, b) => (a.priority ?? 100) - (b.priority ?? 100) || a.id.localeCompare(b.id));

  return { modules, systemPlugins, failed, discovered };
}
