# 社区共建、反馈与持续迭代（Contribute）

本项目开源在 **<https://github.com/WideLee/qqbot-expert>**，支持 **“边用边共建”**。使用过程中遇到 Bug、文档缺漏、更好用的工作流想法，或想分享做出来的机器人与模块，都可以直接从对话里低门槛反馈。

---

## 1. 反馈分流表（别跑错地方）

| 场景 | 引导去处 | 命令 / 入口 |
| --- | --- | --- |
| **QQ 平台侧问题**（持续 `5xx`、`4914`/`4915` 封禁、白名单或权限同步异常） | **QQ机器人开放平台小助手**（QQ：`3889000008`） | `npm run doctor -- --ticket` · <https://bot.q.qq.com/s/uckE84ipNe> |
| **框架 / SDK / Starter / WebUI / Skill Bug 或改进建议** | **GitHub Issues** | `npm run report:issue` · <https://github.com/WideLee/qqbot-expert/issues/new/choose> |
| **晒机器人作品、分享可复用插件（单插件仓打 Topic `qqbot-expert-plugin`，多插件合集仓维护 `registry.json` 并打 Topic `qqbot-expert-registry`）、交流玩法** | **GitHub Discussions（Show & Tell）** | `npm run share:community` · <https://github.com/WideLee/qqbot-expert/discussions> |

> **安全红线**：所有上报内容必须经过脱敏，**绝不包含** `AppSecret`、LLM API Key、`ADMIN_ACCESS_TOKEN`、`local/secrets.json` 或真实群聊正文。

---

## 2. 提交 GitHub Issue：3 档自适应防超长流程

由于 GitHub `/issues/new?body=...` 走 GET URL（中文编码后 1 个汉字占 9 字节，容易触发 `414 URI Too Long`），统一优先调用 `scripts/diagnose.mjs --github-issue`（仓内 `npm run report:issue`），再按本机 `gh` 状态自适应走 3 档：

```bash
# Bug 报告（支持 --type bug|feature|doc 和 --title "<标题>"）
npm run report:issue -- --type bug --title "[Bug] 简要现象"
# 结构化输出给 Agent 自动决策
node skills/qqbot-dev/scripts/diagnose.mjs --github-issue --json
```

### 第 1 档：本机已装 `gh` 且已登录（最爽，无 URL 长度限制）
- `gh issue create --body-file` 走 POST 请求，支持 GitHub 原生最大 65,536 字符。
- **Agent 必须先在对话里把脱敏后的标题与正文草稿给用户看一眼确认**，用户说“帮我提吧”后，再执行：
  ```bash
  gh issue create --repo WideLee/qqbot-expert --label bug --title "<标题>" --body-file "<reportPath>"
  ```
  提交完成后把新生成的 Issue 链接回贴给用户。

### 第 2 档：本机已装 `gh` 但未登录（轻量二选一）
不要强迫用户登录，给二选一：
- “我可以直接带你跑一次 `gh auth login --web`（浏览器填 8 位验证码点授权，以后就能在对话里一键代提 Issue / 分享帖）；”
- “或者我现在直接给你零安装网页预填链接 / 剪贴板报告，点开提交就行。你想用哪种？”

### 第 3 档：本机没装 `gh`（零安装优先，常用再引导装）
- **默认零安装通道**：
  - 短报告（编码后 `<= 4000` 字符）：直接把预填好内容的可点击 GitHub URL 贴给用户；
  - 超长报告（`> 4000` 字符）：脚本会自动把完整脱敏 Markdown 写入 `<localDir>/github-issue-report.md` 并尝试复制到系统剪贴板，打开预填链接后直接按 `Cmd+V` / `Ctrl+V` 粘贴，或把 `.md` 文件拖进 GitHub 编辑框作为附件上传。
- **若用户明确表示想经常反馈或参与 PR 共建**，再引导安装与网页登录：
  - macOS：`brew install gh`
  - Windows：`winget install --id GitHub.cli`
  - 登录：`gh auth login --web`（无需手动生成 Token）

