# Changelog

本项目变更记录遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 规范，版本号遵循语义化版本（SemVer）。

## [0.3.1] - 2027-01-02

### Added
- **QQBot API v2 戳一戳事件（`message_type=104` / `nudge`）全栈支持**：
  - **`@qqbot/sdk`**：补齐 `InboundMessageType`（`TEXT=0`、`ARK=3`、`PARALLEL=101`、`CHAT_HISTORY=102`、`REFERENCE=103`、`NUDGE=104`）、`MessageScene`、`ARKData`、`MsgElement`、`GroupMentionUser`、`C2CNudgeUser`/`GroupNudgeUser`、`NudgeInfo`/`C2CNudgeInfo`/`GroupNudgeInfo` 类型；新增 `isNudgeMessage`（严格 `=== 104` 并排除数组）与 `parseNudgeEvent`（含 `isTargetingBot` 统一判定及 `nudge.from`/`author` 合并兜底）；仿真器扩展 `injectC2CMessage`/`injectGroupMessage` 可选字段并新增 `injectC2CNudge`（支持 `toSelf`）与 `injectGroupNudge`（支持 `targetIsBot`、`isAt` 及群内自戳文案）。
  - **`@qqbot/starter` 与 WebUI**：`IncomingBotEvent` 新增预解析字段 `nudge?: ParsedNudgeEvent`；入站归档准确写入实际 `msgType`（戳一戳为 `104`）与 `isAtBot`（群全量模式戳机器人亦标为 `true`），使用非空字符串守卫且不再将原始 `openid` 写入用户/成员 `nickname`；内核统一兜底帮助跳过戳一戳事件，未命中时安静记录为 `ignored`；会话页面新增基于语义令牌 `--ds-warning-bg`/`--ds-warning` 的 `戳一戳` 标签。
  - **测试覆盖**：扩充 SDK 单测（14 项）与无头 E2E 回归（14 项），覆盖单聊戳机器人/戳自己、群仅 `@` 戳机器人、群全量模式戳机器人/成员互戳/戳其他机器人、严格 `message_type` 拒绝、无昵称不污染 `openid` 及兜底帮助排除。

### Changed
- **真机 3 种模式 / 4 个情形文档与 Skill 同步**：基于真实 QQ 联调验证更新 `SKILL.md`、`references/{interactive-features,api-endpoints-detail,qqbot-2026-api}.md`、`packages/starter/AGENTS.md` 与 `docs/ARCHITECTURE.md`，重点注明群聊全量模式（`recv_msg_setting: "all"`）下戳机器人本身会改走 `GROUP_MESSAGE_CREATE`（而非 `GROUP_AT_MESSAGE_CREATE`）且 `nudge.to.is_you === true`、单聊 `C2CNudgeUser` 无 `bot`/`is_you` 字段；全仓版本号与 `User-Agent` 升级至 `QQBotExpert/0.3.1`。

## [0.3.0] - 2026-12-31

### Changed
- **统一 `plugins/` 目录命名与官方插件独立拆仓**：移除主仓 `modules/` 目录，统一为三层优先级 `plugins/<id>/`（自有源码/已 Eject）> `local/plugins/<id>/`（托管安装）> `packages/starter/plugins/<id>/`（内置系统插件），并保留旧版 `modules/` 静默只读兼容与升级保留；`group-summary` 等官方精选插件迁出至独立仓库 `WideLee/qqbot-expert-plugins`。
- **Phase 3 内置系统插件清单化**：将 `builtin-analytics`、`builtin-conversations`、`builtin-events`、`builtin-schedules` 迁入 `packages/starter/plugins/builtin-*/`，自带标准 `qqbot-plugin.json`（`kind: "system"`），支持按需停用、查看清单与 `plugin:eject` 覆盖魔改；WebUI `SettingsPage` 接入 `settings-tab` 槽位，全部 4 类槽位按启停状态实时过滤。
- **两层元数据规范与双 Topic 去中心化发现**：明确 Layer 1 `registry.json`（多插件仓库索引层，官方仓直读 + 社区 `topic:qqbot-expert-registry`）与 Layer 2 `qqbot-plugin.json`（单插件权威清单层，社区 `topic:qqbot-expert-plugin`），搜索结果按 `repo::subpath` 严格去重；明确启停开关实时生效无需重启、新增/更新/卸载/Eject 需重启生效。
- **根目录补齐 `npm run verify` 与 `package-lock.json` 同步**：同步更新根 `package-lock.json`（`0.3.0` / `plugins/*`）并统一文档中的 npm `--` 参数分隔符与「插件」术语；全仓版本号与 `User-Agent` 升级至 `QQBotExpert/0.3.0`。

