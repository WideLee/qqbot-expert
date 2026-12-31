# RFC：QQBotExpert 可插拔微内核与去中心化插件生态设计

- **状态**：Implemented（Phase 1–3 已落地；持续演进中）
- **当前分支**：`main`（已随 `v0.3.0` 合入）
- **基线版本**：`v0.3.0`
- **关联文档**：[ARCHITECTURE.md](ARCHITECTURE.md)、[WEBUI_DESIGN_SPEC.md](WEBUI_DESIGN_SPEC.md)、[AGENTS.md](../packages/starter/AGENTS.md)

> [!NOTE]
> 本文第 1–9.2 节保留了 Phase 1–2 评审时的原始设计上下文；Phase 3 落地后的最终演进决议（统一使用 `plugins/`、官方插件独立至 `WideLee/qqbot-expert-plugins`、Layer 1 `registry.json` + 双 Topic `qqbot-expert-registry`、启停/重启边界）以文末 **[9.3 后续演进更新](#93-后续演进更新phase-3-落地决议)** 为准。

---

## 1. 背景、设计目标与非目标

### 1.1 当前痛点

基于当前 `v0.1.4` 实现，QQBotExpert 已具备清晰的 `BotModule` 抽象（见 [types.ts](../packages/starter/server/types.ts)）和独立模块目录 `modules/group-summary/`，但随着管理端与社区玩法的扩展，存在以下结构性限制：

1. **新增模块仍需 5 处手动静态接线**：同时修改 [main.ts](../packages/starter/server/main.ts)、[cli-e2e.ts](../packages/starter/server/cli-e2e.ts)、[registry.tsx](../packages/starter/web/modules/registry.tsx)、根 [package.json](../package.json) `build` 脚本与 [Dockerfile](../packages/starter/Dockerfile)。
2. **管理端能力与内核强耦合**：数据统计（`AnalyticsPage`）、会话可视化（`ConversationsPage`）、事件流排障（`EventsPage`）、定时任务（`SchedulesPage`）直接写死在 [App.tsx](../packages/starter/web/App.tsx) 中，无法按需停用、替换或通过插件扩展卡片与消息渲染器。
3. **缺少共享密钥隔离与事件中间件机制**：[runtime.ts](../packages/starter/server/runtime.ts) 将全局 `FileSecretStore` 直接透传进 `ModuleContext.secrets`，任何模块理论上都能读取 `qqbot_app_secret`、`admin_session_secret` 与 `admin_password_hash`；同时 `runtime.ts:229` 的 `getStatus()` 硬编码了业务模块键名 `group_summary_llm_api_key`。事件链路上也没有 `beforeEvent` / `afterSend` 拦截钩子。
4. **缺少社区发现与「装完再改」工作流**：用户无法直接从 GitHub 搜索/安装他人分享的模块，也没有将外部托管插件迁入自有源码（Eject）进行 AI 二次定制的标准机制。

### 1.2 设计目标

1. **极简微内核 + 统一插件协议**：内核只负责「连得上、管得住、坏不了」，系统管理页、中间件、能力 Provider 与业务玩法全部遵循统一的 `qqbot-plugin.json` 与 `QQBotPlugin` 协议。
2. **零改动自动发现**：前后端自动扫描加载插件，彻底消除 5 步手动接线。
3. **两源去中心化生态（无中央审核服务器）**：
   - **官方插件**：直接放在 `WideLee/qqbot-expert` 本仓库内（内置系统插件 + 官方精选玩法插件）；
   - **社区插件**：通过 GitHub Topic **`qqbot-expert-plugin`** 实时搜索发现，或通过任意 GitHub 仓库 URL / tag / 子目录 / 本地路径直装。
   - **明确不做中央 `registry.json` 索引仓与 PR 人工审核流**，保持零维护成本、去中心化分发。
4. **AI 原生「搜索 → 安装 → Eject 魔改」闭环**：沉淀为零依赖 CLI 与 Skill 规范，让 Agent 在需求对齐时能主动推荐现成插件，安装后支持一键 Eject 到 `modules/` 按需二改。
5. **无中央审核下的默认安全**：严格密钥白名单隔离、安装前静态安全扫描 + Agent 快审、强制 `--ignore-scripts`、单插件故障隔离与失败自动回滚。

### 1.3 非目标（Non-Goals）

- 不自建中心化插件市场后端、数据库或 npm 私有源；
- 不维护需要人工合并 PR 的中央 `registry.json` 索引仓库；
- V1 不做高复杂度的浏览器端多版本 React 沙箱或 iframe 微前端隔离；
- 不改变「对话为主控台、WebUI 零教学可视化」的核心产品定位；
- 不改变 `packages/starter/local/` 严禁提交 Git 或打包外发的红线。

---

## 2. 微内核边界与插件分类

```mermaid
flowchart TB
  subgraph Discovery["去中心化插件来源（两源结构）"]
    Official["官方仓库 WideLee/qqbot-expert\n（内置系统插件 + 官方精选玩法）"]
    GitHub["GitHub Topic 搜索\ntopic:qqbot-expert-plugin"]
    Direct["任意 GitHub URL / tag\n或本地目录"]
  end

  subgraph Core["Starter 微内核（不可拆卸）"]
    Transport["QQBot SDK & Transport\n(WS / Webhook / Mock)"]
    Bus["基础落库 & 能力总线\n(SQLite / Media / ScopedSecretStore)"]
    Auth["安全鉴权 & 登录态\n(admin-auth / Cookie / RateLimit)"]
    Loader["Plugin Loader & 生命周期管理\n(故障隔离 / 锁文件 / E2E 挂载)"]
    Shell["极简 WebUI 外壳\n(Sidebar / Slot Host / 连接设置)"]
  end

  subgraph Plugins["统一协议插件（按 kind 分类）"]
    Sys["system 系统插件\n会话可视化 / 数据统计 / 事件排障 / 定时中心"]
    Mw["middleware 中间件插件\n黑白名单 / 限流 / 敏感词 / 指令帮助兜底"]
    Prov["provider 能力插件\nLLM 路由 / 知识库 RAG / 海报引擎"]
    Feat["feature 业务玩法插件\n群聊总结 / 行情助手 / 投票 / 陪聊"]
  end

  Discovery -->|"plugin:search / plugin:add"| Loader
  Core --> Plugins
  Loader -->|"local/plugins/* 托管态"| Feat
  Loader -->|"plugin:eject → modules/* 自有源码态"| Feat
```

### 2.1 保留在微内核 Core 的职责（不可停用）

| 模块 | 职责说明 | 对应现有位置 |
|---|---|---|
| QQ 接入与传输层 | AccessToken、WebSocket/Webhook/Mock、扫码绑定、体验二维码 | `packages/sdk`、`runtime.ts` |
| 基础持久化层 | `events`、`messages`、`groups`、`users`、`group_members` 基础读写与 UTC 时间归一化 | `server/storage/sqlite.ts` |
| 插件能力总线 | 提供 `storage`、`media`、`ScopedSecretStore`、LLM/Poster 默认实现、业务事件记录 | `server/runtime.ts` |
| 安全与鉴权 | 管理员首次随机密码、`scrypt`、HS256 `HttpOnly` Cookie、`TRUST_PROXY` 限流、公网门禁 | `server/admin-auth.ts` |
| 插件管理器 | 清单校验、目录扫描、动态加载、冲突优先级、启停状态持久化、错误隔离 | 新增 `server/plugin-loader.ts` |
| 极简 WebUI 外壳 | 主题令牌（`--ds-*`）、基础 `App*` 组件、登录页、侧边栏框架、插槽渲染器、系统设置（QQ 接入与管理员密码） | `web/App.tsx`、`web/components/`、`web/pages/SettingsPage.tsx` |

### 2.2 可抽象为插件的 7 类能力

| 类别 | `kind` | 示例 | 扩展方式 |
|---|---|---|---|
| 数据统计与分析 | `system` | 现有 `AnalyticsPage` + `/api/analytics`；可扩展 LLM 账单、活跃热力图、飞书报表导出 | 独立导航页 + `analytics-widget` / `overview-widget` 槽位 |
| 会话可视化与渲染 | `system` | 现有 `ConversationsPage`（单聊/群聊记录、成员、同步）；可扩展卡片/海报灯箱/模拟测试对话条 | 独立导航页 + `message-renderer` 气泡渲染器槽位 |
| 事件排障与告警 | `system` | 现有 `EventsPage`（决策链与 `trace_id`）；可扩展异常推送钉钉/飞书/邮件 | 独立导航页 + `afterEvent` / 订阅错误事件 |
| 定时调度中心 | `system` | 现有 `SchedulesPage`；可升级 Cron 表达式、执行历史、失败重试 | 独立导航页 + 调度服务 |
| 事件中间件 / 护栏 | `middleware` | 黑白名单、群开关管控、防刷限流、敏感词过滤、全局帮助兜底、指令前缀路由 | `beforeEvent` / `afterSend`（按 `priority` 有序执行） |
| 共享能力 Provider | `provider` | 多模型 LLM 路由与 Prompt 管理、本地知识库 RAG、联网搜索、自定义海报引擎 | 向 `ctx.services` 注册与消费命名服务 |
| 业务玩法插件 | `feature` | `group-summary`（官方精选）、行情助手、按钮投票、迎新审批、AI 陪聊 | 完整事件 + 路由 + 定时 + 管理页 + E2E 用例 |

---

## 3. 统一插件清单（`qqbot-plugin.json`）与前后端契约

### 3.1 清单示例（兼容现有 `module.json`）

每个插件根目录放置 `qqbot-plugin.json`（加载器仍兼容读取旧版 `module.json`，并自动补全默认值）：

```json
{
  "id": "group-summary",
  "name": "群聊日报与总结海报",
  "version": "0.2.0",
  "kind": "feature",
  "description": "自动汇总群聊精华、生成可分享 PNG 海报，并提供各群统计、定时任务、Token 消耗与 Prompt 配置管理页。",
  "author": "WideLee",
  "license": "MIT",
  "homepage": "https://github.com/WideLee/qqbot-expert-plugins/tree/main/plugins/group-summary",
  "compat": {
    "starter": ">=0.2.0",
    "sdk": ">=0.2.0",
    "node": ">=22.5.0"
  },
  "entry": {
    "server": "./dist/index.js",
    "web": "./src/ui/entry.tsx",
    "e2e": "./dist/e2e.js"
  },
  "priority": 100,
  "uiSlots": [
    {
      "slot": "nav",
      "path": "/modules/group-summary",
      "label": "群聊总结与海报",
      "icon": "FileBarChart2",
      "group": "modules"
    },
    {
      "slot": "overview-widget",
      "id": "summary-stats",
      "title": "群聊总结产出",
      "order": 30
    }
  ],
  "capabilities": {
    "required": [
      "GROUP_MESSAGE_CREATE",
      "GROUP_AT_MESSAGE_CREATE",
      "INTERACTION_CREATE",
      "uploadGroupMedia",
      "sendGroupMessage"
    ],
    "optional": [
      "proactive_group_message"
    ]
  },
  "businessEvents": [
    "summary.created",
    "poster.generated"
  ],
  "secrets": [
    "group_summary_llm_api_key"
  ],
  "permissions": {
    "fsWrite": false,
    "networkOutbound": true,
    "coreApi": ["storage.module", "media.save", "llm.complete", "poster.render"]
  }
}
```

### 3.2 关键字段约束

| 字段 | 必填 | 说明 |
|---|---|---|
| `id` | 是 | 小写字母、数字、连字符，正则 `^[a-z][a-z0-9-]{1,40}$`；作为存储命名空间与路由前缀 `/api/modules/<id>` |
| `kind` | 是 | `system` \| `middleware` \| `provider` \| `feature` |
| `compat.starter` | 推荐 | 兼容的底座 SemVer 范围，安装时校验避免接口不匹配 |
| `entry.server` | 可选 | 服务端入口 ESM 模块路径（纯 UI 插件可省略） |
| `entry.web` | 可选 | 前端入口路径（纯后端中间件可省略），默认导出 UI 注册对象 |
| `entry.e2e` | 推荐 | 无头 E2E 回归测试入口（安装验收门禁自动运行） |
| `priority` | 可选 | 事件与中间件执行优先级，数字越小越先执行（默认 `middleware=50`、`feature=100`） |
| `uiSlots` | 可选 | 声明前端挂载槽位（见 3.4），`icon` 使用 `lucide-react` 图标名字符串 |
| `secrets` | 可选 | **硬性白名单**：插件运行期仅允许读写此列表内的键；且禁止声明内核保留键 |
| `permissions` | 推荐 | 用于安装前向用户大白话展示权限摘要（是否联网、是否写本地文件等） |

### 3.3 后端契约演进（向后兼容 `BotModule`）

保留现有 `BotModule` 字段与语义，以扩展字段方式升级为 `QQBotPlugin`（`type BotModule = QQBotPlugin` 别名兼容）：

```ts
export type PluginKind = 'system' | 'middleware' | 'provider' | 'feature';
export type PluginSource = 'builtin' | 'local' | 'official' | 'community';

export interface BeforeEventResult {
  /** false 时中止后续中间件与业务插件处理 */
  continue: boolean;
  /** 可选覆盖/丰富事件对象 */
  event?: IncomingBotEvent;
  /** 短路时用于事件流记录的决策与摘要 */
  outcome?: EventHandleOutcome;
}

export interface AfterSendContext {
  sceneType: 'group' | 'c2c';
  sceneId: string;
  msgType: number;
  content?: string;
  outboundMsgId?: string;
  moduleId?: string;
  createdAt: string;
}

export interface PluginRegistrationResult {
  // 既有字段（完全保留）
  onEvent?: (event: IncomingBotEvent) => Promise<EventHandleOutcome | null | void>;
  routes?: ModuleRoute[];
  schedules?: ModuleSchedule[];
  e2eSuite?: E2ETestCase[];

  // 新增扩展钩子
  beforeEvent?: (event: IncomingBotEvent) => Promise<BeforeEventResult | void>;
  afterSend?: (ctx: AfterSendContext) => Promise<void> | void;
  /** 向共享服务总线注册 Provider（如 "llm.router" / "rag.search"） */
  provides?: Record<string, unknown>;
  /** 贡献到概览/统计页的轻量后端摘要（供 /api/status 与通用卡片使用） */
  getStatusSummary?: () => Promise<Record<string, unknown>> | Record<string, unknown>;
  /** 插件停用或热重载前的清理逻辑 */
  dispose?: () => Promise<void> | void;
}
```

> **顺手修复现有耦合**：在 `ModuleContext` 中增加 `readonly services: ServiceRegistry` 与作用域化 `secrets: SecretStore`；`BotRuntime.getStatus()` 不再硬编码 `group_summary_llm_api_key`，改为聚合 `llm.isMock` 与各已启用插件的 `getStatusSummary()`。

### 3.4 前端 UI 槽位契约（UI Slots）

为避免插件侵入 `App.tsx` 与核心页面，外壳统一暴露 5 类标准槽位：

```ts
export type UiSlotName =
  | 'nav'                // 侧边栏独立页面（group: 'main' | 'modules' | 'system'）
  | 'overview-widget'    // 概览页扩展 KPI / 卡片
  | 'analytics-widget'   // 数据统计页扩展图表 / 榜单
  | 'message-renderer'   // 会话气泡自定义渲染器（按 msgType / moduleId / 内容匹配）
  | 'settings-tab';      // 设置页新增标签分区

export interface MessageRendererSpec {
  id: string;
  priority?: number;
  match: (msg: ChatMessageRecord) => boolean;
  component: React.FC<{ message: ChatMessageRecord }>;
}

export interface PluginWebEntry {
  navPages?: Record<string, React.FC<{ onNavigate: (path: string) => void }>>;
  widgets?: Record<string, React.FC<{ onNavigate: (path: string) => void }>>;
  messageRenderers?: MessageRendererSpec[];
  settingsTabs?: Record<string, React.FC>;
}
```

**图标约定**：清单中 `icon` 仅传 `lucide-react` 图标名（如 `"FileBarChart2"`、`"BarChart3"`），宿主通过白名单映射渲染，避免手绘 SVG 违反 [WEBUI_DESIGN_SPEC.md](WEBUI_DESIGN_SPEC.md)。

---

## 4. 前后端零改动自动发现与加载机制

### 4.1 扫描目录与冲突优先级

后端 Loader 与前端 Vite 虚拟模块共享同一份发现规则（单一函数 `discoverPlugins(rootDir)`）：

| 优先级（高 → 低） | 目录 | `source` | 说明 |
|---|---|---|---|
| 1（最高） | `modules/<id>/` | `local` | 用户自研模块，或经 `plugin:eject` 迁出的自有源码；`upgrade:base` 严格保留 |
| 2 | `local/plugins/<id>/` | `official` / `community` | CLI 托管安装的外部插件（版本由 `local/plugins.lock.json` 锁定）；可 `plugin:update` / `plugin:remove` |
| 3 | `packages/starter/plugins/<id>/` | `builtin` | 随底座内置的系统插件（会话可视化、数据统计、事件排障、定时中心） |

- **无缝 Eject 机制**：当同一 `id` 同时存在于 `modules/<id>/` 和 `local/plugins/<id>/` 时，`modules/<id>/` 自动胜出且仅加载一次（同时在日志中提示“已由本地自有源码覆盖托管版本”）。
- **启用状态**：存入 SQLite `module_kv`（`namespace='core'`, `key='plugin_states'`），默认 `system` 与新安装插件为启用；可通过 WebUI 开关或 `plugin:disable <id>` 停用。

### 4.2 后端动态 Loader（取代 `main.ts` 与 `cli-e2e.ts` 手写 import）

新增 `packages/starter/server/plugin-loader.ts`：

1. 扫描 3 个目录中含 `qqbot-plugin.json`（或兼容 `module.json`）的文件夹；
2. 用 Zod/手写轻量校验器验证清单格式、ID 合法性与 `compat.starter`；
3. 对每个有 `entry.server` 的插件执行 `await import(pathToFileURL(entryPath).href)`；
4. **单插件失败隔离**：任意插件缺失依赖、清单非法或 `setup()` 抛错时，仅将该插件状态标记为 `loadState: 'error'` 并记录脱敏错误摘要（暴露在 `GET /api/modules` 与 `npm run doctor` 中），**绝不阻止内核与管理端启动**；
5. `cli-e2e.ts` 复用同一 Loader 自动收集所有启用插件的 `e2eSuite` 并运行，无需手改注册代码。

### 4.3 前端插拔方案（V1 务实 + V2 演进）

- **V1（推荐首期落地）：Vite 虚拟模块 `virtual:qqbot-plugins`**
  - 在 [vite.config.ts](../packages/starter/web/vite.config.ts) 中新增 `qqbotPluginsVitePlugin()`；
  - 构建/开发时扫描与后端一致的 3 个目录，动态生成包含各插件 `entry.web` 静态导入、清单元数据及 `uiSlots` 声明的虚拟模块；
  - **优点**：完全免手改 [registry.tsx](../packages/starter/web/modules/registry.tsx)；零运行时 React 多实例冲突；完整复用 `--ds-*` 语义令牌、`lucide-react` 与 `App*` 组件；当前全量 `vite build` 仅需 **~0.66 秒**，CLI 装/卸插件后自动重编一次无感完成。
  - **边界**：需在 Vite 插件里为 `local/plugins/*` 配置 `server.fs.allow` 与模块解析回退（复用宿主 `react`/`react-dom`/`lucide-react`）。
- **V2（按需演进：免重编译热插拔）**：
  - 简单配置型插件支持 `settingsSchema`（JSON Schema 声明式配置页），宿主零构建直出表单；
  - 复杂第三方 UI 插件可分发预编译单文件 ESM，通过浏览器 Import Map 共享宿主 React 与 `@qqbot/starter/web-ui`。

### 4.4 构建与 Docker 打包泛化

- 根 [package.json](../package.json) 新增统一脚本 `node packages/starter/scripts/build-plugins.mjs`，按发现列表自动编译有 `tsconfig.json` 的 `modules/*` 与 `local/plugins/*`，不再硬编码 `@qqbot/module-group-summary`；
- [Dockerfile](../packages/starter/Dockerfile) 移除硬编码 `COPY modules/group-summary/package.json`，改为通用复制 `packages/` 与 `modules/`；**正式环境部署（CloudRun）约定先将所需外部插件执行 `plugin:eject` 迁入 `modules/`，整个 `local/` 目录（含 `local/plugins/`、`local/secrets.json`、`local/qqbot.db`）100% 永不进入镜像与 Git**，确保线上构建确定、可审计、零敏感泄露。

---

## 5. 去中心化插件生态：搜索、安装、更新与 Eject 二次改造

### 5.1 两源搜索策略（无中央 `registry.json`）

`npm run plugin:search <关键词>` 并行查询两个来源，结果合并展示并清晰标注来源徽标：

1. **官方仓 `WideLee/qqbot-expert`（来源标记：`[官方]`）**
   - 先读本地内置/缓存列表；联网时拉取 GitHub Contents API `WideLee/qqbot-expert/contents/modules`（或仓内每个官方插件的 `qqbot-plugin.json`），零人工维护第二份索引。
   - 用户可直接用短名安装，如 `npm run plugin:add group-summary`。
2. **GitHub 全网社区插件（来源标记：`[社区第三方]`）**
   - 调用 GitHub Search API：
     `GET https://api.github.com/search/repositories?q=topic:qqbot-expert-plugin+<关键词>&sort=stars&order=desc&per_page=20`
   - 展示：**仓库名、简介、作者、Star 数、最近更新时间、License、仓库链接**，并显式提醒“未经过中央人工审核，安装前将自动执行安全扫描”。
   - **配额与代理兼容**：匿名可用（10 次/分钟搜索配额）；若本机已安装并登录 `gh` CLI，脚本自动通过 `gh auth token` 注入请求头（提升至 30 次/分钟），且遵守 `HTTPS_PROXY` / `ALL_PROXY`；断网时优雅降级为仅返回本地与内置结果。
   - 对搜索结果按需拉取目标仓根目录 `qqbot-plugin.json` 做预检（不含清单的仓库标记为“缺少清单”并沉底或过滤）。

### 5.2 完整 CLI 命令规范

所有脚本保持**零第三方依赖**（仅 Node >= 22.5 内置模块），统一放入 `skills/qqbot-dev/scripts/plugin-cli.mjs` 并随 `init-project.mjs` 同步到新项目的 `scripts/qqbot/`：

| 命令 | 说明 |
|---|---|
| `npm run plugin:search [关键词]` | 搜索官方仓插件 + GitHub `topic:qqbot-expert-plugin` 社区插件（支持 `--official` / `--community` / `--json`） |
| `npm run plugin:add <spec>` | 支持：官方短名（`group-summary`）、`owner/repo`、`owner/repo@tag-or-sha`、`owner/repo/subpath[@ref]`、GitHub URL、本地目录 `./path`（支持 `--yes` 跳过确认、`--dry-run` 仅预检、`--skip-e2e` 仅限开发者调试） |
| `npm run plugin:list` | 列出所有内置 / 托管 / 本地自有插件及其版本、来源、启用状态与健康状态 |
| `npm run plugin:enable <id>` / `plugin:disable <id>` | 启用或停用插件（实时写入 `module_kv`） |
| `npm run plugin:update [id]` | 检查托管插件（`local/plugins/*`）是否有新 release/commit，走与 `add` 相同的扫描 + E2E 门禁，失败回滚 |
| `npm run plugin:remove <id>` | 卸载托管插件并从锁文件移除（默认保留该插件在 SQLite 中的历史数据，加 `--purge-data` 才清理） |
| `npm run plugin:eject <id>` | 将托管插件迁入 `modules/<id>/` 变为自有源码，锁文件标记 `ejected: true` 并记录上游基线 commit |
| `npm run plugin:scaffold <id>` | 在 `modules/<id>/` 一键生成符合 `qqbot-plugin.json` 规范的最小可运行插件骨架（含 E2E 与 WebUI 页） |

> **下载实现**：复用 `init-project.mjs` 的零依赖方式，用 Node 原生 `fetch` 下载 GitHub tarball（`https://codeload.github.com/<owner>/<repo>/tar.gz/<ref>`）解压（macOS/Linux `tar` + Windows 兼容），不强依赖用户本机安装 `git`。

### 5.3 安装与 Eject 生命周期时序

```mermaid
sequenceDiagram
  autonumber
  actor User as 用户
  participant Agent as AI Agent / CLI
  participant GH as GitHub (官方仓 / 社区仓)
  participant Scan as 静态安全扫描器
  participant Core as Starter (Build + E2E)

  User->>Agent: "帮我装一个行情插件"
  Agent->>GH: plugin:search 行情 (官方 + topic:qqbot-expert-plugin)
  GH-->>Agent: 候选插件列表（含来源、Star、更新时间）
  Agent->>User: 展示候选 + 权限摘要选择题（装现成 / 装完Eject / 从零做）
  User-->>Agent: 选择安装某插件
  Agent->>GH: 下载 archive tarball 至临时目录
  Agent->>Scan: 校验 qqbot-plugin.json + 兼容版本 + 安全扫描
  Scan-->>Agent: 风险报告（密钥白名单 / 依赖 / 敏感词）
  Agent->>User: 用大白话确认来源与权限
  User-->>Agent: 确认安装
  Agent->>Core: 落盘 local/plugins/<id> + npm install --ignore-scripts
  Agent->>Core: 自动构建 + 运行插件 E2E 测试
  alt 验证通过
    Core-->>Agent: 写入 local/plugins.lock.json，热重启生效
    Agent-->>User: 安装成功，附上体验方式与后台入口
  else 验证失败
    Core-->>Agent: 自动回滚删除临时安装目录并恢复原 lockfile
    Agent-->>User: 清晰说明失败原因，原机器人不受影响
  end

  opt 用户想二次魔改
    User->>Agent: "帮我给这个插件加个预警按钮"
    Agent->>Core: plugin:eject <id> → 复制至 modules/<id>
    Core-->>Agent: lockfile 标记 ejected: true（防双份加载）
    Agent->>Core: 修改 modules/<id> + 跑通 E2E 验证
    Agent-->>User: 改造完成（升级底座时自动保留）
  end
```

### 5.4 锁文件 `local/plugins.lock.json` 结构示例

```json
{
  "schemaVersion": 1,
  "plugins": {
    "group-summary": {
      "source": "official",
      "repo": "WideLee/qqbot-expert",
      "subpath": "modules/group-summary",
      "ref": "v0.1.4",
      "resolvedCommit": "1afffa2...",
      "integrity": "sha256-...",
      "version": "0.1.0",
      "installedAt": "2026-12-30T09:00:00.000Z",
      "ejected": false
    },
    "stock-quote": {
      "source": "community",
      "repo": "example-user/qqbot-plugin-stock",
      "subpath": "",
      "ref": "v1.2.0",
      "resolvedCommit": "a8c910f...",
      "integrity": "sha256-...",
      "version": "1.2.0",
      "installedAt": "2026-12-30T09:10:00.000Z",
      "ejected": true,
      "ejectedAt": "2026-12-30T09:20:00.000Z",
      "ejectedTo": "modules/stock-quote"
    }
  }
}
```

---

## 6. 无中央审核下的安全模型与故障隔离

没有中央人工审核时，必须依靠**技术边界 + 透明确认 + 事后回滚**三层防线：

### 6.1 运行时密钥命名空间隔离（`ScopedSecretStore`）

当前 [secrets.ts](../packages/starter/server/secrets.ts) 的 `FileSecretStore` 对所有模块共享全部键，必须新增 `ScopedSecretStore` 包装器：

```ts
const CORE_PROTECTED_SECRETS = new Set([
  'qqbot_app_secret',
  'admin_session_secret',
  'admin_password_hash',
  'admin_access_token',
]);

export function createScopedSecretStore(
  backing: SecretStore,
  pluginId: string,
  declaredKeys: string[],
): SecretStore {
  const allowed = new Set(
    declaredKeys.filter((k) => !CORE_PROTECTED_SECRETS.has(k.toLowerCase())),
  );
  // getSecret / setSecret / deleteSecret / listMaskedSecrets 均严格校验 allowed.has(key)
  // 越权访问直接抛出明确错误并记录 security 事件（不泄露存在性或值）
}
```

- **强制规则**：任何 `qqbot-plugin.json` 若在 `secrets` 中声明了内核保留键（如 `qqbot_app_secret`），Loader 直接拒绝加载并在安装预检阶段报错阻断；
- **环境变量隔离**：`FileSecretStore.getSecret` 仅在键通过 `ScopedSecretStore` 校验后才允许读取对应 `QQBOT_SECRET_*` 环境变量。

### 6.2 安装前静态安全扫描（配合 Agent 快审）

`plugin:add` 在落盘前自动扫描临时解压目录，命中高危项默认**阻断或强制二次显式确认**：

| 检查项 | 级别 | 触发规则示例 |
|---|---|---|
| 声明内核保留密钥 | **阻断** | `secrets` 包含 `qqbot_app_secret`、`admin_password_hash`、`admin_session_secret` |
| 生命周期安装脚本 | **阻断**（默认禁用） | `package.json` 含 `preinstall` / `install` / `postinstall`；依赖安装强制 `--ignore-scripts` |
| 越权读取敏感路径 | **高危警告** | 源码引用 `secrets.json`、`qqbot.db`、`local/`、`process.env`（除声明范围）、`~/.ssh` |
| 动态代码执行 / Shell | **高危警告** | `child_process`（`exec`/`spawn`）、`eval(`、`new Function(`、混淆超长单行 base64 |
| 未声明的外部域名 | **提示** | 提取硬编码 `http(s)://` 域名供用户与 Agent 快速审阅 |
| 路径穿越校验 | **阻断** | tarball 解压条目包含 `..` 或绝对路径，直接拒绝解压 |

#### 可配置安装门禁（Install Gates，预留扩展）

除了默认内置的阻断项，CLI 与 Agent 在安装第三方插件前**预留可插拔门禁钩子**，展示新增 npm 依赖与权限报告后，主动询问用户是否开启/试用增强门禁（可通过 `--gates` 或配置文件持久化）：

- `dep-review`（默认开启）：列出新增外部 npm 依赖与来源，交由用户/Agent 审阅后再安装；
- `ignore-scripts`（默认开启）：强制 `npm install --ignore-scripts`，阻止生命周期脚本执行；
- `e2e-sandbox`（默认开启，可按需放宽）：在临时无头仿真器中跑通插件自带 E2E，失败自动回滚；
- `strict-audit`（可选增强）：严格拦截未在 `permissions` 声明的外网域名、动态执行与敏感路径访问。

> 注：面向小白用户时，默认安静跑完基础门禁；命中外部依赖或风险提示时再用大白话询问“检测到这个插件要装 X 个额外组件 / 需要联网访问 xxx，是否继续安装并跑一遍本地安全检查？”。

### 6.3 运行时故障隔离与可观测性

- 所有插件生命周期钩子（`setup`、`beforeEvent`、`onEvent`、`afterSend`、`schedules[].run`、路由 `handler`）统一由 `BotRuntime` 包裹 `try/catch` + 异常计数；
- 单个插件连续崩溃（如 1 分钟内抛错 ≥ 10 次）可选触发**自动降级暂停**并记录 `plugin.error` 事件，不影响其他插件、QQ 连接与管理员控制台登录；
- WebUI 前端对每个插件页面与 Slot Widget 包裹 React `ErrorBoundary`，单一组件渲染异常仅在局部展示降级卡片，不白屏。

---

## 7. WebUI 插件中心与管理端内置系统插件演进

### 7.1 现有管理端页面的内置系统插件映射（Phase 3）

| 现有页面 | 迁移后插件 ID | `kind` | 默认状态 | 可被社区替换/扩展的部分 |
|---|---|---|---|---|
| [builtin-analytics](../packages/starter/plugins/builtin-analytics/src/ui/entry.tsx) | `builtin-analytics` | `system` | 启用 | 统计维度、`analytics-widget` 卡片、导出格式（CSV/飞书） |
| [builtin-conversations](../packages/starter/plugins/builtin-conversations/src/ui/entry.tsx) | `builtin-conversations` | `system` | 启用 | `message-renderer` 消息气泡渲染器（卡片/海报/音频）、测试对话栏 |
| [builtin-events](../packages/starter/plugins/builtin-events/src/ui/entry.tsx) | `builtin-events` | `system` | 启用 | 异常告警推送（飞书/钉钉/邮件）、日志归档导出 |
| [builtin-schedules](../packages/starter/plugins/builtin-schedules/src/ui/entry.tsx) | `builtin-schedules` | `system` | 启用 | Cron 表达式调度、执行历史与失败重试 |
| [OverviewPage.tsx](../packages/starter/web/pages/OverviewPage.tsx) | 保留在 Shell 核心 | — | 必选 | 开放 `overview-widget` 槽位承接各插件指标卡 |
| [SettingsPage.tsx](../packages/starter/web/pages/SettingsPage.tsx) | 保留在 Shell 核心 | — | 必选 | 开放 `settings-tab` 槽位承接插件专属设置 |

### 7.2 「模块中心」升级为「插件中心」（复用现有视觉规范）

在现有 [ModulesPage.tsx](../packages/starter/web/pages/ModulesPage.tsx) 基础上用 `AppPillTabs` 分为两个简洁标签（严守 `--ds-*` 令牌与零教学原则）：

1. **已安装**：分组展示「功能与玩法插件」「中间件与能力」「内置系统插件」；显示来源徽标（`内置` / `官方` / `社区` / `本地源码`）、健康状态、启停开关、管理页跳转、以及 `Eject 改造` / `更新` / `卸载` 入口（高危操作提醒可交由 Agent 对话完成，避免用户手误）。
2. **发现插件**：内置搜索框调 `/api/plugins/search`（官方仓 + GitHub `topic:qqbot-expert-plugin`），卡片展示简介、Star、作者、所需权限与来源标识；并保留一个「从 GitHub 地址安装」入口（仅在本地 `127.0.0.1` 或管理员登录态下开放，云端默认关闭以免公网滥用安装接口）。

---

## 8. Agent Skill 融合设计

将插件能力无缝融入现有 Skill 体系（不增加普通用户的认知负担）：

### 8.1 `skills/qqbot-dev/SKILL.md` 新增两条规则

1. **阶段 1「复用优先」选择题**：完成轻量 Grill-Me 需求对焦后、进入编码前，Agent 顺手执行 `npm run plugin:search -- <关键词> --json`。若找到高匹配插件，用大白话给用户一道选择题：
   > *“找到一个现成插件『XXX』（来自官方 / 社区作者 xxx，Star N）：*
   > *A. 直接装现成的，马上就能用（推荐）*
   > *B. 装完顺手按你的想法二次改造（Eject）*
   > *C. 不用现成的，完全从零按你的方案定制开发”*
2. **第三方插件安全红线**：
   - 装社区第三方插件前必须先展示来源、权限摘要与安全扫描结果，经用户明确确认后才落盘；
   - 严禁绕过 `plugin:add` 的 `--ignore-scripts` 或替插件声明内核保留密钥。

### 8.2 新增参考文档 `skills/qqbot-dev/references/plugin-ecosystem.md`

- `plugin:search / add / list / update / remove / eject / scaffold` 命令速查与排障；
- `qqbot-plugin.json` 字段与安全扫描规则说明；
- **插件发布指南**：如何在自己的 GitHub 仓库放置 `qqbot-plugin.json`、打上 Topic **`qqbot-expert-plugin`**、附上无头 E2E 测试，即可无需任何审核立刻被全网 QQBotExpert 用户搜到；
- 同步在 `init-project.mjs` 与 `upgrade-base.mjs` 中接好 `plugin:*` npm scripts 与离线模板。

---

## 9. 分期实施路线图与待拍板开放问题

### 9.1 分期实施计划

| 阶段 | 核心交付 | 关键改动文件 | 验收标准 |
|---|---|---|---|
| **Phase 1：插件微内核与安全底座** | `qqbot-plugin.json` 清单规范 + JSON Schema；`ScopedSecretStore` 严格白名单隔离；`beforeEvent` / `afterSend` / `services` 扩展钩子；后端动态 `plugin-loader.ts`；前端 `virtual:qqbot-plugins` Vite 虚拟模块；泛型化构建脚本；移除 `runtime.ts:229` 的 `group_summary_llm_api_key` 硬编码；`group-summary` 迁为首个标准清单插件 | `server/{types,secrets,runtime,plugin-loader,main,cli-e2e}.ts`、`web/vite.config.ts`、`web/App.tsx`、`modules/group-summary/qqbot-plugin.json`、`scripts/build-plugins.mjs` | 零手动改 `main.ts`/`registry.tsx` 即可加载新插件；单测验证越权读 `qqbot_app_secret` 必抛错；全量 `verify-project.mjs` 绿灯 |
| **Phase 2：去中心化 CLI、WebUI 插件中心与 Skill** | `plugin-cli.mjs`（`search` / `add` / `list` / `update` / `remove` / `eject` / `scaffold`）；静态安全扫描 + `--ignore-scripts` + 失败回滚；`local/plugins.lock.json`；WebUI 升级插件中心页（含搜索与来源徽标）；`SKILL.md` + `references/plugin-ecosystem.md` + `init-project.mjs` 同步 | `skills/qqbot-dev/scripts/plugin-cli.mjs`、`server/index.ts`、`web/pages/ModulesPage.tsx`、`skills/qqbot-dev/SKILL.md`、`skills/qqbot-dev/references/plugin-ecosystem.md` | Mock/离线环境下 E2E 跑通本地目录安装 → E2E 门禁 → `eject` 至 `modules/` → 冲突覆盖 → `remove`；恶意清单/保留密钥/postinstall 被正确阻断 |
| **Phase 3：管理端系统插件化与槽位开放** | 拆分 `builtin-analytics`、`builtin-conversations`、`builtin-events`、`builtin-schedules` 为内置系统插件；落地 `overview-widget`、`analytics-widget`、`message-renderer`、`settings-tab` 槽位与 React `ErrorBoundary` | `packages/starter/plugins/builtin-*/src/ui/entry.tsx`、`web/pages/{Overview,Settings}Page.tsx`、`web/components/PluginSlotsContext.tsx` | 停用任意系统插件后侧边栏自动隐藏、其他功能与登录不受影响；示例自定义 `message-renderer` 与 `overview-widget` 正常工作 |

### 9.2 已确认架构决策（ADR 决议）

以下 4 项核心决策已评审确认，作为 Phase 1–3 实施基线：

1. **官方精选玩法插件目录 → 保留 `modules/`**
   - 官方精选插件（如 `modules/group-summary`）继续放在本仓库 `modules/` 目录，路径直观且零迁移成本；初始化干净底座时仍保持空业务，用户可通过 `npm run plugin:add <官方短名>` 按需安装。
2. **第三方插件 npm 依赖与安全门禁 → 审阅放行 + 预留可配置门禁**
   - 允许社区插件声明外部 npm 依赖，安装前向用户展示依赖清单与扫描报告供审阅；默认启用 `--ignore-scripts` 与无头 E2E 试跑门禁，并预留可插拔门禁钩子（`dep-review` / `ignore-scripts` / `e2e-sandbox` / `strict-audit`），安装前可按需询问用户是否试用或收紧门禁。
3. **CloudRun 正式上云插件策略 → 上云前须先 `plugin:eject` 迁入 `modules/`**
   - 生产 Docker 镜像仅打包 `packages/` 与 `modules/`，**整个 `local/` 目录（含 `local/plugins/`、`local/secrets.json`、`local/qqbot.db`）100% 永不进镜像与 Git**；本地体验完毕准备正式上云时，由 `plugin:eject` 将插件固化到 `modules/`，保证线上构建完全确定、可审计、零敏感泄露。
4. **内置系统插件停用护栏 → 4 个系统插件均可停用，必备底座留内核**
   - 统计、会话、事件流、定时中心 4 个内置系统插件均可按需停用或替换；QQ 连接与传输、管理员鉴权与登录、插件中心、`npm run doctor` 诊断接口等必备基础能力留在微内核中不可停用，确保后台永远可用、不会被锁死。

### 9.3 后续演进更新（Phase 3 落地决议）

1. **命名统一为 `plugins/`**：移除主仓 `modules/` 目录，统一为三层优先级：`plugins/<id>/`（自有源码/已 Eject）> `local/plugins/<id>/`（托管安装）> `packages/starter/plugins/<id>/`（内置系统插件）；老项目中的 `modules/<id>/` 仍保持静默只读兼容与升级保留。
2. **两层插件元数据规范与双 Topic 发现**：多插件仓库根目录使用可选的 **`registry.json`** 作为发现加速索引层（官方仓 `WideLee/qqbot-expert-plugins` 与社区 Topic **`qqbot-expert-registry`** 仓库，搜索时自动展开并按 `repo + subpath` 去重）；每个插件根目录使用 **`qqbot-plugin.json`** 作为运行时加载与安全审计的权威依据（社区单插件仓使用 Topic **`qqbot-expert-plugin`**）。
3. **官方插件独立仓库**：`group-summary` 等官方精选插件已迁出至独立仓库 [`WideLee/qqbot-expert-plugins`](https://github.com/WideLee/qqbot-expert-plugins) 迭代；主仓仅保留微内核与 4 个自带 `qqbot-plugin.json` 的内置系统插件（支持 `plugin:eject` 覆盖魔改）。
4. **生命周期重启边界**：启用/停用开关实时生效无需重启；新增安装、更新、卸载与 Eject 需重启服务（`npm run bot:restart -w @qqbot/starter`）生效。
