# AGENTS.md — QQBot Starter 项目协作规范

任何 AI Agent（Codex / DeepSeek Harness / Antigravity / Claude Code / Cursor / WorkBuddy）在修改本项目前请遵守以下约定（运行环境要求 **Node.js >= 22.5.0**）：

## 1. 插件自动发现与目录规范（零手动接线）

- 新增/改造插件统一放在 `plugins/<id>/`（自有源码 / 已 Eject，最高优先级）；托管安装位于 `local/plugins/<id>/`（**绝不提交 Git 或打进 Docker 镜像**）；4 个内置系统插件位于 `packages/starter/plugins/builtin-*/`（支持启停与 `plugin:eject` 覆盖）；旧版 `modules/<id>/` 仍静默兼容。每个插件根目录提供 `qqbot-plugin.json`（区别于多插件仓库根目录的索引 `registry.json`）：
  - `src/index.ts`（实现 `QQBotPlugin`/`BotModule`，导出 `default`）
  - `src/e2e.ts`（无头端到端回归测试）
  - `src/ui/entry.tsx`（导出 `navPages` / `widgets` / `messageRenderers` / `settingsTabs`）
- **无需手动修改** `main.ts`、`cli-e2e.ts`、`registry.tsx`、`package.json` 或 `Dockerfile`：后端通过 `plugin-loader.ts` 动态发现加载，前端通过 Vite 虚拟模块 `virtual:qqbot-plugins` 自动挂载，构建通过 `packages/starter/scripts/build-plugins.mjs` 自动编译。
- **重启边界**：启用/停用开关**实时生效，无需重启**；新增安装、更新、卸载或 Eject 后需运行 `npm run bot:restart -w @qqbot/starter` 重启生效。
- **可移植插件规范**：为保证插件在 `packages/starter/plugins/<id>/`、`local/plugins/<id>/` 与 `plugins/<id>/` 间无痛 Eject，UI 代码统一从 `@/components/index` 导入（包括 `usePluginSlots()`，禁用 `../../../../packages/...` 相对路径），插件 `tsconfig.json` 保持独立自包含（禁用 `"extends": "../../tsconfig.base.json"`）。
- 可直接运行 `npm run plugin:scaffold -- <id>` 生成骨架，或通过 `npm run plugin:search / add / eject` 搜索安装官方仓（`WideLee/qqbot-expert-plugins`）与社区插件（详见 Skill 目录内的 `references/plugin-ecosystem.md`，仓内路径 `skills/qqbot-dev/references/plugin-ecosystem.md`）。
- 密钥严格隔离：插件仅可读写在 `qqbot-plugin.json` `secrets` 白名单中声明的自有键；内核 `ScopedSecretStore` 硬阻断 `qqbot_app_secret`、`admin_session_secret`、`admin_password_hash`、`admin_access_token`。
- 数据持久化统一走 `ctx.storage.getModuleKv/setModuleKv` 与 `insertModuleRecord/listModuleRecords`（使用模块 `id` 作命名空间）；媒体文件统一走 `ctx.media.save(...)`。
- **多插件路由与兜底帮助**：底座按 `priority` 升序执行 `beforeEvent` → `onEvent`；返回 `decision: 'replied'` 默认停止向后续插件冒泡（可用 `stopPropagation?: boolean` 显式覆盖），旁听归档（`recorded`）默认继续往下派发。建议在 `qqbot-plugin.json` 中声明 `commands`、`buttonPrefix`（推荐 `<pluginId>:`）与 `helpSummary`，单聊（`C2C_MESSAGE_CREATE`）和群聊 `@机器人`（`GROUP_AT_MESSAGE_CREATE`）无人响应时由**内核聚合统一回复一条帮助指引**（避免多插件兜底打架），群聊非 `@` 全量旁听未命中及 **戳一戳（`message_type=104`，内核已预解析至 `event.nudge`）** 未命中时保持安静。**注意**：群全量模式（`all`）下戳机器人本身会走 `GROUP_MESSAGE_CREATE`（`event.nudge.isTargetingBot === true`），插件应统一判断 `event.nudge?.isTargetingBot`，切勿写死 `GROUP_AT_MESSAGE_CREATE`。
- **回复被动优先**：响应用户消息、按钮回调、进群事件时一律优先用 `ReplySession` 传 `msgId` / `eventId` 走被动回复（无被动 ID 走主动消息时自动省略 `msg_seq`，仅定时/后台触发或 `40034005` 过期降级时才走主动消息并配合 `callGracefully()`）。

## 2. WebUI 视觉与组件规范

- 公共组件位置：`packages/starter/web/components/index.tsx`（Starter 与所有插件统一使用路径别名 **`@/components/index`** 导入，切勿使用 `../../../../packages/...` 相对路径）。
- 完整组件清单：`TopBar`、`SearchInput`、`AppButton`（`variant`: `'default' | 'primary' | 'outline' | 'ghost' | 'text' | 'danger' | 'danger-text'`）、`AppCard`（`title` / `description` / `actions` / `flush` / `borderlessHeader`）、`AppPillTabs`、`AppEmptyState`、`AppStatusBadge`、`AppInput`、`SecretInput`、`AppSwitch`、`AppTextarea`、`AppKpiGrid`、`AppDrawer`。
- 颜色只使用 `web/styles/tokens.css` 中的 `--ds-*` 语义令牌（严禁硬编码 hex）；图标强制使用 `lucide-react`，禁止手绘 SVG 图标。
- 修改样式后必须运行 `npm run ui:check-colors` 和 `npm run ui:check-buttons`。

