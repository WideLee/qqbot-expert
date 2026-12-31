# 腾讯云开发（CloudBase）上云与 Webhook 回填指引

仅当用户明确提出“电脑关机也想让机器人 7×24 小时在线”或“要给更多人稳定使用”时，按本流程带用户从本地迁移到 **CloudBase CloudRun（云托管）**。

> 对用户的解释口径：**「不用自己买服务器、配 Nginx 或申请 SSL 证书。腾讯云开发会给一个自带 HTTPS 的公网地址，把机器人代码和后台一起放上去就能全天在线。」**

---

## 本地 → 云端的核心变化
- **运行模式**：从本地 `WebSocket` 切换为云端 `Webhook`（`BOT_TRANSPORT=webhook`）。自带公网 HTTPS + SSL，无需手动保活长连接。
  - 若因特殊原因强行在云端保留 WebSocket，必须设置 `minInstances >= 1` 防止自动缩容断连。
- **容器托管**：单容器同时托管 Node.js 后端与构建后的 React WebUI，监听 `process.env.PORT`（默认 `8080`）。
- **持久化存储（重要现状）**：容器磁盘非持久化，**切勿在生产云端依赖本地 SQLite**。当前仓库中的 `packages/starter/server/storage/cloudbase-pg.ts` 与 `media.ts` 的 `createCloudBaseCosMediaStore` 为**扩展接口占位（尚未接入 `BotRuntime`）**；正式上云持久化前，需先安装 `pg` / COS SDK、实现真实适配器并在 `BotRuntime` 按 `STORAGE_DRIVER` / `MEDIA_DRIVER` 切换。

---

## 第 0 步：注册账号与实名认证（用户前置）

1. 打开控制台：`https://tcb.cloud.tencent.com/dev`，使用微信或 QQ 扫码登录即可注册腾讯云账号。
2. **必须完成实名认证**：未实名认证时创建环境会失败，且报错往往不明显（只在控制台角落有小字提示）。
3. **套餐选择**：
   - 初期测试可选「免费体验版」；长期 7×24 小时稳定运行建议「个人版 / 标准版」。
   - 注意：免费体验版资源点耗尽后无法单买资源包或开按量付费，只能升级套餐；新建环境默认支持 **PostgreSQL + 对象存储 COS + AI+**。

---

## 第 1 步：CloudBase 能力准备、授权登录与绑定环境（严禁手填 SecretId / SecretKey）

本指引**完全自包含**：即使当前环境没有安装任何 CloudBase 技能包，也能直接用下方 `tcb` CLI 完成登录与部署，不需要卡住等重启。

### 可选：加载官方 CloudBase 技能与 MCP（需要操作数据库/COS/域名/日志时推荐）
- 官方 CloudBase Skills：`npx skills add tencentcloudbase/cloudbase-skills`
- 官方完整插件（Skills + MCP）：`npx plugins add TencentCloudBase/cloudbase-plugin -y --scope user`
- 官方 MCP 配置（写入 IDE MCP 或 `config/mcporter.json`，**无需硬编码密钥**）：
  ```json
  {
    "mcpServers": {
      "cloudbase": {
        "command": "npx",
        "args": ["@cloudbase/cloudbase-mcp@latest"],
        "description": "CloudBase MCP"
      }
    }
  }
  ```
- 官方文档：`https://docs.cloudbase.net/ai/cloudbase-ai-toolkit/`
- 错误码查询：`https://docs.cloudbase.net/error-code/basic`

### 执行路径（按当前会话可用工具自动选择，不要卡住等重启）

#### 路径 A：当前会话已挂载 CloudBase MCP（优先）
1. 发起扫码设备码授权：`auth(action="start_auth", authMode="device")` → 把授权链接/设备码发给用户扫码确认；
2. 查看现有环境：`queryEnv(action="list")`（若用户只说了环境别名，先解析出完整 `EnvId`）；
3. 绑定目标环境：`auth(action="set_env", envId="<完整envId>")`。

