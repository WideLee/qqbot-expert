import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const cmd = process.argv[2] ?? 'status';
const starterDir = path.resolve(import.meta.dirname, '..');
const pidFile = path.join(starterDir, 'local', 'bot.pid');
const logFile = path.join(starterDir, 'local', 'bot.log');
const entry = path.join(starterDir, 'dist', 'server', 'main.js');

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

function startProcess() {
  const pid = readPid();
  if (pid && isRunning(pid)) {
    console.log(`Bot already running (pid=${pid}).`);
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
  startProcess();
} else {
  console.error(`Unknown command: ${cmd}. Use status | stop | restart.`);
  process.exit(1);
}
