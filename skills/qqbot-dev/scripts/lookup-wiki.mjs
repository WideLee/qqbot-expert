import { USER_AGENT } from './_qqbot-mini.mjs';

const API_V2_HOME = 'https://bot.q.qq.com/wiki/develop/api-v2/';
const WIKI_ORIGIN = 'https://bot.q.qq.com';
const UA = USER_AGENT || 'QQBotExpert/0.3.1';

const args = process.argv.slice(2);
const readFirst = args.includes('--read');

function getFlagValue(flag, fallback) {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
}

const maxChars = Math.max(500, Number(getFlagValue('--max-chars', '6000')) || 6000);
const pickIndex = Math.max(0, Number(getFlagValue('--index', '0')) || 0);

const positional = [];
for (let i = 0; i < args.length; i += 1) {
  const a = args[i];
  if (a === '--read') continue;
  if (a === '--max-chars' || a === '--index') {
    i += 1;
    continue;
  }
  if (!a.startsWith('--')) positional.push(a);
}

const query = positional.join(' ').trim();

if (!query) {
  console.log(`用法（零依赖，可脱离仓库独立运行）:
  node skills/qqbot-dev/scripts/lookup-wiki.mjs <关键词> [--read] [--index N] [--max-chars 6000]
  node skills/qqbot-dev/scripts/lookup-wiki.mjs <官方URL或/wiki/...路径> [--max-chars 6000]

示例:
  npm run docs:lookup upload_prepare
  npm run docs:lookup upload_prepare -- --read
  npm run docs:lookup https://bot.q.qq.com/wiki/develop/api-v2/changelog.html

常用入口:
  - API v2 首页:   https://bot.q.qq.com/wiki/develop/api-v2/
  - 官方更新日志:  https://bot.q.qq.com/wiki/develop/api-v2/changelog.html
  - Agent 接入:    https://bot.q.qq.com/wiki/agent-qqbot/
  - WebSocket 接入: https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/event-emit/websocket.html
  - 网关错误码:    https://bot.q.qq.com/wiki/develop/api-v2/gateway/error/error.html`);
  process.exit(0);
}

function decodeHtmlEntities(input) {
  return input
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

function htmlToText(html) {
  const mainMatch = html.match(/<main[^>]*>([\s\S]*?)<\/main>/i);
  const chunk = mainMatch ? mainMatch[1] : html;
  const cleaned = chunk
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|h1|h2|h3|h4|h5|h6|li|tr|div|pre)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  return decodeHtmlEntities(cleaned)
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

async function fetchText(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': UA },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
  return res.text();
}

function normalizeUrl(target) {
  if (target.startsWith('https://') || target.startsWith('http://')) return target;
  if (target.startsWith('/wiki/')) return `${WIKI_ORIGIN}${target}`;
  if (target.startsWith('/develop/')) return `${WIKI_ORIGIN}/wiki${target}`;
  return `${WIKI_ORIGIN}/wiki/${target.replace(/^\/+/, '')}`;
}

async function printPage(url) {
  const html = await fetchText(url);
  const text = htmlToText(html);
  const isRoot = /\/wiki\/develop\/api-v2\/?$/.test(url);
  if (!isRoot && text.startsWith('# 启动接入')) {
    console.warn(`⚠️ 警告：${url} 返回了文档首页兜底内容（可能路径不存在或已变更），请先用关键词搜索确认准确路由。`);
  }
  console.log(`\n=== ${url} ===\n`);
  console.log(text.length > maxChars ? `${text.slice(0, maxChars)}\n\n... [已截断，总长 ${text.length} 字符，可加 --max-chars 增大]` : text);
}

const isDirectUrl =
  query.startsWith('https://bot.q.qq.com/') ||
  query.startsWith('http://bot.q.qq.com/') ||
  query.startsWith('/wiki/') ||
  query.startsWith('/develop/');

try {
  if (isDirectUrl) {
    await printPage(normalizeUrl(query));
    process.exit(0);
  }

  // SPA homepage contains assets/js/app.<hash>.js with all API v2 wiki routes
  const homeHtml = await fetchText(API_V2_HOME);
  const appJsMatch = homeHtml.match(/src="([^"]*\/assets\/js\/app\.[^"]+\.js)"/i);
  if (!appJsMatch) {
    throw new Error('未能从 API v2 首页提取 app.*.js 路由包地址');
  }
  const appJsUrl = appJsMatch[1].startsWith('http') ? appJsMatch[1] : `${WIKI_ORIGIN}${appJsMatch[1]}`;
  const appJs = await fetchText(appJsUrl);

  const allRoutes = Array.from(
    new Set(Array.from(appJs.matchAll(/"(\/develop\/api-v2\/[^"]+\.html)"/g), (m) => m[1])),
  ).sort();

  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const matched = allRoutes.filter((r) => {
    const lower = r.toLowerCase();
    return terms.every((t) => lower.includes(t));
  });

  if (matched.length === 0) {
    console.log(`未匹配到包含 "${query}" 的 API v2 路由（共索引 ${allRoutes.length} 页）。`);
    console.log(`提示：试试更短的英文关键词（如 media、upload、group、panel、menu、websocket、url_link）。`);
    process.exit(0);
  }

  console.log(`匹配到 ${matched.length} 页（共索引 ${allRoutes.length} 页，显示前 25 条）：`);
  for (const [idx, route] of matched.slice(0, 25).entries()) {
    console.log(`  [${idx}] ${WIKI_ORIGIN}/wiki${route}`);
  }

  if (readFirst) {
    const targetRoute = matched[Math.min(pickIndex, matched.length - 1)];
    await printPage(`${WIKI_ORIGIN}/wiki${targetRoute}`);
  } else {
    console.log(`\n加 --read 可直接抓取第 [0] 页正文（或 --read --index <N>）。`);
  }
} catch (err) {
  console.error(`查询失败：${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
