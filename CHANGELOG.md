# Changelog

本项目变更记录遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 规范，版本号遵循语义化版本（SemVer）。

## [0.1.2] - 2026-12-27

### Changed
- **非阻塞对话扫码登录**：重写 `skills/qqbot-dev/scripts/chat-login.mjs`，默认创建任务后 1 秒内立即返回 `QR_READY` 并拉起独立后台静默轮询（`--bg-poll`），新增 `--check` 按需核验/实时补查，解决同步执行宿主（如 WorkBuddy）等待扫码时卡死对话框的问题（保留 `--wait` 供终端交互使用）。
- **用户视角交付原则**：润色 `SKILL.md`、`beginner-onboarding.md` 与 WorkBuddy 专家规范，明确“以让用户在手机 QQ 用起来为交付终点”（顺手替用户铺平过期码/体验码，同时尊重暂不绑定意愿）及“工程信息轻量透明、不喧宾夺主”。

### Removed
- **管理端假数据注入**：移除 `POST /api/demo/seed` 与仪表盘「演练数据」按钮，控制台空态统一引导绑定真实 QQ 机器人（后端无头仿真测试 `npm run test:e2e` 仍独立运行在临时目录，不影响用户数据）。

## [0.1.1] - 2026-12-27

### Changed
- **依赖升级**：`@qqbot/starter` 升级 `vite` 至 `^7.1.11`（实装 `7.3.8`）及 `@vitejs/plugin-react` 至 `^5.1.4`（`npm audit` 0 vulnerabilities）。
- **Skill 沟通体验优化**：`skills/qqbot-dev/SKILL.md` 与 WorkBuddy 专家规范强化“全过程零黑话、静默干活、里程碑大白话报进度”（覆盖工具调用间的过渡旁白），附 ❌/✅ 正反示例；`packages/starter/AGENTS.md` 新增 `BotModule` / `ModuleContext` / `KeyboardButton` 内部速查表。

### Fixed
- **Windows E2E Keep-Alive 竞态**：`packages/starter/server/index.ts` 将 `keepAliveTimeout` / `headersTimeout` 提升至 `65s` / `66s`，`modules/group-summary/src/e2e.ts` 海报请求显式 `Connection: close`，`cli-e2e.ts` 失败日志补充输出 `err.cause`。

## [0.1.0] - 2026-12-27

### Added
- **通用 SDK (`@qqbot/sdk`)**：覆盖 QQ 机器人官方常用接口、QR 扫码授权（AES-256-GCM）、分片上传（`uploadPrepare` → 并发 `PUT` → `uploadPartFinish`）、WebSocket 心跳 / Resume 重连、流式回复控制器、事件去重与无头协议仿真器。
- **全栈底座 (`@qqbot/starter`)**：Node.js（内置 `node:sqlite`）+ React/Vite 浅暗双主题管理端控制台、会话与事件追踪、AstrBot 同款管理员登录体系（首启随机密码、`scrypt` 加盐、`HttpOnly` HS256 会话 Cookie、限流防爆破、`npm run admin:reset`）、`PUBLIC_ADMIN_UI` / `ADMIN_ACCESS_TOKEN` 访问控制、社区与反馈抽屉、以及 CloudBase CloudRun 容器模板。
- **参考示例模块 (`modules/group-summary`)**：群聊总结与 PNG 海报生成、定时任务与专属管理页。
- **跨 Agent 标准 Skill (`skills/qqbot-dev`)**：面向零基础用户与开发者的全流程指引、官网 Wiki 零依赖检索（`lookup-wiki.mjs`）、独立可运行的扫码绑定（`chat-login.mjs`）与体验二维码（`share-qr.mjs`）、在线/离线自检与小助手反馈单（`diagnose.mjs`）。
- **纯 GitHub 零 npm 分发与社区共建闭环**：
  - `init-project.mjs` / `upgrade-base.mjs` 从 GitHub 拉取干净 Starter 底座并支持安全升级（保留 `modules/` 与 `local/`）。
  - `diagnose.mjs --github-issue` 与 `share-community.mjs` 支持超长 URL 自动降级（`gh` CLI / 剪贴板 / `.md` 附件）。
  - GitHub Issue / Discussion / PR 模板、CI 与 Release 工作流及开源治理文档（`LICENSE`、`CONTRIBUTING.md`、`CODE_OF_CONDUCT.md`、`SECURITY.md`）。