### Fixed & Security
- 加固 `plugin-cli.mjs` 与管理端接口：修复 `--json` 子进程输出污染、npm 依赖参数注入、`--query=` 搜索参数劫持、tarball 体积与条目上限（同时兼容 BSD/GNU `tar`）、符号链接越界、保留插件 ID（`search`/`install`/`system`，含 `scaffold` 校验）、系统插件 CLI 状态同步、`plugin:add` 防遮蔽自有源码、`plugin:remove` 恢复已 Eject 内置插件、`QQBOT_E2E_PLUGIN` 加载失败门禁、旧版 `/modules/*` 侧边栏高亮、`builtin-events` 跨组件更新告警及 `SettingsPage` Hooks 顺序；修复 `upgrade-base.mjs` 升级 `build` 脚本顺序与 `build:web` 缺失问题。
- 扩充无头 E2E 回归测试至 13 项覆盖上述安全与生命周期路径。

## [0.2.3] - 2026-12-30

### Added
- **管理端一次性免密直达链接（Magic Login Link）**：新增 `npm run admin:link`（`cli-admin.ts link`）、`POST /api/auth/magic-login` 及前端 `/#magic=` 自动兑换 7 天 `HttpOnly` Cookie 并清洗地址栏；采用 HMAC-SHA256 签名与一次性 `jti` 持久化防重放（已登录态点击亦会尽力作废 `jti`，严禁直接用作 `Authorization: Bearer`，`PUBLIC_ADMIN_UI=false` 时 403 拦截，`<StrictMode>` 防竞态）。`bot-ctl.mjs` 重启就绪后自动向终端输出新鲜直达链接，避免初始密码被 `bot.log` 吞掉。
- **多插件事件路由增强与内核统一兜底帮助**：`EventHandleOutcome` 新增 `stopPropagation?: boolean`，`onEvent` 返回 `decision === 'replied'` 默认停止向后续插件冒泡，旁听归档（`recorded`）默认继续派发，`degraded`/`failed` 或显式 `stopPropagation: true` 抑制兜底；`qqbot-plugin.json` 支持可选声明 `commands`、`buttonPrefix`（推荐 `<pluginId>:`）、`helpSummary`，单聊 / 群 `@机器人` 无人响应时由内核按 `c2c`/`group` 作用域聚合统一回复一条帮助指引（未 `@` 的普通群聊保持静默）。
- **高级交互能力与多插件路由指南**：新增 `skills/qqbot-dev/references/interactive-features.md`，系统整理内嵌按钮（`keyboard` + `replyInteraction` ACK）、`/` 快捷指令面板（`/v2/panels`）、单聊底部自定义菜单（`/v2/menu`）的完整范式与“配置前先向用户确认”硬规则。
- **真实 QQBot OpenAPI 联调脚本与仿真器全覆盖**：新增 `scripts/sdk-live-smoke.mjs`（`npm run sdk:smoke`），默认只读安全检查，支持 `--test-ws`、`--write --test-formats` 全消息格式实测；`HeadlessSimulator` 升级为状态化 `/v2/menu`、`/v2/panels`、`join_approval_strategy` CRUD 与撤回/频道/私信仿真。
- **WorkBuddy 专家新二次元头像**：接入 `distributions/workbuddy/avatars/qqbot-dev-expert.png`（`512×512` 无透明底 PNG），并在 `plugin.json` 与 `sync.mjs` 中自动同步。

