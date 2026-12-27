import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  buildLocalAdminAuthHeader,
  checkGhStatus,
  copyToClipboard,
  loadRepoConfig,
  redactSecrets,
  resolveLocalDirs,
} from './_qqbot-mini.mjs';

const args = process.argv.slice(2);
function getFlagValue(flag, fallback = '') {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
}

const asJson = args.includes('--json');
const ticketOnly = args.includes('--ticket');
const githubIssueMode = args.includes('--github-issue');
const issueTypeRaw = getFlagValue('--type', 'bug');
const issueType = issueTypeRaw === 'feature' || issueTypeRaw === 'doc' ? issueTypeRaw : 'bug';
const customTitle = redactSecrets(getFlagValue('--title', ''));
const maxUrlLen = Math.max(400, Number(getFlagValue('--max-url-len', '4000')) || 4000);
const port = Number(getFlagValue('--port', process.env.PORT ?? '3210'));

const repoConfig = loadRepoConfig();
const supportAssistantName = repoConfig.supportAssistant?.name ?? 'QQ机器人开放平台小助手';
const supportAssistantUin = repoConfig.supportAssistant?.uin ?? '3889000008';
const supportAssistantUrl = repoConfig.supportAssistant?.url ?? 'https://bot.q.qq.com/s/uckE84ipNe';
const supportQrAssetPath = path.resolve(import.meta.dirname, '../assets/qqbot-support-assistant-qr.png');

const cwd = process.cwd();
const dirs = resolveLocalDirs(cwd);
const hasStarterLayout = dirs.isStarterRoot || fs.existsSync(path.join(cwd, 'local'));
if (!hasStarterLayout && !githubIssueMode) {
  console.log('未检测到 QQBot Starter 运行目录（packages/starter），请确认已在 Starter 根目录运行，或加 --github-issue 生成问题反馈报告。');
  process.exit(0);
}

const localDir = dirs.localDir;
const pidFile = dirs.pidPath;
const secretsFile = dirs.secretsPath;
const dbFile = dirs.dbPath;
const logFile = dirs.logPath;

function readBaseVersion() {
  const metaPath = path.join(cwd, '.qqbot-base.json');
  if (!fs.existsSync(metaPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  } catch {
    return null;
  }
}

function checkProcesses() {
  let pidFromFile = null;
  let pidFileRunning = false;
  if (fs.existsSync(pidFile)) {
    const raw = Number(fs.readFileSync(pidFile, 'utf8').trim());
    if (Number.isInteger(raw) && raw > 0) {
      pidFromFile = raw;
      try {
        process.kill(raw, 0);
        pidFileRunning = true;
      } catch {
        pidFileRunning = false;
      }
    }
  }

  let matched = [];
  if (process.platform === 'win32') {
    try {
      const out = execSync(
        'powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like \'*dist/server/main.js*\' -or $_.CommandLine -like \'*dist\\\\server\\\\main.js*\' } | ForEach-Object { \\"$($_.ProcessId) $($_.CommandLine)\\" }"',
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
      );
      for (const line of out.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.includes('diagnose.mjs')) continue;
        const firstSpace = trimmed.indexOf(' ');
        if (firstSpace > 0) {
          matched.push({
            pid: Number(trimmed.slice(0, firstSpace)),
            command: redactSecrets(trimmed.slice(firstSpace + 1)),
          });
        }
      }
    } catch {
      // Fallback to PID file check below
    }
  } else {
    try {
      const out = execSync('ps -axo pid,command', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      for (const line of out.split('\n')) {
        if (line.includes('dist/server/main.js') && !line.includes('diagnose.mjs')) {
          const trimmed = line.trim();
          const firstSpace = trimmed.indexOf(' ');
          if (firstSpace > 0) {
            matched.push({
              pid: Number(trimmed.slice(0, firstSpace)),
              command: redactSecrets(trimmed.slice(firstSpace + 1)),
            });
          }
        }
      }
    } catch {
      // Portable fallback when ps is unavailable
    }
  }

  if (matched.length === 0 && pidFileRunning && pidFromFile) {
    matched.push({ pid: pidFromFile, command: 'dist/server/main.js (from bot.pid)' });
  }

  return {
    pidFromFile,
    pidFileRunning,
    runningCount: matched.length,
    duplicateWarning: matched.length > 1,
    processes: matched,
  };
}

function readSecretsSummary() {
  if (!fs.existsSync(secretsFile)) {
    return { exists: false, keys: [] };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(secretsFile, 'utf8'));
    const keys = Object.keys(parsed || {}).map((k) => {
      const val = parsed[k];
      const str = typeof val === 'string' ? val : '';
      return { key: k, configured: str.length > 0, length: str.length };
    });
    return { exists: true, keys };
  } catch (err) {
    return { exists: true, error: err instanceof Error ? err.message : String(err), keys: [] };
  }
}

