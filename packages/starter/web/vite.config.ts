import fs from 'node:fs';
import path from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const VIRTUAL_ID = 'virtual:qqbot-plugins';
const RESOLVED_VIRTUAL_ID = `\0${VIRTUAL_ID}`;
const PLUGIN_ID_RE = /^[a-z][a-z0-9-]{1,40}$/;

function findWorkspaceRoot(startDir: string): string {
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
  return path.resolve(startDir, '../../..');
}

function readPluginsLock(rootDir: string): Record<string, { source?: string; ejected?: boolean }> {
  const lockPath = path.join(rootDir, 'local/plugins.lock.json');
  if (!fs.existsSync(lockPath)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(lockPath, 'utf8')) as {
      plugins?: Record<string, { source?: string; ejected?: boolean }>;
    };
    return parsed.plugins ?? {};
  } catch {
    return {};
  }
}

function resolveSafeSubpath(baseDir: string, relativePath: string): string | null {
  const resolved = path.resolve(baseDir, relativePath);
  const baseWithSep = baseDir.endsWith(path.sep) ? baseDir : `${baseDir}${path.sep}`;
  if (resolved !== baseDir && !resolved.startsWith(baseWithSep)) return null;
  if (fs.existsSync(resolved)) {
    try {
      const realBase = fs.realpathSync(baseDir);
      const realTarget = fs.realpathSync(resolved);
      const realBaseWithSep = realBase.endsWith(path.sep) ? realBase : `${realBase}${path.sep}`;
      if (realTarget !== realBase && !realTarget.startsWith(realBaseWithSep)) return null;
    } catch {
      return null;
    }
  }
  return resolved;
}

function discoverWebPlugins(rootDir: string): Array<{
  id: string;
  name: string;
  version: string;
  kind: string;
  source: string;
  uiSlots: unknown[];
  webEntryAbs: string;
}> {
  const lock = readPluginsLock(rootDir);
  const seen = new Set<string>();
  const results: Array<{
    id: string;
    name: string;
    version: string;
    kind: string;
    source: string;
    uiSlots: unknown[];
    webEntryAbs: string;
  }> = [];

  const roots = [
    { dir: path.join(rootDir, 'plugins'), defaultSource: 'local', isOwned: true },
    { dir: path.join(rootDir, 'modules'), defaultSource: 'local', isOwned: true }, // legacy compat
    { dir: path.join(rootDir, 'local/plugins'), defaultSource: 'community' },
    { dir: path.join(rootDir, 'packages/starter/plugins'), defaultSource: 'builtin' },
  ];

  for (const scanRoot of roots) {
    if (!fs.existsSync(scanRoot.dir)) continue;
    const entries = fs.readdirSync(scanRoot.dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;

      const pluginDir = path.join(scanRoot.dir, entry.name);
      const manifestPath = fs.existsSync(path.join(pluginDir, 'qqbot-plugin.json'))
        ? path.join(pluginDir, 'qqbot-plugin.json')
        : fs.existsSync(path.join(pluginDir, 'module.json'))
          ? path.join(pluginDir, 'module.json')
          : null;
      if (!manifestPath) continue;

      let manifest: Record<string, unknown>;
      try {
        manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
      } catch {
        continue;
      }

      const id = typeof manifest.id === 'string' ? manifest.id.trim() : '';
      if (!PLUGIN_ID_RE.test(id) || ['search', 'install', 'system'].includes(id) || seen.has(id)) continue;

      const entryObj =
        manifest.entry && typeof manifest.entry === 'object'
          ? (manifest.entry as Record<string, unknown>)
          : {};
      const webCandidates: string[] = [];
      if (typeof entryObj.web === 'string' && entryObj.web.trim()) {
        webCandidates.push(entryObj.web.trim());
      }
      webCandidates.push('./src/ui/entry.tsx', './src/ui/entry.ts', './src/ui/entry.js');

      let webEntryAbs: string | null = null;
      for (const rel of webCandidates) {
        const candidate = resolveSafeSubpath(pluginDir, rel);
        if (candidate && fs.existsSync(candidate)) {
          webEntryAbs = candidate;
          break;
        }
      }
      if (!webEntryAbs) continue;

      seen.add(id);
      const lockEntry = lock[id];
      const source =
        scanRoot.isOwned
          ? lockEntry?.ejected && lockEntry.source
            ? lockEntry.source
            : 'local'
          : scanRoot.defaultSource === 'builtin'
            ? 'builtin'
            : lockEntry?.source === 'official'
              ? 'official'
              : 'community';

      results.push({
        id,
        name: typeof manifest.name === 'string' ? manifest.name : id,
        version: typeof manifest.version === 'string' ? manifest.version : '0.1.0',
        kind: typeof manifest.kind === 'string' ? manifest.kind : 'feature',
        source,
        uiSlots: Array.isArray(manifest.uiSlots) ? manifest.uiSlots : [],
        webEntryAbs,
      });
    }
  }

  return results;
}

function qqbotPluginsVitePlugin(rootDir: string): Plugin {
  return {
    name: 'qqbot-plugins-virtual',
    resolveId(id) {
      if (id === VIRTUAL_ID) return RESOLVED_VIRTUAL_ID;
      return null;
    },
    load(id) {
      if (id !== RESOLVED_VIRTUAL_ID) return null;
      const plugins = discoverWebPlugins(rootDir);
      const imports: string[] = [];
      const entries: string[] = [];

      plugins.forEach((p, idx) => {
        const ident = `pluginEntry_${idx}`;
        const normalizedPath = p.webEntryAbs.replace(/\\/g, '/');
        imports.push(`import * as ${ident}Ns from ${JSON.stringify(normalizedPath)};`);
        entries.push(`{
  id: ${JSON.stringify(p.id)},
  name: ${JSON.stringify(p.name)},
  version: ${JSON.stringify(p.version)},
  kind: ${JSON.stringify(p.kind)},
  source: ${JSON.stringify(p.source)},
  uiSlots: ${JSON.stringify(p.uiSlots)},
  entry: (${ident}Ns.default ?? ${ident}Ns)
}`);
      });

      return `${imports.join('\n')}
export const DISCOVERED_WEB_PLUGINS = [
${entries.join(',\n')}
];
`;
    },
  };
}

const workspaceRoot = findWorkspaceRoot(import.meta.dirname);

export default defineConfig({
  root: path.resolve(import.meta.dirname),
  plugins: [react(), qqbotPluginsVitePlugin(workspaceRoot)],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname),
    },
    dedupe: ['react', 'react-dom', 'lucide-react'],
  },
  build: {
    outDir: path.resolve(import.meta.dirname, '../dist/web'),
    emptyOutDir: true,
  },
  server: {
    port: 5173,
    fs: {
      allow: [
        workspaceRoot,
        path.join(workspaceRoot, 'plugins'),
        path.join(workspaceRoot, 'modules'),
        path.join(workspaceRoot, 'local/plugins'),
        path.join(workspaceRoot, 'packages/starter/plugins'),
      ],
    },
    proxy: {
      '/api': 'http://127.0.0.1:3210',
      '/webhook': 'http://127.0.0.1:3210',
    },
  },
});