### Changed & Fixed
- **`ReplySession` 被动优先与防丢按钮加固**：`anchorFields()` 按 `msg_id` → `event_id` → 主动消息省略多余 `msg_seq`；`ReplySession.text(content, { keyboard })` 检测到 `keyboard` 时自动升级为 `msg_type: 2`（Markdown），防止 QQ 客户端静默隐藏按钮。
- **脚手架模板与类型对齐官方 2026 文档**：`plugin:scaffold` 内置 `commands` / `buttonPrefix` / `helpSummary`（修复 `${id}` 未插值）与被动优先 `ReplySession` 示范；补齐 `KeyboardButton`（`group_id`、`style: 0|1|3|4`、`action.modal`）与 `TuwenCardContent` 类型，并修复 `sdk-live-smoke.mjs` SQLite 查询列名（`namespace`）与文档示例属性名。
- 同步更新 `README.md`、`AGENTS.md` 及 Skill 参考文档；全仓版本号与 `User-Agent` 升级至 `QQBotExpert/0.2.3`。

## [0.2.2] - 2026-12-30

### Fixed
- **绑定二维码必须在机器人进程启动后再出**：`chat-login.mjs` 在生成绑定码前先探测 `http://127.0.0.1:<port>/api/health`，服务未启动时返回 `QR_SERVER_NOT_RUNNING`（退出码 1，附 `npm run bot:restart -w @qqbot/starter` 提示），避免用户扫码后因没有进程接收凭证而一直停在「连接中」；如确需离线出码可显式加 `--allow-offline`。`SKILL.md`、`beginner-onboarding.md`、`qqbot-dev-expert.md`、`AGENTS.md` 同步改为「先启进程、再出码」，并移除“确认方案后边开发边扫码 / 空目录先出码”的旧指引。
- **二维码展示变成破图**：Skill 指引此前让 Agent 直接输出指向本地路径的 `![绑定二维码](...)`，聊天框加载不了时只剩文字。现要求先确认 `QR_READY.qrGenerated === true`，始终附带 `connectUrl` 链接，禁止输出本地路径图片标签；不支持时改贴终端文本二维码或引导扫控制台网页二维码。`chat-login.mjs` / `share-qr.mjs` 生成 PNG 时显式使用不透明白底（`#FFFFFF`）并校验文件大小，`QR_READY` / `EXPERIENCE_QR_READY` 新增 `qrGenerated` 与 `qrRelativePath` 字段。
- 新增 E2E 回归用例覆盖「服务未启动时拒绝出码」；`User-Agent` 同步升级为 `QQBotExpert/0.2.2`。

## [0.2.1] - 2026-12-30

### Added
- **全链路统一 `User-Agent: QQBotExpert/0.2.1`**：
  - `@qqbot/sdk`：新增 `packages/sdk/src/version.ts`（导出 `QQBOT_EXPERT_VERSION`、`DEFAULT_USER_AGENT`），在 `getAppAccessToken`、全部 `api.bot.qq.com` HTTP 请求、分片上传预签名 PUT、扫码绑定任务接口与 `downloadAttachment()` 中统一携带 `User-Agent`；支持 `QQBotClientOptions.userAgent` 与 `WebSocketTransportOptions.userAgent` 自定义覆盖。
  - **WebSocket 网关**：Upgrade 握手请求携带 `headers: { 'User-Agent': this.userAgent }`，`Op2 Identify` 上报 `properties: { $os, $browser, $device }`。
  - **Skill CLI 运维脚本**：`_qqbot-mini.mjs` 动态从 `SKILL.md` / 根 `package.json` 读取版本生成 `USER_AGENT`，统一应用于 `plugin-cli.mjs`、`lookup-wiki.mjs` 及底座拉取/升级请求。
  - 新增 SDK 单元测试验证 HTTP、QR 绑定、下载与本地 `WebSocketServer` 握手/Identify `properties`。

