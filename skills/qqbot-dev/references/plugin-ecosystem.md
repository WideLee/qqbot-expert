# 插件生态、两层元数据、去中心化发现与 Eject 二次改造指南

QQBotExpert 采用**极简微内核 + 统一 `qqbot-plugin.json` 协议 + 两源去中心化生态**。

## 1. 两层插件元数据规范（重要：分清仓库索引与插件清单）

| 层级 | 文件名与位置 | 职责 | 权威性 |
|---|---|---|---|
| **Layer 1：仓库索引层** | **`registry.json`**<br>位于多插件仓库根目录（如 `WideLee/qqbot-expert-plugins/registry.json`，也支持任意社区合集仓） | 列出该仓库收录的所有插件目录、名称、简介、版本、标签与指令摘要；`plugin:search` **优先读取它**（1 次请求拿全量列表，避免触发 GitHub 匿名限流） | **发现加速层**（不替代安全审计） |
| **Layer 2：单插件清单层** | **`qqbot-plugin.json`**<br>位于每个具体插件目录根部（`plugins/<id>/`、`local/plugins/<id>/`、`packages/starter/plugins/<id>/`） | 声明单个插件自身的 `entry`、`kind`、`priority`、`uiSlots`、`capabilities`、`commands`、`buttonPrefix`、`helpSummary`、`secrets` 与 `permissions` | **运行与审计权威依据**（加载器、Vite 虚拟模块与 `plugin:audit` 以它和实扫源码为准） |

## 2. 两源发现机制与双 Topic 规范（零中央审核服务器）