---

## 3. 在真实使用中持续迭代 Skill（主动提建议规则）

当你在协助用户开发、调试或部署的过程中，如果发现了**确实影响体验的本 Skill 问题**（例如：某个官网新接口还没收录、文档描述与实际行为不一致、某个引导步骤让用户卡住、或 Starter 底座存在真实 Bug）：
1. **先帮用户把眼前的事解决完**，不要打断主流程；
2. 结束后**礼貌地问一次**：
   > *“对了，刚才发现本 Skill 的 `<某文档/某脚本>` 有个可以改进的地方（`<一句话说明>`），要不要我帮你生成一份脱敏的建议 Issue 发到 `WideLee/qqbot-expert`，让后续大家少踩坑？”*
3. 用户同意 → 按第 2 节流程草拟并确认提交；用户不需要 → 不再追问。

---

## 4. 晒机器人与分享插件（GitHub Discussions）

用户做完好玩的机器人或可复用插件，想分享到社区时，运行：

```bash
# 晒机器人作品
npm run share:community -- --kind bot --name "我的机器人" --summary "能做什么" --share-url "https://..."
# 分享可复用插件（兼容旧参数 --kind module）
npm run share:community -- --kind plugin --name "群投票管家 (group-poll)" --summary "按钮投票+统计" --repo-url "https://github.com/..." --toggles "仅需 @ 触发"
```

脚本会自动脱敏、落盘 `github-discussion-share.md`、控制 URL 长度（超长自动复制剪贴板），并生成预填好 `show-and-tell` 分类的 Discussion 链接。

---

## 5. Skill 安装与底座初始化 / 升级

- **安装 / 更新本 Skill**：
  ```bash
  npx skills add WideLee/qqbot-expert
  npx skills update
  ```
- **空目录初始化干净 Starter 底座（在线优先 + 内置离线模板兜底）**：
  ```bash
  node <skill>/scripts/init-project.mjs --dir ./my-qqbot
  # 无网络或代理受限时可直接用内置模板：
  node <skill>/scripts/init-project.mjs --offline --dir ./my-qqbot
  ```
  先尝试从 GitHub 最新 Release（或 `main`）拉取干净的 `packages/sdk` + `packages/starter`（8s 超时），失败则自动回退到 Skill 内置的 `assets/starter-template.tar.gz`；同时自动把 `login:chat`、`doctor`、`report:issue`、`share:qr`、`share:community`、`docs:lookup`、`verify`、`upgrade:base` 与全部 `plugin:*` 命令注入新项目的 `scripts/qqbot/` 与 `package.json`，执行 `npm install`（仅拉取公共三方包），并写入 `.qqbot-base.json`。
- **老项目安全升级底座（严格保留 `plugins/`、旧版 `modules/` 与 `local/`，旧版手动接线文件仅在检测到自定义导入时保留）**：
  ```bash
  npm run upgrade:base
  # 或从 Skill 目录调用：
  node <skill>/scripts/upgrade-base.mjs --dir ./my-qqbot
  ```
  升级前自动备份到 `.qqbot-backup-<timestamp>/`，同样支持 GitHub 在线优先与内置模板离线兜底，升级后提醒运行 `npm run verify`（包含 `build`、`ui:check-colors`、`ui:check-buttons`、`test`、`test:e2e`）。

---

## 6. 参与 PR 共建自检清单

提 PR 前务必确认：
1. `node skills/qqbot-dev/scripts/verify-project.mjs` 全通过（build / ui:check-colors / ui:check-buttons / test / test:e2e）；
2. 如改动前端代码：`npm exec -w @qqbot/starter -- tsc -p tsconfig.web.json --noEmit` 0 错误；
3. 如改动 `skills/qqbot-dev/`：`npm run experts:sync` 保持 WorkBuddy 打包产物同步；
4. `git status` / `git diff` 未包含 `local/`、`secrets.json`、`*.db` 或任何密钥明文。