## [0.2.0] - 2026-12-30

### Added
- **微内核插件架构与零接线自动发现**（见 `docs/PLUGIN_ARCHITECTURE_RFC.md`）：
  - 新增统一清单 `qqbot-plugin.json`（兼容旧版 `module.json`），支持 `system / middleware / provider / feature` 四类插件。
  - 后端动态加载器 `packages/starter/server/plugin-loader.ts`（`modules/` 优先覆盖 `local/plugins/`）与单插件异常隔离；`BotRuntime` 新增 `beforeEvent` / `afterSend` / `provides` / `getStatusSummary` / `dispose` 生命周期钩子与 `services` 共享服务总线，移除 `group_summary_llm_api_key` 硬编码。
  - 前端新增 Vite 虚拟模块 `virtual:qqbot-plugins`、`PluginErrorBoundary` 局部容错边界，并在仪表盘/统计/会话页开放 5 类标准 UI 槽位（`nav` / `overview-widget` / `analytics-widget` / `message-renderer` / `settings-tab`）。
  - 4 个内置系统插件（数据统计 / 会话管理 / 事件与追踪 / 定时任务）支持在插件中心与 CLI 按需启停；QQ 连接、管理员鉴权、插件中心与诊断接口保留在微内核不可停用。
  - 新增通用构建脚本 `packages/starter/scripts/build-plugins.mjs`；`modules/group-summary` 迁为首个可移植标准清单插件。
- **去中心化插件生态 CLI 与 WebUI 插件中心**：
  - 新增零依赖 `skills/qqbot-dev/scripts/plugin-cli.mjs`（`plugin:search / audit / add / list / enable / disable / update / remove / eject / scaffold`），采用「官方 `modules/` + GitHub `topic:qqbot-expert-plugin`」两源去中心化发现（无中央审核服务器）。
  - 升级 `ModulesPage.tsx` 为「插件中心」（`已安装` / `发现插件` 双标签，含来源徽标、Eject、4 个内置系统插件开关及 GitHub 搜索/本机直装）。
  - 新增 `skills/qqbot-dev/references/plugin-ecosystem.md`，并在 `SKILL.md` 融入「复用优先」选择题与第三方安全红线。

### Security
- **`ScopedSecretStore` 严格密钥白名单隔离**：硬阻断插件声明或访问 `qqbot_app_secret`、`admin_session_secret`、`admin_password_hash`、`admin_access_token` 及未声明键。
- **安装前静态扫描与可配置门禁（Install Gates）**：默认启用 `dep-review`、`ignore-scripts`（阻断生命周期脚本并强制 `--ignore-scripts`）与 `e2e-sandbox`（失败自动回滚），支持 `strict-audit`；全面扫描 `dist/` 与 `e2e.ts`；校验 `tar -tvzf` 符号链接/硬链接/特殊设备与 `tar -tzf` 路径穿越；`POST /api/plugins/install` 与 `eject` 强制本机直连（无 `X-Forwarded-For` / `X-Real-IP` 且非 `PUBLIC_ADMIN_UI=true`）、`PLUGIN_ID_RE` 与非 `-` 参数校验。
- **CloudRun 生产镜像加固**：`Dockerfile` 与 `.dockerignore` 严格排除整个 `local/` 目录（含 `local/plugins/`、`secrets.json`、`qqbot.db`），正式上云前须先 `plugin:eject` 迁入 `modules/`。

