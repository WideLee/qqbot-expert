# 插件生态、去中心化发现与 Eject 二次改造指南

QQBotExpert 采用**极简微内核 + 统一插件协议 + 两源去中心化生态**：无需中心化插件审核服务器，也无需手改内核文件。

## 1. 两源发现机制（零中央索引）

| 来源 | 标志 | 说明 |
|---|---|---|
| 官方插件 | `[官方]` | 直接存放在 `WideLee/qqbot-expert` 仓库的 `modules/` 目录（如 `group-summary`），支持短名直装 |
| 社区插件 | `[社区第三方]` | 任意打上 GitHub Topic **`qqbot-expert-plugin`** 且含 `qqbot-plugin.json` 的公开仓库，或任意 Git URL / 本地路径 |

- **匿名可用**：无需登录即可搜索官方与社区插件；本机若登录 `gh` CLI，会自动注入 token 提升 GitHub Search API 配额。
- **内置系统插件**：数据统计（`builtin-analytics`）、会话管理（`builtin-conversations`）、事件与追踪（`builtin-events`）、定时任务（`builtin-schedules`）均可在「插件中心」按需停用；QQ 连接、管理员鉴权、插件中心与 `npm run doctor` 诊断接口留在内核不可停用。

## 2. 插件管理 CLI 速查

```bash
# 搜索官方 + GitHub topic:qqbot-expert-plugin 社区插件
npm run plugin:search [关键词] --json

# 仅执行安全扫描与权限体检（不落盘）
npm run plugin:audit <本地路径 | owner/repo[@ref]>

# 安装插件（支持官方短名 / owner/repo[@ref][/subpath] / GitHub URL / 本地路径）
npm run plugin:add group-summary
npm run plugin:add owner/qqbot-plugin-foo@v1.0.0
npm run plugin:add ./my-local-plugin

# 常用管理
npm run plugin:list
npm run plugin:enable <id>
npm run plugin:disable <id>
npm run plugin:update [id]
npm run plugin:remove <id> [--purge-data]

# 将托管插件迁入自有源码 modules/<id>/ 进行二次魔改或准备正式上云
npm run plugin:eject <id>

# 一键生成符合 qqbot-plugin.json 规范的最小插件骨架（免手改 main.ts / registry.tsx）
npm run plugin:scaffold <id> [--kind feature|middleware|provider|system]
```

## 3. 目录优先级与 Eject 工作流

1. `modules/<id>/`（最高优先级，自有源码 / 已 Eject，`upgrade:base` 与 CloudRun 镜像均保留）
2. `local/plugins/<id>/`（托管安装的外部插件，版本锁在 `local/plugins.lock.json`）
3. `packages/starter/plugins/<id>/`（未来内置扩展目录）

- **正式上云前必做 Eject**：CloudRun 生产 `Dockerfile` 只打包 `packages/` 与 `modules/`，整个 `local/`（含 `local/plugins/`、`local/secrets.json`、`local/qqbot.db`）100% 永不进镜像与 Git。上线前执行 `npm run plugin:eject <id>` 固化到 `modules/<id>/`。

## 4. 安全边界与可配置安装门禁（Install Gates）

- **密钥隔离（`ScopedSecretStore`）**：插件仅能读写自身 `qqbot-plugin.json` `secrets` 白名单中声明的键；内核硬阻断 `qqbot_app_secret`、`admin_session_secret`、`admin_password_hash`、`admin_access_token`。
- **可配置门禁**（通过 `--gates=dep-review,ignore-scripts,e2e-sandbox,strict-audit` 指定）：
  - `dep-review`（默认开）：列出新增外部 npm 依赖供用户/Agent 审阅；
  - `ignore-scripts`（默认开）：阻断 `preinstall`/`install`/`postinstall`/`prepare` 并强制 `npm install --ignore-scripts`；
  - `e2e-sandbox`（默认开）：安装后自动跑无头 E2E 验证，失败自动回滚；
  - `strict-audit`（可选增强）：严格拦截未声明外网域名、动态代码执行（`eval`/`new Function`）与 `child_process`。
- **Agent 对话礼仪**：安装社区第三方插件前，先用大白话向用户说明来源、外部依赖与权限摘要，经确认后再落盘。

## 5. 如何发布自己的社区插件

1. 新建公开 GitHub 仓库（如 `qqbot-plugin-<name>`），运行 `npm run plugin:scaffold <id>` 参考结构；
2. 根目录放置 `qqbot-plugin.json`（声明 `id`、`name`、`version`、`kind`、`entry`、`uiSlots`、`capabilities`、`secrets`、`permissions`）并附上无头 `src/e2e.ts`；
3. 在 GitHub 仓库 Settings → Topics 添加 **`qqbot-expert-plugin`**；
4. 无需提 PR 或等待人工审核，全球用户即可通过 `npm run plugin:search` 与插件中心搜到并安装。

## 6. 最小 `qqbot-plugin.json` 示例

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
    { "slot": "nav", "path": "/modules/expense-inbox", "label": "记账与灵感", "icon": "Wallet", "group": "modules" }
  ],
  "capabilities": { "required": ["C2C_MESSAGE_CREATE"], "optional": [] },
  "secrets": [],
  "permissions": { "fsWrite": false, "networkOutbound": false, "coreApi": ["storage.module"] }
}
```
