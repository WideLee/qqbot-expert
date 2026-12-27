import fs from 'node:fs';
import path from 'node:path';
import { copyToClipboard, loadRepoConfig, redactSecrets, resolveLocalDirs } from './_qqbot-mini.mjs';

const args = process.argv.slice(2);
function getFlagValue(flag, fallback = '') {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
}

const repoConfig = loadRepoConfig();
const kind = getFlagValue('--kind', 'bot') === 'module' ? 'module' : 'bot';
const name = redactSecrets(getFlagValue('--name', kind === 'module' ? '我的业务模块' : '我的 QQ 机器人'));
const summary = redactSecrets(getFlagValue('--summary', '请在这里补充它解决了什么场景、有哪些亮点功能。'));
const shareUrl = redactSecrets(getFlagValue('--share-url', ''));
const repoUrl = redactSecrets(getFlagValue('--repo-url', ''));
const toggles = redactSecrets(getFlagValue('--toggles', '仅需 @ 触发 / 如需全量群消息或主动发言请补充说明'));
const maxUrlLen = Math.max(400, Number(getFlagValue('--max-url-len', '4000')) || 4000);
const asJson = args.includes('--json');

const title = kind === 'module' ? `[模块] ${name}` : `[展示] ${name}`;

const bodyLines =
  kind === 'module'
    ? [
        '> 🔒 发布前提醒：确认模块代码与文档中不含任何硬编码密钥、`local/secrets.json` 或真实群聊数据。',
        '',
        '### 模块名称与 ID',
        name,
        '',
        '### 核心功能与适用场景',
        summary,
        '',
        '### 模块仓库 / PR 链接',
        repoUrl || '（请补充链接）',
        '',
        '### 需要群主打开的手机 QQ 权限开关',
        toggles,
        '',
        '### 一句话让 AI 帮你装进项目',
        `请参考 ${repoUrl || '本帖链接'}，按照 modules/<id> 规范将这个模块接入我的 QQBot Starter 项目，并跑通 verify-project.mjs。`,
      ]
    : [
        '> 🔒 发布前提醒：发截图或链接前，确认不含 `AppSecret`、LLM API Key、或未经脱敏的群成员隐私 / 聊天正文。',
        '',
        '### 这个机器人解决什么场景？',
        summary,
        '',
        '### 截图或演示',
        '（可以直接把 QQ 聊天截图或管理端截图拖到这里）',
        '',
        '### 机器人体验链接（可选）',
        shareUrl || '（如愿意公开体验，可填 npm run share:qr 获取的链接）',
        '',
        '### 需要打开的手机 QQ 开关 / 使用小贴士',
        toggles,
      ];

const fullBody = bodyLines.join('\n');
const dirs = resolveLocalDirs(process.cwd());
fs.mkdirSync(dirs.localDir, { recursive: true });
const draftPath = path.join(dirs.localDir, 'github-discussion-share.md');
fs.writeFileSync(draftPath, `# ${title}\n\n${fullBody}\n`, 'utf8');

function buildDiscussionUrl(bodyText) {
  const params = new URLSearchParams({
    category: 'show-and-tell',
    title,
    body: bodyText,
  });
  return `${repoConfig.newDiscussionUrl}?${params.toString()}`;
}

let discussionUrl = buildDiscussionUrl(fullBody);
let truncated = false;
let copiedToClipboard = false;

if (discussionUrl.length > maxUrlLen) {
  truncated = true;
  copiedToClipboard = copyToClipboard(fullBody);
  const shortBody = [
    '> 完整脱敏分享稿已保存至本地文件，并尝试自动复制到剪贴板。',
    '> 请在下方直接按 `Cmd+V` / `Ctrl+V` 粘贴，或将 `github-discussion-share.md` 拖入编辑框。',
    '',
    `摘要：${summary.slice(0, 120)}`,
  ].join('\n');
  discussionUrl = buildDiscussionUrl(shortBody);
}

const payload = {
  repo: repoConfig.fullName,
  category: 'show-and-tell',
  kind,
  title,
  discussionUrl,
  draftPath,
  truncated,
  copiedToClipboard,
  urlLength: discussionUrl.length,
};

if (asJson) {
  console.log(JSON.stringify(payload, null, 2));
} else {
  console.log(`=== 生成 GitHub Discussions 分享帖 (${repoConfig.fullName}) ===`);
  console.log(`标题: ${title}`);
  console.log(`分类: Show & Tell (show-and-tell)`);
  console.log(`草稿文件: ${draftPath}`);
  if (truncated) {
    console.log(
      copiedToClipboard
        ? '提示: 内容超过 URL 安全长度，已自动复制完整草稿到剪贴板，打开链接后粘贴即可。'
        : '提示: 内容超过 URL 安全长度，请打开链接后手动粘贴草稿文件内容。',
    );
  }
  console.log(`打开链接发帖: ${discussionUrl}`);
}
