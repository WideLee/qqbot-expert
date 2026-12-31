import fs from 'node:fs';
import path from 'node:path';

const scanRoots = [
  path.resolve(import.meta.dirname, '../web'),
  path.resolve(import.meta.dirname, '../plugins'),
  path.resolve(import.meta.dirname, '../../../plugins'),
  path.resolve(import.meta.dirname, '../../../modules'),
];

const failures = [];

function walk(dir) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full);
      continue;
    }
    if (!/\.(css|tsx|ts)$/.test(entry.name)) continue;
    const content = fs.readFileSync(full, 'utf8');

    if (/transition\s*:\s*all\b/.test(content) || /\btransition-all\b/.test(content)) {
      failures.push(`${full}: forbid transition: all (specify explicit CSS properties)`);
    }

    if (entry.name.endsWith('.css') && !full.endsWith(path.join('styles', 'buttons.css'))) {
      if (/\.btn\b[^{]*\{/.test(content)) {
        failures.push(`${full}: do not override .btn visual styles outside web/styles/buttons.css`);
      }
    }
  }
}

for (const root of scanRoots) walk(root);

if (failures.length > 0) {
  console.error(failures.join('\n'));
  process.exit(1);
}

console.log('Button and transition style check passed.');
