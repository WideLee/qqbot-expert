# QQBotExpert

面向 QQ 机器人的 AI 全栈开发工具包：装上 Skill，用自然语言即可从零做出带管理后台、经过本地仿真验证的 QQ 机器人。

> **环境要求**：`Node.js >= 22.5.0`（使用内置 `node:sqlite`，零 C++ 原生编译依赖）+ `npm`。

## 仓库结构

```text
qqbot-expert/
├── packages/
│   ├── sdk/                 # @qqbot/sdk：QQ 机器人全量客户端、QR 扫码授权、分片上传、WS Heartbeat/Resume、三态 Transport、无头仿真器
│   └── starter/             # @qqbot/starter：Node.js + React/Vite + node:sqlite 全栈底座、4 个内置系统插件（packages/starter/plugins/）与 CloudBase 部署模板
├── plugins/                 # 用户自有/已 Eject 插件目录（最高优先级，进 Git 与 Docker 镜像；旧版 modules/ 仍静默兼容）
├── skills/
│   └── qqbot-dev/           # agentskills.io 标准 Skill（含独立扫码、体验码、拉取/升级底座、诊断与提 Issue/分享脚本）
├── distributions/
│   └── workbuddy/           # WorkBuddy 专家包配置、头像与同步脚本
├── .github/                 # Issue / Discussion / PR 模板及 CI / Release 自动工作流
└── docs/                    # 架构设计与 WebUI 设计规范
```

## 快速开始

### 方式一：安装 Skill，直接对话使用（推荐）

```bash
npx skills add WideLee/qqbot-expert
```

这条命令会把跨 Agent 标准 Skill 和内置的干净底座离线模板（约 166 KB）一起装到本机技能目录，**一次安装、全局复用**。

接下来只需在任意空文件夹打开支持 Skill 的 AI Agent，用大白话告诉它你想做什么机器人（例如“帮我做一个每天汇总群聊重点并生成海报的机器人”）。Agent 会自动完成：
- 初始化干净的 Starter 项目底座（优先从 GitHub 拉取最新版，8s 超时连不上则无缝回退内置离线模板）；
- 安装公共三方依赖；
- 在对话里引导手机 QQ 扫码绑定，并完成本地仿真验证与交付。

> **手动初始化 / 升级底座（开发者可选）**：
> ```bash
> node <skill-dir>/scripts/init-project.mjs --dir ./my-qqbot   # 加 --offline 直接用内置模板
> cd ./my-qqbot && npm run upgrade:base                         # 后续升级自动备份，严格保留 plugins/（及旧版 modules/）与 local/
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
npm run admin:link           # 生成一次性免密直达后台链接（10 分钟有效，点开自动建立 7 天登录态）
npm run admin:reset          # 重置控制台管理员密码（支持 --username / --password，并附直达链接）
npm run login:chat           # 对话内扫码一键绑定 QQ 机器人
npm run login                # 终端 ASCII 二维码扫码绑定
npm run share:qr             # 获取机器人分享链接并生成体验二维码 PNG
npm run sdk:smoke            # 真实 QQBot OpenAPI 联调脚本（默认只读，可选 --test-ws / --write --test-formats）
npm run plugin:search        # 搜索官方仓（WideLee/qqbot-expert-plugins）与社区插件（topic:qqbot-expert-plugin / topic:qqbot-expert-registry）
npm run plugin:audit <来源>  # 对插件执行安全扫描与权限体检
npm run plugin:add <来源>    # 安装官方/社区/本地插件（如 group-summary；新增后需重启服务生效，开关实时生效）
npm run plugin:list          # 查看已安装插件与内置系统插件状态
npm run plugin:enable <id>   # 启用插件（实时生效，无需重启服务）
npm run plugin:disable <id>  # 停用插件（实时生效，无需重启服务）
npm run plugin:update [id]   # 更新托管 GitHub 插件（失败自动回滚；需重启生效）
npm run plugin:remove -- <id> [--purge-data] # 卸载托管插件或恢复已 Eject 的内置系统插件（需重启生效）
npm run plugin:eject <id>    # 将托管插件或内置系统插件迁入 plugins/<id>/ 二次改造或准备上云
npm run plugin:scaffold -- <id> [--kind feature|middleware|provider|system] # 在 plugins/<id>/ 生成插件骨架
npm run docs:lookup <关键词> # 零依赖检索/直读 QQBot 官网文档（加 -- --read 读正文）
npm run doctor               # Agent 一键在线/离线诊断（--json / --ticket 平台小助手反馈单）
npm run report:issue         # 生成脱敏 GitHub Issue 报告（支持超长自动复制剪贴板 / .md 附件 / gh CLI）
npm run share:community      # 一键生成脱敏 GitHub Discussions（Show & Tell）分享帖
npm run init:project         # 从 GitHub 或内置离线模板初始化干净 Starter 底座（--dir / --offline）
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
- **官方插件仓库** → [WideLee/qqbot-expert-plugins](https://github.com/WideLee/qqbot-expert-plugins)（根目录 `registry.json` 索引 + `plugins/<id>/qqbot-plugin.json` 清单；社区单插件仓打 Topic `qqbot-expert-plugin`，社区合集仓打 Topic `qqbot-expert-registry`）
- **晒机器人 & 分享可复用插件** → 前往 [GitHub Discussions · Show & Tell](https://github.com/WideLee/qqbot-expert/discussions)
- **参与贡献** → 见 [CONTRIBUTING.md](CONTRIBUTING.md)
- **安全漏洞私下报告** → 见 [SECURITY.md](SECURITY.md)

## License

[MIT](LICENSE) © 2026 WideLee and QQBotExpert Contributors
