# QQBotExpert 架构设计

## 设计目标
打造一套 **面向 QQBot 的 Vibe Coding 完整闭环**：
- **对话为主控台**：提需求、扫码绑定、改逻辑、查问题、上云全在聊天里自然完成；
- **WebUI 零教学可视化**：打开即看对话记录、海报、统计趋势与轻配置，不是低代码表单，也不是提需求入口；
- **脱离 QQ 平台无头验收**：构建、色板/按钮门禁、SDK 单测与无头 E2E 回归全自动化；
- **本地优先（WebSocket + SQLite）**：需要 7×24 小时在线时迁移至 CloudBase CloudRun（Webhook + 默认关闭未鉴权公网管理端，需接入真实 PG/COS 持久化适配器）。

## 核心分层

1. **`packages/sdk`（`@qqbot/sdk`）**：
   - API v2（2026-12-25）全量客户端，统一域名 `https://api.bot.qq.com`，提供 `client.group` / `c2c` / `media` / `menu` / `guild` 领域命名空间（同时保留顶层方法兼容）；
   - AccessToken 7200s / 60s 重叠自动刷新，`Authorization: QQBot <token>`，`trace_id` 采集；
   - 严格错误码重试白名单（通用 HTTP 仅 `50000000..59999999` 与 `40011027`）+ `callGracefully()` 柔性降级 + 中文诊断（含 `3889000008` 平台小助手提示）；
   - 完整富媒体与大文件分片上传（`uploadPrepare` → 并发 `PUT` → `uploadPartFinish` → `files { upload_id }`、`uploadMediaAuto`、`sendFile/Image/Video/Voice`）及官方 Markdown 素材管理（`qqbot-media://` 三步流程）；
   - 官方扫码授权（`createQrBindTask` / `pollQrBindResult` / AES-256-GCM `decryptQrBindSecret` / `startQrConnect`）；
   - 三态 Transport：`MockTransport` / 生产级 `WebSocketTransport`（`Op10 HELLO`、首拍抖动、`Op1`/`Op11` 心跳 ACK 延迟与僵尸 `4009` 主动断连、`Op6 RESUME` + `sessionPersistence`、关闭码分级 `4914`/`4915`/`4004`/`4006`/`4007`/`4008`/`4009`）/ `WebhookTransport`（Ed25519 原始 body 验签 + Op13/Op12）；
   - 通用 DX 原语：`ReplySession`、`StreamReplyController`（节流 + `50002`/`429` 退避 + `suggest_prompt`）、`EventDeduplicator`、`SlidingWindowRateLimiter`、`downloadAttachment`（HTTPS + SSRF 防护）、`InboundMessageType.NUDGE` / `isNudgeMessage` / `parseNudgeEvent`（单聊与群聊戳一戳事件解析，统一 `isTargetingBot` 判定）；
   - `HeadlessSimulator` + `ContractValidator`（虚拟时钟、字段互斥、60 分钟被动窗口、`msg_seq` 去重、5×5 按钮上限、`suggest_prompt` 状态校验、分片与素材仿真、戳一戳注入 `injectC2CNudge` / `injectGroupNudge`、故障注入）。
2. **`packages/starter`（`@qqbot/starter`）**：
   - 运行时内核：事件分发（含 `IncomingBotEvent.nudge` 戳一戳预解析、`msgType=104` 归档与未命中时跳过内核兜底帮助）、异步用户/群资料同步、可观测事件流、定时任务调度、WebSocket 会话持久化、一键诊断快照（`GET /api/diagnostics` + `supportEscalation`）；
   - 扫码授权与体验分享接口：`/api/auth/qr/{start,poll,cancel}`、`GET /api/bot/share-qr`；
   - 访问控制与登录体系：本地默认绑定 `127.0.0.1:3210`（Docker `HOST=0.0.0.0`）并启用 AstrBot 同款登录（`server/admin-auth.ts`、`server/cli-admin.ts`、`npm run admin:reset`：首启随机密码、`scrypt` 哈希、`HttpOnly` HS256 会话 Cookie、限流防爆破）；云端默认 `PUBLIC_ADMIN_UI=false`，支持 `PUBLIC_ADMIN_UI=true` 登录页或 `ADMIN_ACCESS_TOKEN`（`Authorization: Bearer` / `X-Admin-Token`）；
   - 存储与媒体抽象：`StorageAdapter`（`node:sqlite` 默认可用）与 `MediaStore`（本地磁盘默认可用）；**注：`cloudbase-pg.ts` 与 `createCloudBaseCosMediaStore` 当前为扩展 Hook 占位 Stub，尚未接入 `BotRuntime`，生产上云持久化前需补全真实驱动并接线**；
   - 安全密钥管理：`local/secrets.json`（`0600`，永不回显明文）；
   - 浅/暗双主题 React/Vite 管理端（`Overview` / `ModulesPage` 插件中心 / `SettingsPage` + 4 个内置系统插件页面）；
   - 无头 E2E CLI（`npm run test:e2e`）+ 单进程 PID 控制（`bot-ctl.mjs`）+ `AGENTS.md` + CloudBase `Dockerfile`/`cloudbaserc.json`。
3. **`plugins/*` + 插件微内核（详见 [PLUGIN_ARCHITECTURE_RFC.md](PLUGIN_ARCHITECTURE_RFC.md)）**：
   - 基于 `qqbot-plugin.json`（兼容 `module.json`）实现前后端零改动自动发现加载（后端 `plugin-loader.ts` + 前端 Vite `virtual:qqbot-plugins` + UI 槽位 + `PluginErrorBoundary`）；
   - `ScopedSecretStore` 强制密钥白名单隔离（阻断 `qqbot_app_secret` 与管理员凭据），支持 `beforeEvent` / `afterSend` 中间件钩子与 `services` 共享服务总线；
   - 去中心化两源插件生态与双 Topic 规范（官方仓 `WideLee/qqbot-expert-plugins` 读 `registry.json`，社区单插件仓 `topic:qqbot-expert-plugin`，社区合集仓 `topic:qqbot-expert-registry`），通过 `plugin-cli.mjs` 支持 `search / audit / add / list / enable / disable / update / remove / eject / scaffold`；正式上云前须 `plugin:eject` 至 `plugins/`，`local/` 永不进镜像（老项目 `modules/` 仍静默兼容）；
   - 4 个内置系统插件（数据统计 / 会话管理 / 事件与追踪 / 定时任务）均可在插件中心按需停用，必备连接/鉴权/诊断/插件中心保留在内核。
4. **`skills/qqbot-dev` + `distributions/workbuddy`**：
   - 标准 `agentskills.io` Skill（含 `chat-login.mjs` / `share-qr.mjs` / `diagnose.mjs` / `verify-project.mjs` 与纯白底 `qqbot-support-assistant-qr.png`），WorkBuddy 专家包通过 `npm run experts:sync` 自动同步构建。
