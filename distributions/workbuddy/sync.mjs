import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const rootDir = path.resolve(import.meta.dirname, '../..');
const wbDir = path.resolve(import.meta.dirname);
const skillSrc = path.join(rootDir, 'skills', 'qqbot-dev');
const outDir = path.join(wbDir, 'dist', 'qqbot-dev-expert');

// Refresh bundled offline starter template before syncing skill assets
execFileSync(process.execPath, [path.join(rootDir, 'scripts/pack-starter-template.mjs')], {
  stdio: 'inherit',
});

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

fs.cpSync(path.join(wbDir, '.codebuddy-plugin'), path.join(outDir, '.codebuddy-plugin'), { recursive: true });
fs.cpSync(path.join(wbDir, 'agents'), path.join(outDir, 'agents'), { recursive: true });
if (fs.existsSync(path.join(wbDir, 'avatars'))) {
  fs.cpSync(path.join(wbDir, 'avatars'), path.join(outDir, 'avatars'), { recursive: true });
}
fs.cpSync(skillSrc, path.join(outDir, 'skills', 'qqbot-dev'), { recursive: true });
fs.copyFileSync(path.join(wbDir, 'README.md'), path.join(outDir, 'README.md'));

console.log(`WorkBuddy expert bundle synced to: ${outDir}`);