| 来源 | 标志 | 说明 |
|---|---|---|
| 官方插件仓库 | `[官方]` | 独立仓库 [`WideLee/qqbot-expert-plugins`](https://github.com/WideLee/qqbot-expert-plugins)（优先直读根目录 `registry.json`，失败回退扫 `plugins/`），支持短名直装 |
| 社区单插件仓 | `[社区第三方]` | 打上 GitHub Topic **`qqbot-expert-plugin`** 且根目录含 `qqbot-plugin.json` 的公开仓库 |
| 社区多插件合集仓 | `[社区第三方]` | 打上 GitHub Topic **`qqbot-expert-registry`** 且根目录含 `registry.json` 的公开仓库（搜索自动展开子插件，并按 `repo + subpath` 去重；官方仓不重复出现） |

- **匿名可用**：无需登录即可搜索官方与社区插件；本机若登录 `gh` CLI，会自动注入 token 提升 GitHub Search API 配额。
- **内置系统插件（标准清单化）**：数据统计（`builtin-analytics`）、会话管理（`builtin-conversations`）、事件与追踪（`builtin-events`）、定时任务（`builtin-schedules`）均位于 `packages/starter/plugins/builtin-*/` 并自带标准 `qqbot-plugin.json`，支持开关隐藏，也支持 `plugin:eject` 迁入 `plugins/` 魔改覆盖。
- **微内核保留项**：QQ 连接、管理员鉴权、插件中心、`StorageAdapter` 与 `npm run doctor` 诊断接口留在内核不可停用。

## 3. 是否需要重启服务（启停 vs 安装/更新/卸载/Eject）

- **启用 / 停用开关：实时生效，无需重启**（后端每次派发事件、路由和定时任务前实时读取开关状态，前端立即刷新侧边栏）。
- **新增安装（`plugin:add`）/ 更新 / 卸载 / Eject：需要重启服务**（`npm run bot:restart -w @qqbot/starter`）并刷新浏览器——后端 ESM 插件在启动时一次性 `import()`，前端 UI 槽位在安装后自动触发 `build:web` 编译打包。

## 4. 插件管理 CLI 速查

```bash
# 搜索官方仓库（读 registry.json）+ 社区单插件（topic:qqbot-expert-plugin）与合集仓（topic:qqbot-expert-registry）
npm run plugin:search -- [关键词] --json

# 仅执行安全扫描与权限体检（不落盘）
npm run plugin:audit <本地路径 | owner/repo[@ref]>

# 安装插件（支持官方短名 / owner/repo[@ref][/subpath] / GitHub URL / 本地路径）
npm run plugin:add group-summary
npm run plugin:add owner/qqbot-plugin-foo@v1.0.0
npm run plugin:add ./my-local-plugin

# 常用管理（enable/disable 实时生效；其余操作后需重启服务）
npm run plugin:list
npm run plugin:enable <id>
npm run plugin:disable <id>
npm run plugin:update [id]
npm run plugin:remove -- <id> [--purge-data]

# 将托管插件（local/plugins/<id>/）或内置系统插件（packages/starter/plugins/<id>/）迁入自有源码 plugins/<id>/
npm run plugin:eject <id>

# 一键生成符合 qqbot-plugin.json 规范的最小插件骨架（落盘 plugins/<id>/）
npm run plugin:scaffold -- <id> [--kind feature|middleware|provider|system]
```

## 5. 三层统一目录优先级与 Eject 工作流

1. **`plugins/<id>/`**（最高优先级，自有源码 / 已 Eject；进 Git、`upgrade:base` 与 CloudRun 镜像均保留）
   - *(静默兼容：老项目若仍存在 `modules/<id>/`，优先级介于 `plugins/` 与 `local/plugins/` 之间，且 `upgrade:base` 会保留)*
2. **`local/plugins/<id>/`**（托管安装的官方/社区插件，版本锁在 `local/plugins.lock.json`；**永不进 Git 与 Docker 镜像**）
3. **`packages/starter/plugins/<id>/`**（底座内置系统插件，默认兜底；可被上层同名插件覆盖或 Eject 魔改）

- **正式上云前必做 Eject**：CloudRun 生产 `Dockerfile` 只打包 `packages/` 与 `plugins/`，整个 `local/`（包含 `<root>/local/plugins/` 以及运行时数据 `packages/starter/local/secrets.json`、`packages/starter/local/qqbot.db`）100% 永不进镜像与 Git。上线前执行 `npm run plugin:eject <id>` 固化到 `plugins/<id>/`。

## 6. 安全边界与可配置安装门禁（Install Gates）

- **密钥隔离（`ScopedSecretStore`）**：插件仅能读写自身 `qqbot-plugin.json` `secrets` 白名单中声明的键；内核硬阻断 `qqbot_app_secret`、`admin_session_secret`、`admin_password_hash`、`admin_access_token`。
- **可配置门禁**（通过 `--gates=dep-review,ignore-scripts,e2e-sandbox,strict-audit` 指定）：
  - `dep-review`（默认开）：列出新增外部 npm 依赖供用户/Agent 审阅；
  - `ignore-scripts`（默认开）：阻断 `preinstall`/`install`/`postinstall`/`prepare` 并强制 `npm install --ignore-scripts`；
  - `e2e-sandbox`（默认开）：安装后自动跑无头 E2E 验证，失败自动回滚（测试在 `entry.server` 的 `setup()` 中返回 `e2eSuite`）；
  - `strict-audit`（可选增强）：严格拦截未声明外网域名、`process.env` 读取、动态代码执行与 `child_process`。
- **Agent 对话礼仪**：安装社区第三方插件前，先用大白话向用户说明来源、外部依赖与权限摘要，经确认后再落盘。

## 7. 可移植插件规范 & 发布插件

1. **UI 导入使用宿主别名**：统一从 **`@/components/index`** 导入 `AppCard`、`TopBar`、`AppButton`、`usePluginSlots` 等组件；图标统一从 `lucide-react` 导入。
2. **独立自包含 `tsconfig.json`**：不要写相对路径 `"extends": "../../tsconfig.base.json"`（建议省略 `declaration: true` 避免 TS4023）。
3. **前端槽位与图标白名单**：`uiSlots` 支持 `nav`、`overview-widget`、`analytics-widget`、`message-renderer`、`settings-tab` 5 类槽位；`slot.icon` 内置 16 个 Lucide 图标（其余回退 `Puzzle`）。
4. **指令/按钮声明与统一兜底帮助**：可在 `qqbot-plugin.json` 声明 `commands`、`buttonPrefix`（推荐 `<pluginId>:`）和 `helpSummary`；单聊与群 `@机器人` 无人响应时由内核聚合回复帮助。
5. **发布到 GitHub 社区（双 Topic 规则）**：
   - **单插件仓库**：根目录放 `qqbot-plugin.json` 并添加 GitHub Topic **`qqbot-expert-plugin`**；
   - **多插件合集仓库**：根目录放 `registry.json`（子插件放在 `plugins/<id>/qqbot-plugin.json`），并添加 GitHub Topic **`qqbot-expert-registry`**。

## 8. 最小 `qqbot-plugin.json` 示例

```json
{
  "id": "expense-inbox",
  "name": "个人记账与灵感箱",
  "version": "0.1.0",
  "kind": "feature",
  "description": "私聊发「午饭 25」记账，发任意文字存灵感。",
  "entry": {
    "server": "./dist/index.js",
    "web": "./src/ui/entry.tsx",
    "e2e": "./dist/e2e.js"
  },
  "uiSlots": [
    { "slot": "nav", "path": "/plugins/expense-inbox", "label": "记账与灵感", "icon": "Wallet", "group": "plugins" }
  ],
  "capabilities": { "required": ["C2C_MESSAGE_CREATE"], "optional": [] },
  "commands": [
    { "command": "账单", "desc": "查看本月支出汇总", "example": "账单", "scope": "c2c" }
  ],
  "buttonPrefix": "expense-inbox:",
  "helpSummary": "个人记账与灵感箱（发「午饭 25」记账）",
  "secrets": [],
  "permissions": { "fsWrite": false, "networkOutbound": false, "coreApi": ["storage.module"] }
}
```
