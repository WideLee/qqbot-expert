# 参与共建（Contributing Guide）

欢迎一起完善 **QQBotExpert**（`WideLee/qqbot-expert`）！无论是反馈一个文档遗漏、报告框架 Bug、晒出你做的机器人，还是贡献一个可复用的业务模块或改进 `skills/qqbot-dev`，都非常有价值。

## 一、先分流：问题该发到哪里？

| 问题类型 | 推荐入口 |
| --- | --- |
| **QQ 平台接口异常**（持续 `5xx`、机器人状态封禁 `4914`/`4915`、白名单或权限同步异常） | 运行 `npm run doctor -- --ticket`，联系 **QQ机器人开放平台小助手**（QQ：`3889000008`，<https://bot.q.qq.com/s/uckE84ipNe>） |
| **工具 / SDK / Starter / WebUI / Skill 文档 Bug 或改进建议** | 提交 [GitHub Issue](https://github.com/WideLee/qqbot-expert/issues/new/choose)（或运行 `npm run report:issue` 一键生成脱敏报告） |
| **晒机器人作品、分享可复用业务模块、玩法交流** | 前往 [GitHub Discussions · Show & Tell](https://github.com/WideLee/qqbot-expert/discussions)（或运行 `npm run share:community`） |

> **安全红线**：提交 Issue、Discussion 或 PR 前，请务必确认内容中**不包含** `AppSecret`、LLM API Key、`local/secrets.json`、真实群成员隐私或原始聊天正文。

## 二、快速提交脱敏 Issue（支持超长自动降级）

```bash
npm run report:issue
```

脚本会自动收集环境信息与脱敏后的异常摘要，保存到 `github-issue-report.md`：
- 报告较短时，直接生成可点击的 GitHub 预填 URL；
- 报告超过 URL 安全长度（默认 4000 字符）时，自动复制完整报告到剪贴板并给出 `.md` 附件路径，打开页面粘贴或拖入即可；
- 如果本机已安装并登录 GitHub CLI（`gh`），可直接走 `gh issue create --repo WideLee/qqbot-expert --title "<标题>" --body-file <报告路径>`（无长度限制）。

## 三、开发与贡献方式

### 1. 改进 `skills/qqbot-dev/`（跨 Agent 标准 Skill）
- 请直接修改 `skills/qqbot-dev/`，不要手动编辑 `distributions/workbuddy/dist/`（由同步脚本自动生成）。
- 修改文档或脚本后运行：
  ```bash
  npm run experts:sync
  ```
- 文档规范：YAML frontmatter 字符串使用双引号；不要引入与平台无关的私有路径或硬编码密钥。

### 2. 贡献可复用业务插件（`plugins/<id>/`）
- 插件保持独立目录、独立命名空间（使用 `ctx.storage.getModuleKv/setModuleKv` 与 `insertModuleRecord/listModuleRecords`），不要污染 `packages/starter` 内核；官方精选插件统一在独立仓库 [`WideLee/qqbot-expert-plugins`](https://github.com/WideLee/qqbot-expert-plugins) 迭代。
- 若涉及 UI，请复用 `App*` 组件、`--ds-*` 语义色令牌与 `lucide-react` 图标，不手绘 SVG、不写硬编码 hex 色值、不使用 `transition: all`。
- 完成后可为自己的 GitHub 单插件仓打上 Topic `qqbot-expert-plugin`（或多插件合集仓维护根目录 `registry.json` 并打上 Topic `qqbot-expert-registry`），也可到 GitHub Discussions 的 **Show & Tell** 分类发帖分享。

### 3. 让你的 AI Agent 帮你提 PR（推荐）
你可以直接把下面这段话发给正在使用本仓库的 Agent：

> 请帮我把刚才修复的问题 / 新增的模块整理成符合 `CONTRIBUTING.md` 规范的改动：先运行 `node skills/qqbot-dev/scripts/verify-project.mjs` 和 `npm run experts:sync` 确认全部通过，检查 `git diff` 不含任何密钥或 `local/` 文件，然后起草 PR 标题与说明给我确认。

## 四、提 PR 前必跑检查

```bash
node skills/qqbot-dev/scripts/verify-project.mjs
npm run experts:sync
npm exec -w @qqbot/starter -- tsc -p tsconfig.web.json --noEmit
```

所有检查通过且 `git status` 未包含 `local/`、`secrets.json`、`*.db` 等敏感文件后，即可提交 Pull Request。
