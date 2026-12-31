import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

function findWorkspaceRoot(startDir) {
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

const rootDir = findWorkspaceRoot(import.meta.dirname);
const scanRoots = [
  path.join(rootDir, 'plugins'),
  path.join(rootDir, 'modules'), // legacy compat
  path.join(rootDir, 'local/plugins'),
  path.join(rootDir, 'packages/starter/plugins'),
];

const seenPluginIds = new Set();
let builtCount = 0;
let failedCount = 0;

const tscBin = path.join(rootDir, 'node_modules/typescript/bin/tsc');

for (const scanRoot of scanRoots) {
  if (!fs.existsSync(scanRoot)) continue;
  const entries = fs.readdirSync(scanRoot, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;

    const pluginDir = path.join(scanRoot, entry.name);
    const realScanRoot = fs.realpathSync(scanRoot);
    const realPluginDir = fs.realpathSync(pluginDir);
    const rootWithSep = realScanRoot.endsWith(path.sep) ? realScanRoot : `${realScanRoot}${path.sep}`;
    if (!realPluginDir.startsWith(rootWithSep)) continue;
    const manifestPath = fs.existsSync(path.join(pluginDir, 'qqbot-plugin.json'))
      ? path.join(pluginDir, 'qqbot-plugin.json')
      : fs.existsSync(path.join(pluginDir, 'module.json'))
        ? path.join(pluginDir, 'module.json')
        : null;
    if (!manifestPath) continue;

    let id = entry.name;
    try {
      const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      if (typeof m.id === 'string' && m.id.trim()) id = m.id.trim();
    } catch {
      // keep folder name
    }
    if (seenPluginIds.has(id)) continue;
    seenPluginIds.add(id);

    const tsconfigPath = path.join(pluginDir, 'tsconfig.json');
    if (!fs.existsSync(tsconfigPath)) continue;

    console.log(`[build-plugins] Building ${id} (${path.relative(rootDir, pluginDir)})`);
    try {
      execFileSync(process.execPath, [tscBin, '-p', tsconfigPath], {
        cwd: pluginDir,
        stdio: 'inherit',
      });
      builtCount += 1;
    } catch (err) {
      // Keep core build resilient when a third-party plugin under local/plugins fails to compile
      if (scanRoot.includes(`${path.sep}local${path.sep}`)) {
        console.warn(`[build-plugins] Community plugin "${id}" failed to compile (isolated).`);
        failedCount += 1;
      } else {
        throw err;
      }
    }
  }
}

console.log(`[build-plugins] Done: ${builtCount} built, ${failedCount} isolated failure(s).`);
