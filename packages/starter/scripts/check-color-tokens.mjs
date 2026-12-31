import fs from 'node:fs';
import path from 'node:path';

const tokensPath = path.resolve(import.meta.dirname, '../web/styles/tokens.css');
const source = fs.readFileSync(tokensPath, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

const failures = [];
const blocks = [...source.matchAll(/([^{]+)\{([^}]*)\}/g)];

const rootDefs = new Map();

for (const [, rawSelector, body] of blocks) {
  const selector = rawSelector.trim();
  const blockDefs = new Map();
  for (const [, name, value] of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    if (blockDefs.has(name)) {
      failures.push(`[${selector}] Duplicate public token: ${name}`);
    }
    blockDefs.set(name, value.trim());
    if (selector === ':root') {
      rootDefs.set(name, value.trim());
    }
  }

  for (const [name, value] of blockDefs) {
    if (selector !== ':root' && !rootDefs.has(name)) {
      failures.push(`[${selector}] Overrides token not defined in :root: ${name}`);
    }
    for (const [, dependency] of value.matchAll(/var\((--[\w-]+)/g)) {
      if (!dependency.startsWith('--ds-')) {
        failures.push(`[${selector}] ${name} depends on non-ds token ${dependency}`);
      }
      if (!rootDefs.has(dependency) && !blockDefs.has(dependency)) {
        failures.push(`[${selector}] ${name} references undefined token ${dependency}`);
      }
    }
  }
}

const visited = new Set();
function visit(name, stack = []) {
  if (stack.includes(name)) {
    failures.push(`Cycle detected: ${[...stack, name].join(' -> ')}`);
    return;
  }
  if (visited.has(name)) return;
  for (const [, dep] of (rootDefs.get(name) ?? '').matchAll(/var\((--[\w-]+)/g)) {
    visit(dep, [...stack, name]);
  }
  visited.add(name);
}
for (const name of rootDefs.keys()) visit(name);

for (const [state, other] of [
  ['--ds-table-selected-bg', '--ds-item-hover-bg'],
  ['--ds-field-hover-border', '--ds-choice-hover-border'],
]) {
  if (rootDefs.get(state)?.includes(other)) {
    failures.push(`${state} must share a semantic foundation, not depend on ${other}`);
  }
}

if (failures.length > 0) {
  console.error(failures.join('\n'));
  process.exit(1);
}

// Enforce zero hardcoded hex colors outside tokens.css
const starterDir = path.resolve(import.meta.dirname, '..');
const repoRoot = path.resolve(starterDir, '../..');
const scanRoots = [path.join(starterDir, 'web'), path.join(starterDir, 'plugins')];
for (const containerName of ['plugins', 'modules']) {
  const dir = path.join(repoRoot, containerName);
  if (fs.existsSync(dir)) {
    for (const mod of fs.readdirSync(dir)) {
      const uiDir = path.join(dir, mod, 'src', 'ui');
      if (fs.existsSync(uiDir)) scanRoots.push(uiDir);
    }
  }
}

const hexFailures = [];
const undefinedVarFailures = [];
const hexRe = /#[0-9a-fA-F]{3,8}\b/g;
const varUseRe = /var\((--ds-[\w-]+)/g;
function scanDir(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      scanDir(full);
      continue;
    }
    if (!/\.(css|tsx|ts)$/.test(entry.name)) continue;
    if (full === tokensPath) continue;
    const raw = fs
      .readFileSync(full, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');
    const hits = raw.match(hexRe);
    if (hits && hits.length > 0) {
      hexFailures.push(`${path.relative(repoRoot, full)}: hardcoded hex color(s) found: ${Array.from(new Set(hits)).join(', ')}`);
    }
    const missing = new Set();
    for (const [, tokenName] of raw.matchAll(varUseRe)) {
      if (!rootDefs.has(tokenName)) missing.add(tokenName);
    }
    if (missing.size > 0) {
      undefinedVarFailures.push(
        `${path.relative(repoRoot, full)}: undefined --ds-* token(s): ${Array.from(missing).join(', ')}`,
      );
    }
  }
}
for (const root of scanRoots) scanDir(root);

if (hexFailures.length > 0 || undefinedVarFailures.length > 0) {
  console.error([...hexFailures, ...undefinedVarFailures].join('\n'));
  process.exit(1);
}

console.log(`Color token graph passed: ${rootDefs.size} root tokens across ${blocks.length} theme blocks verified, 0 hardcoded hex colors, 0 undefined --ds-* tokens.`);
