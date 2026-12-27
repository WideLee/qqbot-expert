# QQBotExpert

面向 QQ 机器人的 AI 全栈开发工具包：装上 Skill，用自然语言即可从零做出带管理后台、经过本地仿真验证的 QQ 机器人。

> **环境要求**：`Node.js >= 22.5.0`（使用内置 `node:sqlite`，零 C++ 原生编译依赖）+ `npm`。

## 仓库结构

```text
qqbot-expert/
├── packages/
│   ├── sdk/                 # @qqbot/sdk：QQ 机器人全量客户端、QR 扫码授权、分片上传、WS Heartbeat/Resume、三态 Transport、无头仿真器
│   └── starter/             # @qqbot/starter：Node.js + React/Vite + node:sqlite 全栈底座、浅/暗双主题 WebUI 与 CloudBase 部署模板
├── modules/
│   └── group-summary/       # @qqbot/module-group-summary：参考示例模块（群聊总结 + 海报 PNG 生成 + 专属管理页）
├── skills/
│   └── qqbot-dev/           # agentskills.io 标准 Skill（含独立扫码、体验码、拉取/升级底座、诊断与提 Issue/分享脚本）
├── distributions/
│   └── workbuddy/           # WorkBuddy 专家包配置与同步脚本
├── .github/                 # Issue / Discussion / PR 模板及 CI / Release 自动工作流
└── docs/                    # 架构设计与 WebUI 设计规范
```

## 快速开始

### 方式一：安装 Skill，直接对话使用（推荐）

```bash
npx skills add WideLee/qqbot-expert
```

这条命令会把跨 Agent 标准 Skill 和内置的干净底座离线模板（约 117 KB）一起装到本机技能目录，**一次安装、全局复用**。

接下来只需在任意空文件夹打开支持 Skill 的 AI Agent，用大白话告诉它你想做什么机器人（例如“帮我做一个每天汇总群聊重点并生成海报的机器人”）。Agent 会自动完成：
- 初始化干净的 Starter 项目底座（优先从 GitHub 拉取最新版，8s 超时连不上则无缝回退内置离线模板）；
- 安装公共三方依赖；
- 在对话里引导手机 QQ 扫码绑定，并完成本地仿真验证与交付。

> **手动初始化 / 升级底座（开发者可选）**：
> ```bash
> node <skill-dir>/scripts/init-project.mjs --dir ./my-qqbot   # 加 --offline 直接用内置模板
> cd ./my-qqbot && npm run upgrade:base                         # 后续升级自动备份，严格保留 modules/ 与 local/
> ```

### 方式二：克隆本仓库开发与共建

```bash
git clone https://github.com/WideLee/qqbot-expert.git
cd qqbot-expert
npm install
node skills/qqbot-dev/scripts/verify-project.mjs
npm run experts:sync
```

常用运维与社区辅助命令：

```bash
npm run start:starter        # 启动本地控制台（默认监听 127.0.0.1:3210；首次启动自动生成随机初始管理员密码）
npm run admin:reset          # 重置控制台管理员密码（支持 --username / --password）
npm run login:chat           # 对话内扫码一键绑定 QQ 机器人
npm run login                # 终端 ASCII 二维码扫码绑定
npm run share:qr             # 获取机器人分享链接并生成体验二维码 PNG
npm run docs:lookup <关键词> # 零依赖检索/直读 QQBot 官网文档（加 --read 读正文）
npm run doctor               # Agent 一键在线/离线诊断（--json / --ticket 平台小助手反馈单）
npm run report:issue         # 生成脱敏 GitHub Issue 报告（支持超长自动复制剪贴板 / .md 附件 / gh CLI）
npm run share:community      # 一键生成脱敏 GitHub Discussions（Show & Tell）分享帖
npm run init:project         # 从 GitHub 或内置离线模板初始化干净 Starter 底座（--dir / --offline / --with-example）
npm run upgrade:base         # 安全升级已有项目的 SDK 与 Starter 底座
npm run template:pack        # 重新打包 Skill 内置的离线干净底座模板（assets/starter-template.tar.gz）
```

## 多 Agent 分发

- **通用 CLI（Codex / DeepSeek Harness / Antigravity / Claude Code / Cursor）**：`npx skills add WideLee/qqbot-expert`（后续 `npx skills update`），或将 `skills/qqbot-dev` 复制到 `.agents/skills/qqbot-dev/` 或 `~/.agents/skills/qqbot-dev/`。
- **WorkBuddy 专家包**：运行 `npm run experts:sync` 生成 `distributions/workbuddy/dist/qqbot-dev-expert/`，也可从 [GitHub Releases](https://github.com/WideLee/qqbot-expert/releases) 下载打包好的 `qqbot-dev-expert-workbuddy.zip`。
- **项目内协作**：`packages/starter/AGENTS.md` 随用户项目一起交付，换任何 Agent 打开都能按同一套约定迭代。

## 反馈、晒作品与参与共建

- **QQ 平台接口异常** → `npm run doctor -- --ticket`，联系 **QQ机器人开放平台小助手（QQ：`3889000008`）**
- **工具 / SDK / Starter / WebUI / Skill Bug 或建议** → `npm run report:issue` 或提交 [GitHub Issue](https://github.com/WideLee/qqbot-expert/issues/new/choose)
- **晒机器人 & 分享可复用业务模块** → 前往 [GitHub Discussions · Show & Tell](https://github.com/WideLee/qqbot-expert/discussions)
- **参与贡献** → 见 [CONTRIBUTING.md](CONTRIBUTING.md)
- **安全漏洞私下报告** → 见 [SECURITY.md](SECURITY.md)

## License

[MIT](LICENSE) © 2026 WideLee and QQBotExpert Contributors
