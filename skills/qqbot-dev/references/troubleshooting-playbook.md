# Agent 专属问题排查手册（用户不用自己翻日志）

当用户说“群里 @ 没回”“私聊发不出”“定时任务没跑”“按钮点了没反应”“发文件失败”“机器人掉线了”时，**不要让普通用户自己去打开管理后台翻「事件与追踪」、抄 `trace_id` 或贴 JSON 日志**。排查的第一责任人是 Agent 自己。

---

## 1. 核心铁律：Agent 先一键自查，再决定要不要问用户

第一步永远由 Agent 自己在终端执行（无需用户操作）：

```bash
npm run doctor
# 需要结构化 JSON 深入分析时（会自动完成本地签名鉴权）：
npm run doctor -- --json
```

`npm run doctor` 会自动完成：
- 检查服务进程是否存活、是否有**多进程重复启动导致 WebSocket 互踢**；
- 在线拉取 `/api/diagnostics`（含运行模式、WS 状态/延迟/重连次数、脱敏凭证状态、群权限开关、定时任务、最近异常与降级事件、`autoHints`）；
- **服务挂掉或未启动时自动回退离线模式**：只读检查 `packages/starter/local/secrets.json` 键存在性（绝不打印明文）、`packages/starter/local/qqbot.db` 最近异常事件和 `packages/starter/local/bot.log` 末 40 行（正则自动脱敏）。

---

## 2. 四层自底向上排查决策树

### L1 进程与通道层（机器人到底连上没？）
| 现象 / 诊断信号 | 根因 | Agent 直接处理方式 |
|---|---|---|
| `runningCount > 1` | 开了多个 Node 进程顶号，WebSocket 相互踢下线 | 用 `npm run bot:restart -w @qqbot/starter` 或清理多余进程只留 1 个 |
| `mode === 'mock'` | 还停留在本地模拟模式，不会收真 QQ 消息 | 优先在对话里跑 `npm run login:chat` 扫码一键绑定（备用：管理端设置或 `npm run login`） |
| `appIdConfigured/appSecretConfigured === false` | 没绑账号或凭证文件丢失 | 同上，优先走扫码绑定 |
| `ws.fatal_close` (`4914` / `4915`) | `4914` 机器人下线或仅限沙箱；`4915` 机器人被封禁 | 已自动停止重连；告诉用户去 `q.qq.com/qqbot/dashboard` 确认状态（别点查看 AppSecret） |
| `4004` / 持续 `40011027` | `AppSecret` 失效或被二次查看重置 | 提醒用户重新扫码绑定一次，覆盖旧密钥 |
| `ws.disconnected` (`4008`) | 连接触发平台限流 | SDK 会自动冷却 60s 重连，勿频繁手动重启 |
| Webhook 校验失败 / 收不到回调 | 非 HTTPS、地址没填对或验签改写了原始 body | 确认 `/webhook/qqbot` 使用原始 `Buffer` 做 Ed25519 验签，公网 HTTPS 可达 |

### L2 平台事件到达层（QQ 有没有把消息推过来？）
查看 `recentEvents`：
- **完全没有任何新的入站事件**：
  - 未认证机器人被拉进了**非本人当群主**的群 → 提醒改用本人当群主的群测试；
  - 私聊测试者既不是开发者本人，也不在「开发体验用户（20 人）」名单内；
  - 群里没 `@机器人` 且群主未打开「获取群内全部消息」；
  - 本地进程挂了或 WS 断开（回到 L1）。
- **能收到 `@消息`，但收不到普通群聊（无 `GROUP_MESSAGE_CREATE`）**：
  - 群主未在手机 QQ 打开「获取群内全部消息」。

### L3 业务决策与接口错误层（收到了为什么没回 / 发失败？）
查看 `recentIssues` 与 `eventCounts` 中的 `decision`、`errCode`、`diagnosis`：
- **`decision = ignored`**：
  - 模块被停用（检查 `runtime.mountedModules[].enabled`）；
  - 消息未命中关键词/指令（检查对应插件触发规则，如 `plugins/<id>/src/index.ts` 或 `local/plugins/<id>/src/index.ts`）。
- **`decision = degraded`（柔性降级，多为权限/窗口限制）**：
  - `40034105`：群主动发言开关未打开 → 让群主在手机 QQ 群资料卡打开「机器人主动在群聊内发言」；
  - `40054013`：用户关闭了接收主动消息 → 不重试，改用被动回复；
  - `40034005`：超过 **60 分钟**被动回复窗口 → 需要用户重新发消息触发；
  - `40054005`：同一条 `msg_id + msg_seq` 重复 → 改用 `client.createReplySession()` 自动递增 `msg_seq`；
  - `40034145` / `40034146`：单群/单用户每日 1000 条主动消息上限。
- **`decision = failed`（代码或参数问题，Agent 应直接修）**：
  - `40034003`：Markdown 消息同时传了 `content` 或 `ark`（字段互斥）；
  - `40034022`：`suggest_prompt` 不在 `input_state=20` 时携带；
  - `40035003`：Markdown 图片素材上传 MD5/ETag 不一致或 `Content-Type` 不匹配；
  - `40103011` / `40103012`：移除群成员开关未在 Web 管理端或手机 QQ 群资料卡开启；
  - `50002` / `429`：流式或发送过快，增大节流间隔（≥500ms）；
  - 模块代码抛异常 / LLM API Key 未配或额度不足 → Agent 直接查看 `diagnosis` 与 `bot.log` 修复或提醒配置模型 Key。