#### 路径 B：未挂载 MCP，但已装 `mcporter`
- 将上方 `@cloudbase/cloudbase-mcp@latest` 配置写入 `config/mcporter.json` 留给下次会话；**本次会话**可直接执行 `npx mcporter call cloudbase.auth action=start_auth authMode=device --output json` 或直接走路径 C。

#### 路径 C：`tcb` CLI 回退（首次会话最稳，无需装插件）
1. 检查/安装：`tcb --version`（未安装则 `npm i -g @cloudbase/cli`）；
2. 浏览器/设备码扫码授权登录：`tcb login`；
3. 查看与绑定环境：`tcb env list` → `tcb env use <envId>`；
4. **国际站注意**：`tcb` CLI 开关是 `TCB_IS_INTL=true`（或 `tcb config set isIntl true`），而 MCP 开关是 `TCB_SITE=intl`，两者互不通用。若 `tcb login` 成功但 `tcb env list` 为空，优先检查站点开关。

---

## 第 2 步：初始化环境 + 开通 CloudRun（关键避坑）

1. **还没有环境时**：
   - 让用户在 `https://tcb.cloud.tencent.com/dev` 点「新建环境」，或由 Agent 先调 `manageEnv(action="listPackages")` 确认套餐、**获得用户明确确认后**再执行：
     ```text
     manageEnv(action="create", alias="qqbot-prod", packageId="<packageId>",
               resources=["storage","function","postgresql"], confirm="yes")
     ```
2. **必须先开通 CloudRun（云托管）**：
   - 新建环境默认**未开通 CloudRun**（未开通时相关 API 可能静默返回空字段）。
   - 优先调用 `manageCloudRun(action="initEnv")` 并轮询 `queryCloudRun(action="envStatus")` 直到 `normal`；
   - 或引导用户在 `https://tcb.cloud.tencent.com/dev?envId=<envId>#/platform-run` 点击「开通云托管」。
3. **不要使用 `tcb deploy` 快捷命令**，统一走 MCP `manageCloudRun` 或 `tcb cloudrun` 域命令（配合仓库根目录构建上下文、`packages/starter/Dockerfile` 与 `packages/starter/cloudbaserc.json`，部署前需将 `cloudbaserc.json` 中的 `{{YOUR_CLOUDBASE_ENV_ID}}` 替换为真实环境 ID）：
   ```bash
   tcb cloudrun deploy -e <envId> -s qqbot-service
   ```

---

## 第 3 步：部署前安全自检与环境变量注入

动手部署前，向用户一次性确认以下检查项：
- [ ] **已 Eject 外部插件（必查）**：生产镜像只打包 `packages/` 与 `plugins/`，整个 `local/`（含 `local/plugins/`、`secrets.json`、`qqbot.db`）100% 永不进镜像与 Git。若本地在 `local/plugins/` 安装了需要上线的插件，部署前先执行 `npm run plugin:eject <id>` 迁入 `plugins/<id>/`；
- [ ] 目标环境已完成实名认证并开通 CloudRun；
- [ ] **公网管理端安全红线（必查）**：CloudRun 容器默认 `HOST=0.0.0.0`、`PUBLIC_ADMIN_UI=false`（此时**全部静态 WebUI 与 `/api/auth/*` 均返回 `403`**，仅暴露 `/webhook/qqbot` 与 `/api/health`；`ADMIN_ACCESS_TOKEN` 仅解锁非 `/api/auth/*` 的后端 API）。若确需在公网打开管理端，必须显式设 `PUBLIC_ADMIN_UI=true`（自动启用账号密码登录 + `HttpOnly` Cookie，可配 `ADMIN_USERNAME` / `ADMIN_PASSWORD` 或首启随机密码；忘密码运行 `npm run admin:reset`），并建议设置 `TRUST_PROXY=true` 与 `COOKIE_SECURE=true`；
- [ ] 监听端口 `8080` 与 `Dockerfile` 一致，健康检查路径为 `/api/health`；
- [ ] 若要持久化聊天/事件/海报：已完成真实 CloudBase PostgreSQL / COS 适配器实现并在 `BotRuntime` 接线（当前 `cloudbase-pg.ts` 为占位 Stub），且若连私有网络 TCP 数据库需填真实 VPC ID、子网 ID 与私网地址（**严禁编造 ID**）；
- [ ] 已准备注入以下云端环境变量（**严禁硬编码到仓库**）：
  - `QQBOT_APP_ID`
  - `QQBOT_SECRET_QQBOT_APP_SECRET`
  - `BOT_TRANSPORT=webhook`
  - `PORT=8080`（容器默认 `HOST=0.0.0.0`）
  - `PUBLIC_ADMIN_UI=false`（或设 `PUBLIC_ADMIN_UI=true` + `ADMIN_PASSWORD=<强密码>`、`TRUST_PROXY=true`、`COOKIE_SECURE=true`；多实例扩缩容建议固定 `ADMIN_SESSION_SECRET=<32位以上随机串>`）
  - 接好适配器后启用：`STORAGE_DRIVER=cloudbase-pg`、`CLOUDBASE_PG_URL`、`MEDIA_DRIVER=cloudbase-cos`