function readOfflineSqlite() {
  if (!fs.existsSync(dbFile)) return null;
  let db;
  try {
    db = new DatabaseSync(dbFile, { readOnly: true });
  } catch {
    try {
      db = new DatabaseSync(dbFile);
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) };
    }
  }

  try {
    const kvRow = db
      .prepare("SELECT value_json FROM module_kv WHERE namespace = 'core' AND key = 'runtime_config'")
      .get();
    let runtimeConfig = null;
    if (kvRow && typeof kvRow.value_json === 'string') {
      try {
        runtimeConfig = JSON.parse(kvRow.value_json);
      } catch {
        runtimeConfig = null;
      }
    }

    const groups = db
      .prepare('SELECT group_openid, name, active, recv_scope, proactive_enabled, message_count, last_active_at FROM groups ORDER BY last_active_at DESC LIMIT 20')
      .all();

    const recentIssues = db
      .prepare("SELECT id, received_at, category, event_type, scene_type, scene_id, matched_module, decision, err_code, trace_id, summary, diagnosis, latency_ms FROM events WHERE decision IN ('failed', 'degraded') ORDER BY received_at DESC LIMIT 20")
      .all();

    const recentEvents = db
      .prepare('SELECT id, received_at, category, event_type, scene_type, scene_id, matched_module, decision, err_code, trace_id, summary, diagnosis, latency_ms FROM events ORDER BY received_at DESC LIMIT 15')
      .all();

    return { runtimeConfig, groups, recentIssues, recentEvents };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  } finally {
    try {
      db.close();
    } catch {
      // ignore
    }
  }
}

function readLogTail(linesCount = 40) {
  if (!fs.existsSync(logFile)) return [];
  const raw = fs.readFileSync(logFile, 'utf8');
  return raw
    .split('\n')
    .filter(Boolean)
    .slice(-linesCount)
    .map((line) => redactSecrets(line));
}

async function probeLiveDiagnostics() {
  if (!hasStarterLayout) {
    return { reachable: false, error: 'standalone directory (no Starter detected)' };
  }
  try {
    const authHeader = buildLocalAdminAuthHeader(localDir);
    const res = await fetch(`http://127.0.0.1:${port}/api/diagnostics`, {
      headers: authHeader ? { Authorization: authHeader } : undefined,
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) return { reachable: false, status: res.status };
    const data = await res.json();
    return { reachable: true, status: res.status, data };
  } catch (err) {
    return { reachable: false, error: err instanceof Error ? err.message : String(err) };
  }
}

function formatBeijingTime(iso) {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return String(iso ?? '');
  return new Date(ms).toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai',
    hour12: false,
  });
}

