import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const rootDir = path.resolve(import.meta.dirname, '..');
const outFile = path.join(rootDir, 'skills/qqbot-dev/assets/starter-template.tar.gz');
const SKIP_DIRS = new Set(['node_modules', 'dist', 'local', '.git', '.qqbot-local']);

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

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'qqbot-pack-'));
const stageDir = path.join(tempRoot, 'starter-template');

try {
  fs.mkdirSync(path.join(stageDir, 'packages'), { recursive: true });
  copyCleanTree(path.join(rootDir, 'packages/sdk'), path.join(stageDir, 'packages/sdk'));
  copyCleanTree(path.join(rootDir, 'packages/starter'), path.join(stageDir, 'packages/starter'));

  for (const fileName of ['tsconfig.base.json', '.gitignore', '.dockerignore', '.editorconfig', '.nvmrc']) {
    const srcFile = path.join(rootDir, fileName);
    if (fs.existsSync(srcFile)) {
      fs.copyFileSync(srcFile, path.join(stageDir, fileName));
    }
  }

  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  execFileSync('tar', ['-czf', outFile, '-C', tempRoot, 'starter-template'], {
    stdio: 'inherit',
    env: { ...process.env, COPYFILE_DISABLE: '1' },
  });

  const sizeBytes = fs.statSync(outFile).size;
  const sizeKb = (sizeBytes / 1024).toFixed(1);
  console.log(`Packed offline starter template: ${outFile} (${sizeKb} KB)`);
} finally {
  fs.rmSync(tempRoot, { recursive: true, force: true });
}