- [ ] 安全红线：`/api/health` 及所有公网接口严禁回显 `x-cloudbase-context`、完整 `req.headers` 或 `process.env`。

部署完成后，Agent 必须先自己验证公网健康检查：
```bash
curl -sf https://<你的CloudRun公网域名>/api/health
```
确认返回 `200` 后，再把回调地址交给用户。

---

## 第 4 步：交付公网回调地址，引导用户回填到 QQ 开放平台

部署校验通过后，直接把下面 3 个地址（替换成真实域名与 `envId`）放进代码块发给用户：

```text
Webhook 回调地址：https://<你的CloudRun公网域名>/webhook/qqbot
云端管理台地址：  https://<你的CloudRun公网域名>/
CloudBase 控制台：https://tcb.cloud.tencent.com/dev?envId=<envId>#/platform-run
```

### 方式 A（优先，有浏览器工具时）：Agent 一站式代填并校验
按 `references/dashboard-browser-automation.md` 规范，直接操作浏览器打开 `https://q.qq.com/qqbot/dashboard` 帮用户完成：
1. 若未登录 → 截取登录二维码发到对话请用户扫码；若有多个开发者主体或机器人 → 截图让用户选择；
2. 进目标机器人 → 左侧 **「开发设置」→「事件与回调配置」**，征得用户确认后切到 **Webhook**；
3. 填入 `https://<你的CloudRun公网域名>/webhook/qqbot` 并点 **「保存 / 校验」**，校验通过后截图回传；
4. 停掉本地进程（`npm run bot:stop -w @qqbot/starter`），请用户在手机 QQ 发一句消息确认云端回复正常。

### 方式 B（无浏览器工具时的手动回退）
用大白话给用户 4 步操作指引：
1. 打开 `https://q.qq.com/qqbot/dashboard` → 点进你的机器人 → 左侧 **「开发设置」**；
2. 找到 **「事件与回调配置」**，把接收方式切到 **Webhook**；
3. 粘贴上面的 **Webhook 回调地址**（`https://<你的CloudRun公网域名>/webhook/qqbot`），点击 **「保存 / 校验」**；
   - 云端 `/webhook/qqbot` 已内置 `op=13` Ed25519 自动验签，正常几秒内通过。
   - 若校验失败：先由 Agent 核对云端 `QQBOT_SECRET_QQBOT_APP_SECRET` 是否与当前密钥一致（**别让用户再去点「查看 AppSecret」，避免重置**）以及公网域名是否可达。
4. 校验通过后，停掉本地电脑进程（`npm run bot:stop -w @qqbot/starter`），在手机 QQ 群里 `@机器人` 发一句消息，确认云端回复正常，之后电脑关机机器人也会一直在线。
