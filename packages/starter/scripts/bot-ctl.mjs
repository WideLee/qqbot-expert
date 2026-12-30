import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const cmd = process.argv[2] ?? 'status';
const starterDir = path.resolve(import.meta.dirname, '..');
const localDir = process.env.LOCAL_DIR ? path.resolve(process.env.LOCAL_DIR) : path.join(starterDir, 'local');
const pidFile = path.join(localDir, 'bot.pid');
const logFile = path.join(localDir, 'bot.log');
const entry = path.join(starterDir, 'dist', 'server', 'main.js');
const adminCli = path.join(starterDir, 'dist', 'server', 'cli-admin.js');
const port = Number(process.env.PORT) || 3210;
const baseUrl = `http://127.0.0.1:${port}`;

function readPid() {
  if (!fs.existsSync(pidFile)) return null;
  const pid = Number(fs.readFileSync(pidFile, 'utf8').trim());
  return Number.isInteger(pid) && pid > 0 ? pid : null;
}

function isRunning(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitForHealth(timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(800) });
      if (res.ok) return true;
    } catch {
      // retry until deadline
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

function printMagicLink() {
  if (process.env.PUBLIC_ADMIN_UI === 'false') return;
  if (!fs.existsSync(adminCli)) return;
  try {
    const out = execFileSync(process.execPath, [adminCli, 'link', '--base-url', baseUrl], {
      cwd: starterDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      env: process.env,
    });
    if (out.trim()) process.stdout.write(out);
  } catch {
    // non-fatal: server is already running
  }
}

async function stopProcess() {
  const pid = readPid();
  if (!pid || !isRunning(pid)) {
    if (fs.existsSync(pidFile)) fs.unlinkSync(pidFile);
    console.log('Bot is not running.');
    return;
  }
  process.kill(pid, 'SIGTERM');
  for (let i = 0; i < 20; i += 1) {
    await new Promise((r) => setTimeout(r, 150));
    if (!isRunning(pid)) break;
  }
  if (fs.existsSync(pidFile)) fs.unlinkSync(pidFile);
  console.log(`Stopped bot process (pid=${pid}).`);
}

async function startProcess() {
  const pid = readPid();
  if (pid && isRunning(pid)) {
    console.log(`Bot already running (pid=${pid}).`);
    printMagicLink();
    return;
  }
  fs.mkdirSync(path.dirname(pidFile), { recursive: true });
  const out = fs.openSync(logFile, 'a');
  const child = spawn(process.execPath, [entry], {
    cwd: starterDir,
    detached: true,
    windowsHide: true,
    stdio: ['ignore', out, out],
    env: process.env,
  });
  child.unref();
  fs.writeFileSync(pidFile, String(child.pid), 'utf8');
  console.log(`Started bot process (pid=${child.pid}), logs: ${logFile}`);
  const healthy = await waitForHealth(5000);
  if (healthy) {
    console.log(`Bot health OK: ${baseUrl}/api/health`);
    printMagicLink();
  } else {
    console.log(`Bot process started, still warming up (check logs: ${logFile}; run 'npm run admin:link' once healthy).`);
  }
}

if (cmd === 'status') {
  const pid = readPid();
  if (pid && isRunning(pid)) {
    console.log(`RUNNING pid=${pid}`);
  } else {
    console.log('STOPPED');
  }
} else if (cmd === 'stop') {
  await stopProcess();
} else if (cmd === 'restart') {
  await stopProcess();
  await startProcess();
} else {
  console.error(`Unknown command: ${cmd}. Use status | stop | restart.`);
  process.exit(1);
}