### Changed
- **新手首推体验升级**：WorkBuddy `plugin.json` 的 `defaultInitPrompt` 与 `quickPrompts[0]` 从高门槛的群聊总结替换为零外部 Key、私聊即玩的「**个人记账与灵感收集箱助手**」，同步补入 `benchmark-recipes.md`。
- **可移植插件规范 & 升级工具完善**：`plugin:scaffold` 与 `group-summary` 改用自包含 `tsconfig.json` 与 `@/components/index` 路径别名，仅安装非 `@qqbot/*` 且非宿主提供的运行时依赖；`upgrade-base.mjs` 自动同步 `plugin-cli.mjs` 与 `plugin:*` 命令。
- **Skill 与文档全面审计对齐**：修正模板体积、`ui:check-colors`/`ui:check-buttons` 门禁、双 `local/` 目录分工、`cloudbase-deploy.md` 部署检查项与 `troubleshooting-playbook.md` 编号。

## [0.1.4] - 2026-12-28

### Changed
- **轻量 Grill-Me 选择题需求对齐与确认再开工**：升级 `skills/qqbot-dev/SKILL.md` 阶段 1、`distributions/workbuddy/agents/qqbot-dev-expert.md` 与 `packages/starter/AGENTS.md`：
  - 严格采用带推荐项的选择题（优先调用宿主原生选择卡片工具，纯文字每轮 2–3 题给 A/B/C 选项，不做开放式填空题），简单需求 1 轮收敛，复杂需求 2–3 轮；
  - 主动提炼 **6 块大白话产品方案卡片**（做什么与一期边界、谁能用与场景、怎么用与效果/风格/兜底、数据来源与管理后台、需配合项与隐私提醒、本机/云端运行预期）；
  - 明确**等待用户确认后再开工**门禁，禁止同轮边贴方案边搭项目写代码。
- **玩法灵感库与快捷提问优化**：更新 WorkBuddy `plugin.json` 第 2 条快捷提问文案，并将 `skills/qqbot-dev/references/benchmark-recipes.md` 扩展为 **8 个玩法**（区分「个人单聊实用」与「群聊互动运营」），拆清大白话推荐与内部能力映射，末尾引导先选玩法再做选择题对焦。

## [0.1.3] - 2026-12-28

### Added
- **扫码登录 `--watch` 双模续接**：`skills/qqbot-dev/scripts/chat-login.mjs` 新增 `--watch`（及 `--no-bg`），支持异步后台唤醒的宿主可在发码同时挂起 `--watch` 扫码完成后自动推进下一步；同步宿主继续引导用户回复“已授权”后用 `--check` 核验。
- **指令型机器人交互兜底 Tips**：在 `skills/qqbot-dev/SKILL.md`、`packages/starter/AGENTS.md` 与 `distributions/workbuddy/agents/qqbot-dev-expert.md` 补充约定：单聊及群聊 `@机器人` 收到非预期或无法识别的消息（含寒暄、格式错误）时回复简短帮助指引与示例，不静默不回也不硬解析；群聊未 `@` 全量旁听则保持安静。

### Fixed
- **会话消息时间排序错乱**：修复入站 UTC `Z` 时间戳与 QQBot OpenAPI `+08:00` 秒级时间戳混排导致回复被挤到列表底部及同秒乱序的问题。
  - `@qqbot/sdk`：`sendGroupMessage`、`sendC2CMessage`、`sendStreamMessage` 的 `onMessageSent` 统一使用本地 `new Date(this.now()).toISOString()`（毫秒级 UTC `Z`）。
  - `@qqbot/starter`：新增 `normalizeIsoTimestamp` 写入归一化，启动时幂等迁移存量 SQLite 数据库中的非 `Z` 历史时间戳，`listMessages`/`listEvents`/`getAnalyticsSummary` 改用 `ORDER BY julianday(...)` 配合 `rowid` 稳定排序。
  - 新增 SDK 单元测试与 Starter E2E 回归测试覆盖混排排序及存量库自愈迁移。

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