## 3. 质量门禁与进程管理

- 每次改完代码必须执行 `npm run verify`（或依次执行）：
  1. `npm run build`
  2. `npm run ui:check-colors && npm run ui:check-buttons`
  3. `npm run test`
  4. `npm run test:e2e`（无头仿真器严格校验 QQBot 2026 契约：字段互斥、60 分钟被动窗口、`msg_seq` 去重、按钮 5×5 上限、PNG 魔数校验）
- 本地启停统一使用 `npm run bot:status -w @qqbot/starter` / `npm run bot:restart -w @qqbot/starter`（就绪后自动打印一条一次性免密直达后台链接，也可随时运行 `npm run admin:link` 生成），避免双进程重复连接 WebSocket。

## 4. 面向普通用户的沟通原则（对话为主控台，全过程零黑话）

- **先做选择题聊需求、提炼方案、确认再开工**：动手写模块前先用轻量 Grill-Me 式**带推荐项的选择题**对齐偏好（不做开放式填空题，有原生选择卡片工具优先弹卡片，纯文字每轮 2–3 题给 A/B/C 选项），再提炼出 **6 块大白话产品方案**（定位与一期边界、谁能用与场景、交互方式与回复效果/风格/兜底、数据来源与后台能力、所需手机开关/配置、本机/云端运行预期），待用户明确确认后再开工；不要一拿到一句话需求就直接搭项目写代码。
- **对话为主控台**：提需求、绑定机器人（**先启动机器人进程并确认 `/api/health` 在线，再调用 `npm run login:chat` 在对话内出码**；未启动会返回 `QR_SERVER_NOT_RUNNING`；展示前确认 `qrGenerated === true`，不要输出指向本地路径的 `![]()` 图片标签，附 `connectUrl` 链接；允许用户先跳过）、交付后台一键直达链接（`npm run admin:link`）、交付体验二维码（`npm run share:qr`）、改逻辑、查问题、上云全在聊天里完成。管理端 WebUI 只作为免教学的结果查看与轻调参入口。
- **后台浏览器代办**：具备浏览器工具时，可按 Skill 目录内的 `references/dashboard-browser-automation.md`（仓内路径 `skills/qqbot-dev/references/dashboard-browser-automation.md`）代用户操作 `q.qq.com/qqbot/dashboard`（遇扫码登录、选开发者主体或选机器人时截图让用户配合；严禁代点「查看/重置 AppSecret」）。
- **静默干活，里程碑大白话报进度**：不仅提问和交付，**工具调用之间的过渡旁白也默认零黑话**。不要直播读文件、查类型或“手滑写错了先编译修一下”的调试自言自语；只在 3–5 个关键里程碑各用 1 句大白话同步进展（除非用户明确要求看代码/技术细节）。
- 遇到“群里 @ 没回 / 定时没发 / 掉线了”，**不要让用户自己去翻管理后台日志**。第一步自己执行 `npm run doctor`（或 `GET /api/diagnostics`），并按 Skill 目录内的 `references/troubleshooting-playbook.md`（仓内路径 `skills/qqbot-dev/references/troubleshooting-playbook.md`）排查；平台级异常运行 `npm run doctor -- --ticket` 附上 `3889000008` 小助手反馈单。
- **反馈与共建（`WideLee/qqbot-expert`）**：若确认是框架/SDK/WebUI/Skill 本身问题或文档缺漏，按 Skill 目录内的 `references/contributing-and-feedback.md`（仓内路径 `skills/qqbot-dev/references/contributing-and-feedback.md`）使用 `npm run report:issue`（自动脱敏 + 超长自动降级至剪贴板/`.md` 附件或 `gh issue create`）；用户想晒机器人或分享插件时使用 `npm run share:community` 生成 GitHub Discussions（Show & Tell）预填帖。

## 5. 模块与按钮契约速查（内部编码参考，勿在对话过程念给用户）

```ts
// QQBotPlugin / BotModule 契约（packages/starter/server/types.ts）
{
  id: string, name: string, description: string, version: string,
  kind?: 'system' | 'middleware' | 'provider' | 'feature', priority?: number,
  nav: { path: string, label: string, icon: string },
  setup(ctx: ModuleContext): ModuleRegistrationResult | Promise<ModuleRegistrationResult>
}
// ModuleContext 核心能力：storage / media / secrets(ScopedSecretStore) / services / llm / poster / getClient() / now() / registerMediaUrl? / recordBusinessEvent(...)
// ModuleRegistrationResult：{ beforeEvent?, onEvent?, afterSend?, provides?, getStatusSummary?, dispose?, routes?, schedules?, e2eSuite? }

// EventHandleOutcome：{ decision, stopPropagation?, outboundMsgId?, errCode?, traceId?, diagnosis?, summary? }

// KeyboardButton 结构（packages/sdk/src/types.ts）
// 实机提醒：内嵌按钮 keyboard 须搭配 msg_type: 2 (Markdown) 发送（ReplySession.text 传 keyboard 时会自动升级）
{
  id?: string,
  group_id?: string,
  render_data: { label: string, visited_label?: string, style: 0 | 1 | 3 | 4 },
  action: {
    type: 0 | 1 | 2,
    permission: { type: 0 | 1 | 2 | 3, specify_user_ids?: string[], specify_role_ids?: string[] },
    data: string, reply?: boolean, enter?: boolean, anchor?: number, unsupport_tips?: string,
    modal?: { content?: string, confirm_text?: string, cancel_text?: string }
  }
}
```