### L4 云端部署层（CloudBase CloudRun）
- 检查环境变量 `PORT`、Webhook 地址是否已填到开放平台、公网管理端是否已默认关闭或配置 `ADMIN_ACCESS_TOKEN`；若发现重启后数据清空，确认是否已实现并接入真实 CloudBase PostgreSQL / COS 适配器（当前 `cloudbase-pg.ts` 为占位 Stub）。

---

## 3. 需要向用户要什么资料？（严禁乱要）

### 绝对禁止向用户索要
- ❌ `AppSecret` 明文（或任何 API Key）
- ❌ 让用户自己去后台抄 `trace_id`、`err_code` 或 JSON 日志
- ❌ 让用户手动翻 SQLite 数据库文件

### 仅在本地自查无法判断“手机端 / 平台端状态”时，每次最多问 2–3 个大白话问题
- **群里发消息完全没反应**：
  1. 你是不是这个群的群主？
  2. 大概几点几分在群里发了什么内容？
  3. 截一张手机 QQ 里「群机器人资料卡」的开关页面。
- **私聊收不到或发不出**：
  1. 发消息的人是不是机器人创建者本人，或已加进「开发体验用户（最多 20 人）」？
  2. 对方手机 QQ 有没有关掉“接收机器人主动消息”？
- **一直连不上 / 报 `4004`、`4914`、`4915`**：
  - 截一张 `q.qq.com/qqbot/dashboard` 的机器人状态页。**强提醒：千万别点「查看 AppSecret」（会强制重置密钥），截图里不要出现任何密钥。**
- **定时任务没发 / 海报或回复内容不对**：
  - 期望几点发、发哪个群，或者把机器人实际发出的消息截图发过来。
- **已经部署到云端**：
  - 提供 CloudBase 环境 ID 和服务名，云端日志由 Agent 自己通过 CloudBase MCP 或 `tcb` CLI 拉取。

---

## 4. 遇到平台级问题解决不了怎么办？（引导联系官方小助手）

当排查确认属于**平台侧异常或本地无法解决的问题**（例如：持续 `50000000..59999999`、`4914`/`4915` 状态异常、白名单/权限开关同步异常、接口返回与文档不符等）时，不要把排障责任甩给用户，按以下 2 步直接帮用户准备好一切：

1. **引导联系官方支持账号**：
   - **QQ机器人开放平台小助手**（QQ 号：`3889000008`）
   - 直达链接：`https://bot.q.qq.com/s/uckE84ipNe`
   - 直接向用户展示官方二维码图片（纯白底色高对比版）：`<skill>/assets/qqbot-support-assistant-qr.png`（初始化项目内位于 `scripts/qqbot/assets/qqbot-support-assistant-qr.png`），扫码即可添加或发起反馈。
2. **生成可直接复制粘贴的完整反馈模板**：
   - 由 Agent 自己运行 `npm run doctor -- --ticket`（或读取 `GET /api/diagnostics` 的 `supportEscalation.readyToCopyText`），把下面信息**原样放进代码块**交给用户一键复制发送（绝不含 `AppSecret` / API Key / 消息正文隐私）：

```text
【QQBot 平台问题反馈】
机器人 AppID：<credentials.appId>
接入模式：<mode>
运行环境：Node <version>
异常记录（已脱敏，不含任何密钥或消息正文）：
1. 时间：<北京时间> / <UTC ISO>
   事件/接口：<eventType> | 场景：<sceneType> (<sceneId>)
   错误码：<errCode> | trace_id：<traceId>
   现象摘要：<一句话说明现象>
```

> 若 `recentIssues` 里没有对应记录，由 Agent 补齐用户口述的发生时间与操作步骤，确保平台同学一次看懂、无需反复追问。

---

## 5. 如果是本框架 / SDK / Skill / 文档本身的 Bug 怎么办？

与上面的「QQ 平台问题 → 找小助手 `3889000008`」明确区分：如果根因在 **QQBotExpert 本身**（如底座报错、SDK 协议字段不符、WebUI 异常、文档缺漏或体验卡点），请按 `references/contributing-and-feedback.md` 引导用户反馈到 **<https://github.com/WideLee/qqbot-expert/issues>**：

```bash
npm run report:issue -- --type bug --title "[Bug] 简要现象"
```

- 自动收集严格脱敏的环境信息与最近去重异常摘要，保存到 `github-issue-report.md`；
- **已装并登录 `gh` CLI**：先把草稿展示给用户确认，用户同意后用 `gh issue create --body-file` 直接代提（不受 URL 长度限制）；
- **未装 `gh` CLI**：默认走零安装网页通道（短报告直接点开预填 URL；超长报告自动复制剪贴板，点开粘贴或拖入 `github-issue-report.md` 即可），仅在用户愿意常用时再引导安装 `gh`。

---

## 6. 回复用户的收尾标准
1. 一句话先说结论（比如：“查到了，机器人其实收到了你的消息，但群里没打开主动发言开关”）；
2. 给出 1–2 个用户马上就能点/做的操作，不堆砌协议术语；
3. 如果代码问题由 Agent 自己修掉了，按 SOP 跑完 `npm run verify`（或 `build && ui:check-colors && ui:check-buttons && test && test:e2e`）并告诉用户已验证通过。