function buildOfflineTicket(offlineData) {
  const cfg = offlineData?.sqlite?.runtimeConfig;
  const issues = Array.isArray(offlineData?.sqlite?.recentIssues) ? offlineData.sqlite.recentIssues : [];
  const seen = new Set();
  const sample = issues
    .filter((item) => {
      const key = `${item.err_code ?? ''}|${item.trace_id ?? ''}|${item.event_type}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 3);

  const lines = [
    '【QQBot 平台问题反馈】',
    `机器人 AppID：${cfg?.appId || '（未配置）'}`,
    `接入模式：${cfg?.transportMode || 'unknown'}`,
    `运行环境：Node ${process.version}`,
  ];
  if (sample.length > 0) {
    lines.push('异常记录（已脱敏，不含任何密钥或消息正文）：');
    sample.forEach((item, idx) => {
      lines.push(
        `${idx + 1}. 时间：${formatBeijingTime(item.received_at)}（北京时间） / ${item.received_at}`,
        `   事件/接口：${item.event_type} | 场景：${item.scene_type ?? '-'}${item.scene_id ? ` (${item.scene_id})` : ''}`,
        `   错误码：${item.err_code ?? '-'} | trace_id：${item.trace_id ?? '-'}`,
        `   现象摘要：${redactSecrets(item.summary ?? '')}`,
      );
    });
  } else {
    lines.push(
      `反馈时间：${formatBeijingTime(new Date().toISOString())}（北京时间）`,
      '异常记录：暂未捕获到 failed/degraded 事件，请补充现象与大概发生时间。',
    );
  }
  return lines.join('\n');
}

function buildGitHubIssueMarkdown(reportObj, baseMeta) {
  const liveData = reportObj.diagnostics;
  const offlineIssues = reportObj.offlineFallback?.sqlite?.recentIssues ?? [];
  const issuesRaw = liveData?.recentIssues ?? offlineIssues;
  const seen = new Set();
  const dedupedIssues = issuesRaw
    .filter((item) => {
      const code = item.errCode ?? item.err_code ?? '';
      const ev = item.eventType ?? item.event_type ?? '';
      const dec = item.decision ?? '';
      const key = `${dec}|${code}|${ev}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 5);

  const mode = liveData?.runtime?.mode ?? reportObj.offlineFallback?.sqlite?.runtimeConfig?.transportMode ?? 'standalone';
  const connected = liveData ? String(Boolean(liveData.runtime?.connected)) : 'n/a';
  const counts = liveData?.eventCounts;
  const lines = [
    '### 问题描述',
    '（请在这里用一两句话说明你遇到了什么问题、原本期望什么结果）',
    '',
    '### 复现步骤',
    '1. ',
    '2. ',
    '',
    '### 环境信息（已自动脱敏）',
    `- OS: ${process.platform} (${os.release()}) / ${process.arch}`,
    `- Node.js: ${process.version}`,
    `- 底座版本: ${baseMeta?.ref ?? (dirs.hasStarterRepo ? 'monorepo' : 'standalone')}`,
    `- 模式 / 连接状态: ${mode} / connected=${connected}`,
    `- 运行进程数: ${reportObj.processes.runningCount}${reportObj.processes.duplicateWarning ? ' (⚠️ 检测到多进程)' : ''}`,
  ];

  if (counts) {
    lines.push(`- 事件统计: total=${counts.total}, replied=${counts.replied}, degraded=${counts.degraded}, failed=${counts.failed}`);
  }

  if (liveData?.autoHints?.length) {
    lines.push('', '### 自动诊断提示');
    for (const h of liveData.autoHints.slice(0, 5)) {
      lines.push(`- ${redactSecrets(h)}`);
    }
  }

  if (dedupedIssues.length > 0) {
    lines.push('', '### 最近异常/降级摘要（去重，最多 5 条）');
    for (const item of dedupedIssues) {
      const dec = String(item.decision ?? '').toUpperCase();
      const ev = item.eventType ?? item.event_type ?? '-';
      const err = item.errCode ?? item.err_code ?? '-';
      const summary = redactSecrets(item.summary ?? '');
      lines.push(`- [${dec}] \`${ev}\` err=\`${err}\`: ${summary}`);
    }
  }

  lines.push('', '> 已确认不包含 `AppSecret`、LLM API Key、`ADMIN_ACCESS_TOKEN` 或真实群聊正文。');
  return lines.join('\n');
}

const processes = hasStarterLayout ? checkProcesses() : { pidFromFile: null, pidFileRunning: false, runningCount: 0, duplicateWarning: false, processes: [] };
const live = await probeLiveDiagnostics();
const offline = live.reachable || !hasStarterLayout
  ? null
  : {
      secrets: readSecretsSummary(),
      sqlite: readOfflineSqlite(),
      logTail: readLogTail(40),
    };

const readyToCopyText =
  live.reachable && live.data?.supportEscalation?.readyToCopyText
    ? live.data.supportEscalation.readyToCopyText
    : buildOfflineTicket(offline);

const supportEscalation = {
  assistantName: supportAssistantName,
  assistantUin: supportAssistantUin,
  assistantUrl: supportAssistantUrl,
  qrAssetPath: fs.existsSync(supportQrAssetPath) ? supportQrAssetPath : '',
  readyToCopyText,
};

const report = {
  generatedAt: new Date().toISOString(),
  port,
  processes,
  liveReachable: live.reachable,
  diagnostics: live.reachable ? live.data : null,
  offlineFallback: offline,
  supportEscalation,
};

if (githubIssueMode) {
  const baseMeta = readBaseVersion();
  const ghStatus = checkGhStatus();
  const templateMap = {
    bug: { template: 'bug_report.yml', labels: 'bug', prefix: '[Bug] ', bodyField: 'diagnostics' },
    feature: { template: 'feature_request.yml', labels: 'enhancement', prefix: '[Feature] ', bodyField: 'problem' },
    doc: { template: 'api_doc_gap.yml', labels: 'documentation', prefix: '[Docs/API] ', bodyField: 'detail' },
  };
  const meta = templateMap[issueType];
  const title = customTitle || `${meta.prefix}请补充一句话标题`;
  const fullMarkdown = buildGitHubIssueMarkdown(report, baseMeta);

  fs.mkdirSync(localDir, { recursive: true });
  const reportPath = path.join(localDir, 'github-issue-report.md');
  fs.writeFileSync(reportPath, `# ${title}\n\n${fullMarkdown}\n`, 'utf8');

  const buildUrl = (bodyText) => {
    const params = new URLSearchParams({
      template: meta.template,
      labels: meta.labels,
      title,
      [meta.bodyField]: bodyText,
    });
    return `${repoConfig.newIssueUrl}?${params.toString()}`;
  };

  let issueUrl = buildUrl(fullMarkdown);
  let truncated = false;
  let copiedToClipboard = false;
  if (issueUrl.length > maxUrlLen) {
    truncated = true;
    copiedToClipboard = copyToClipboard(fullMarkdown);
    const shortBody = [
      '<!-- 完整脱敏诊断报告已保存至 github-issue-report.md，并尝试自动复制到剪贴板 -->',
      '请直接在此处按 `Cmd+V` / `Ctrl+V` 粘贴，或将 `github-issue-report.md` 拖入编辑框上传。',
      '',
      `环境摘要：Node ${process.version} / ${process.platform} / 底座 ${baseMeta?.ref ?? (dirs.hasStarterRepo ? 'monorepo' : 'standalone')}`,
    ].join('\n');
    issueUrl = buildUrl(shortBody);
  }

  const ghCommand = `gh issue create --repo ${repoConfig.fullName} --label ${meta.labels} --title "${title.replace(/"/g, '\\"')}" --body-file "${reportPath}"`;
  const payload = {
    repo: repoConfig.fullName,
    issueType,
    title,
    issueUrl,
    urlLength: issueUrl.length,
    truncated,
    copiedToClipboard,
    reportPath,
    ghStatus,
    ghCommand,
  };

  if (asJson) {
    console.log(JSON.stringify(payload, null, 2));
  } else {
    console.log(`=== QQBotExpert GitHub Issue 提交助手 (${repoConfig.fullName}) ===`);
    console.log(`脱敏报告已保存: ${reportPath}`);
    console.log(`gh CLI 状态: ${ghStatus.installed ? (ghStatus.authenticated ? '已安装且已登录（推荐）' : '已安装但未登录（可运行 gh auth login --web）') : '未安装（默认走零安装网页通道）'}`);
    if (ghStatus.installed && ghStatus.authenticated) {
      console.log(`可直接让用户确认草稿后执行:\n  ${ghCommand}`);
    }
    if (truncated) {
      console.log(
        copiedToClipboard
          ? '提示: 完整报告超出 URL 安全长度，已自动复制到剪贴板；点开链接后按 Cmd+V / Ctrl+V 粘贴或拖入 .md 附件。'
          : '提示: 完整报告超出 URL 安全长度，点开链接后请粘贴 reportPath 文件内容或将其拖入编辑框上传。',
      );
    }
    console.log(`一键预填链接 (${issueUrl.length} chars): ${issueUrl}`);
  }
  process.exit(0);
}

if (ticketOnly) {
  console.log(`反馈对象：${supportAssistantName}（QQ：${supportAssistantUin}）`);
  console.log(`反馈链接：${supportAssistantUrl}`);
  if (supportEscalation.qrAssetPath) {
    console.log(`添加二维码：${supportEscalation.qrAssetPath}`);
  }
  console.log('\n--- 可直接复制发送的反馈内容 ---');
  console.log(readyToCopyText);
  process.exit(0);
}

if (asJson) {
  console.log(JSON.stringify(report, null, 2));
  process.exit(0);
}

console.log('=== QQBot 诊断报告 (Agent Doctor) ===');
console.log(`时间: ${report.generatedAt}`);
console.log(`端口: ${port} | 在线接口: ${live.reachable ? '可达' : `不可达 (${live.error ?? live.status})`}`);
console.log(
  `运行进程: ${processes.runningCount} 个` +
    (processes.duplicateWarning ? '  [警告: 检测到多进程，可能导致 WebSocket 互相顶号!]' : '') +
    (processes.pidFromFile ? ` (bot.pid=${processes.pidFromFile}, ${processes.pidFileRunning ? '存活' : '已失效'})` : ''),
);

if (live.reachable && live.data) {
  const d = live.data;
  console.log(`\n[运行状态]`);
  console.log(`  模式: ${d.runtime.mode} | 连接状态: ${d.runtime.connected ? '已连接' : '未连接'} | LLM: ${d.runtime.llmMode}`);
  console.log(`  AppID: ${d.credentials.appId || '（未配置）'} | AppSecret: ${d.credentials.appSecretConfigured ? `已配置 (${d.credentials.appSecretMasked})` : '未配置'}`);
  if (d.websocket) {
    console.log(
      `  WebSocket: session=${d.websocket.sessionId ?? 'none'}, lastSeq=${d.websocket.lastSeq ?? 'none'}, latency=${d.websocket.lastHeartbeatLatencyMs ?? '-'}ms, reconnectAttempt=${d.websocket.reconnectAttempt}`,
    );
  }
  console.log(
    `  事件统计: 总计=${d.eventCounts.total}, 已回复=${d.eventCounts.replied}, 降级=${d.eventCounts.degraded}, 失败=${d.eventCounts.failed}`,
  );
  console.log(`  群聊数: ${d.groups.length} | 定时任务数: ${d.schedules.length}`);

  if (d.autoHints?.length) {
    console.log(`\n[自动诊断提示]`);
    for (const h of d.autoHints) console.log(`  - ${h}`);
  }

  if (d.recentIssues?.length) {
    console.log(`\n[最近异常/降级事件 (最多20条)]`);
    for (const e of d.recentIssues.slice(0, 10)) {
      console.log(
        `  - [${e.receivedAt}] ${e.decision.toUpperCase()} ${e.eventType} err=${e.errCode ?? '-'} trace=${e.traceId ?? '-'} | ${e.summary}` +
          (e.diagnosis ? `\n      诊断: ${e.diagnosis}` : ''),
      );
    }
  } else {
    console.log(`\n[最近异常/降级事件] 无`);
  }

  if (d.groups?.length) {
    console.log(`\n[群聊权限快照]`);
    for (const g of d.groups.slice(0, 10)) {
      console.log(
        `  - ${g.name} (${g.groupOpenid}) active=${g.active} recvScope=${g.recvScope} proactive=${g.proactiveEnabled} msgs=${g.messageCount}`,
      );
    }
  }
} else if (offline) {
  console.log(`\n[离线回退检查 — 服务未运行]`);
  console.log(`  secrets.json: ${offline.secrets.exists ? '存在' : '不存在'} (${offline.secrets.keys.map((k) => `${k.key}:${k.configured ? '已配' : '空'}`).join(', ') || '无键'})`);
  if (offline.sqlite?.error) {
    console.log(`  SQLite 读取失败: ${offline.sqlite.error}`);
  } else if (offline.sqlite) {
    const cfg = offline.sqlite.runtimeConfig;
    console.log(`  配置: mode=${cfg?.transportMode ?? 'unknown'}, appId=${cfg?.appId || '（未配置）'}`);
    console.log(`  群聊数: ${offline.sqlite.groups.length} | 异常/降级事件数: ${offline.sqlite.recentIssues.length}`);
    for (const e of offline.sqlite.recentIssues.slice(0, 10)) {
      console.log(`  - [${e.received_at}] ${String(e.decision).toUpperCase()} ${e.event_type} err=${e.err_code ?? '-'} trace=${e.trace_id ?? '-'} | ${e.summary}`);
    }
  }
  if (offline.logTail.length > 0) {
    console.log(`\n[最近 bot.log (脱敏末 ${offline.logTail.length} 行)]`);
    for (const l of offline.logTail.slice(-15)) console.log(`  ${l}`);
  }
}

const hasIssues =
  (live.reachable && (live.data?.recentIssues?.length ?? 0) > 0) ||
  (!live.reachable && (offline?.sqlite?.recentIssues?.length ?? 0) > 0);
if (hasIssues) {
  console.log(`\n[一键复制给 ${supportAssistantName} (QQ: ${supportAssistantUin})]`);
  console.log(`反馈链接: ${supportAssistantUrl}`);
  if (supportEscalation.qrAssetPath) {
    console.log(`二维码: ${supportEscalation.qrAssetPath}`);
  }
  console.log(readyToCopyText);
  console.log(`\n如果是框架 / SDK / WebUI / Skill 本身的问题，运行: npm run report:issue`);
}
