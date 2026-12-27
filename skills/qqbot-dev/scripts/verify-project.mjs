import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const cwd = process.cwd();
if (!fs.existsSync(path.join(cwd, 'packages/starter'))) {
  console.log('未检测到 QQBot Starter monorepo（packages/starter），跳过 Starter 专属验证门禁。');
  console.log('独立项目请自行运行该项目的 build / test / lint，并对照 references/qqbot-2026-api.md 核验协议约束。');
  process.exit(0);
}

const steps = [
  ['Build workspace', 'npm run build'],
  ['Check color tokens', 'npm run ui:check-colors'],
  ['Check button and transition styles', 'npm run ui:check-buttons'],
  ['Run SDK unit tests', 'npm test'],
  ['Run headless E2E suite', 'npm run test:e2e'],
];

for (const [label, cmd] of steps) {
  console.log(`\n==> ${label}: ${cmd}`);
  execSync(cmd, { stdio: 'inherit' });
}

console.log('\nAll QQBot verification checks passed.');
