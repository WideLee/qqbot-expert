# QQBot API v2（2026-12-25 基线）核心事实速查

## 0. 官方文档入口与实时查证原则
- API v2 官方文档首页：https://bot.q.qq.com/wiki/develop/api-v2/
- 官方更新日志（核验最新变更）：https://bot.q.qq.com/wiki/develop/api-v2/changelog.html
- Agent 接入指南：https://bot.q.qq.com/wiki/agent-qqbot/
- WebSocket 接入：https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/event-emit/websocket.html
- 网关错误码：https://bot.q.qq.com/wiki/develop/api-v2/gateway/error/error.html
- Markdown 图片素材管理：https://bot.q.qq.com/wiki/develop/api-v2/server-inter/message/material-management.html
- 开发者后台：https://q.qq.com/qqbot/dashboard
- **查证规则**：写具体接口参数、事件字段或遇新错误码时，按需读取 `references/api-endpoints-detail.md`；如仍未覆盖，用下面方法直接查官网最新页，**不要凭记忆猜字段名**。

### 怎么查 QQBot 官网 Wiki 文档（重要：避开 SPA 首页空壳）
官网 `bot.q.qq.com/wiki/develop/api-v2/` 首页是 VuePress SPA（直接抓首页 HTML 看不到侧边栏近 200 个子页面链接），但**每个子页面都是静态渲染的 `<main>` HTML**，且全量路由都在 `app.<hash>.js` 里：
1. **一键查（推荐，本 Skill 自带零依赖脚本，脱离仓库也能直接跑）**：
   - 按关键词搜路由：`node skills/qqbot-dev/scripts/lookup-wiki.mjs upload_prepare`（仓内可用 `npm run docs:lookup upload_prepare`）
   - 搜并直读正文：`node skills/qqbot-dev/scripts/lookup-wiki.mjs upload_prepare --read`（支持 `--index <N>`、`--max-chars 8000`）
   - 直读指定页：`node skills/qqbot-dev/scripts/lookup-wiki.mjs https://bot.q.qq.com/wiki/develop/api-v2/changelog.html`
2. **已知接口/事件名时按 URL 规律直达**：
   - OpenAPI 接口页：`https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/<路径下划线化>.<method>.html`
     （例：`/v2/groups/{group_openid}/messages` `POST` → `v2_groups_group_openid_messages.post.html`；`/users/@me` `GET` → `users_me.get.html`）
   - 事件推送页：`https://bot.q.qq.com/wiki/develop/api-v2/autogen/event/<事件名小写>.html`
     （例：`GROUP_AT_MESSAGE_CREATE` → `group_at_message_create.html`）
3. **无脚本时手动查目录**：先抓取 API v2 首页 HTML 提取 `assets/js/app.<hash>.js` URL，再从该 JS 中正则匹配 `"/develop/api-v2/[^"]+\.html"` 筛选，最后抓取目标子页的 `<main>` 正文。
4. **查官方 Node SDK 底层协议细节**：可查公开 npm 包 `@tencent-connect/qqbot-nodejs`（网关/Resume/分片/流式）与 `@tencent-connect/qqbot-connector`（扫码授权）。

## 1. 统一地址与鉴权
- OpenAPI 统一域名：`https://api.bot.qq.com`
- 获取凭证：`POST https://api.bot.qq.com/app/getAppAccessToken`（参数 `appId`、`clientSecret`）
- 有效期 7200 秒，过期前 60 秒内刷新可平滑重叠。
- 请求头：`Authorization: QQBot {ACCESS_TOKEN}`（旧版 BotToken 已废弃）。
- 链路追踪：响应头 `X-Tps-trace-ID` 或 JSON `trace_id`。
- **官方扫码一键授权**：`POST https://q.qq.com/lite/create_bind_task` + `POST https://q.qq.com/lite/poll_bind_result`，密文 `bot_encrypt_secret` 使用客户端随机 32 字节 key 做 AES-256-GCM 解密（`IV 12B + ciphertext + AuthTag 16B`）。SDK 已内置 `createQrBindTask` / `pollQrBindResult` / `decryptQrBindSecret` / `startQrConnect`。

## 2. 通道策略
- **WebSocket**（对齐官方 `@tencent-connect/qqbot-nodejs`）：推荐个人电脑 / 无公网 IP 环境直连，**IP 白名单非强制**。`@qqbot/sdk` 的 `WebSocketTransport` 支持：
  - `Op10 HELLO` 动态心跳间隔 + 首拍随机抖动
  - `Op1 HEARTBEAT` / `Op11 HEARTBEAT_ACK` 延迟统计与僵尸连接检测（连续未 ACK 自动以 `4009` 关闭并触发 `RESUME`）
  - `Op6 RESUME` + `sessionPersistence` 持久化恢复（`session_id` + `seq`）
  - 关闭码分级处理：`4914`/`4915` 致命码停止重连；`4004` 刷 Token 重连；`4006`/`4007`/`4900..4913` 清会话重连；`4008` 限流冷却 60s；`4009` 保留会话 Resume
  - 快速断线保护（5s 内连断 3 次冷却 60s）
- **Webhook**：推荐部署在云服务器 / CloudBase 公开服务，使用 Ed25519 验签（`clientSecret` 重复截前 32 字节作 seed，基于**原始 body** + `X-Signature-Timestamp` 验签），并处理 `op=13` 回调校验与 `op=12` ACK。

## 3. 2026 个人自用 Bot 可直接使用的核心能力
- 基础消息：`msg_type` `0` 纯文本、`2` 自定义 Markdown（不能同时传 `content`/`ark`，支持 `force_verify_image_resource` 和 `qqbot-media://` 素材预上传）、`6` 输入中提示（`input_notify`）、`7` 富媒体（图片/视频/语音/文件）、`8` 图文卡片。
- **富媒体与大文件分片上传（SDK 已完整内置）**：
  - ≤5MB 小文件：`POST /v2/{groups|users}/{id}/files`（支持 `file_data` base64、`url`、`file_name`）。
  - >5MB 大文件（分片上传）：`POST upload_prepare`（传入 `md5`/`sha1`/`md5_10m`）→ 并发 `PUT presigned_url` → `POST upload_part_finish` → `POST files`（传入 `{ upload_id }`）。
  - 高层方法：`uploadChunked`、`uploadMediaAuto`、`sendMedia`、`sendFile`、`sendImage`、`sendVideo`、`sendVoice`。
- **Markdown 图片素材管理（`qqbot-media://`）**：
  - `POST /v2/media-images/prepare` → `PUT presigned_url`（`Content-Type` 必须严格一致）→ `POST /v2/media-images/complete`（核对 ETag/MD5）。
  - 管理接口：`GET /v2/media-images`、`DELETE /v2/media-images/{image_id}/delete`（单机器人最多 100 张，90 天滑动有效期）。
  - SDK 方法：`uploadMarkdownImage`、`listMarkdownImages`、`deleteMarkdownImage`。
- 全量群消息：`GROUP_MESSAGE_CREATE`（需群主在手机 QQ 打开「获取群内全部消息」）。
- 群主动消息：需群主在手机 QQ 打开「机器人主动在群聊内发言」。
- 被动回复窗口：**60 分钟**；单聊每条最多 4 次，群聊每条最多 5 次（机器人开发者为该群群主/管理员时提升至 **50 次**）；支持使用群消息 `msg_id` 私聊回复发送者（需好友关系，共用次数上限）。
- 单聊流式消息：`/v2/users/{user_openid}/stream_messages`，`suggest_prompt`（自动建议，最多 3 条、每条 ≤20 汉字）**仅可在 `input_state=20` 时携带**。
- 内嵌按钮（`keyboard`）：最多 5 行 × 5 个按钮，`action.type` 为 `0` 跳转 / `1` 回调（触发 `INTERACTION_CREATE`）/ `2` 指令（**须搭配 `msg_type=2` Markdown 发送**，`style` 支持 `0` 灰线框 / `1` 蓝线框 / `3` 白底红字 / `4` 蓝底白字）。
- 机器人详情 / 分享链接 / 频道：
  - `GET /users/@me`、`GET /users/@me/guilds`、`POST /v2/generate_url_link`
  - `/channels/{id}/messages`、`/dms/{id}/messages`
- 自定义菜单与指令面板：`/v2/menu`、`/v2/panels`（含详情/更新/删除/关联对象 `PUT /v2/panels/{id}/target`）。
- 群管理 API（部分逐步开放，统一用 `callGracefully()` 柔性降级）：
  - 群信息 / 状态 / 公告 / 成员列表与详情
  - 批量移除成员（`POST /v2/groups/{id}/batch_remove_members`，需白名单与双端开关）
  - 黑名单查询/更新（`member_blacklist`）
  - 禁言查询/设置（`restrict_chat_setting`）
  - 入群申请列表/审批（`join_request_list` / `approval_join_request/{member_openid}`）
  - 入群自动审批策略 CRUD（`/v2/groups/join_approval_strategy`）
- 通用 DX 工具（`packages/sdk/src/helpers.ts`）：
  - `ReplySession`（`msg_seq` 自动递增）
  - `StreamReplyController`（节流 + `index`/`stream_msg_id` + `50002`/`429` 退避）
  - `EventDeduplicator`（TTL 滑动去重）
  - `SlidingWindowRateLimiter`（按群/用户 QPM 保护）
  - `downloadAttachment`（HTTPS + SSRF 防护 + 大小限制）
  - `InboundMessageType.NUDGE`（`104`）、`isNudgeMessage`、`parseNudgeEvent`（单聊/群聊戳一戳事件解析，含 `isTargetingBot` 判定）
- **戳一戳事件（`message_type=104` + `nudge`）**：无需额外 Intent，真机已验证 3 个场景——单聊（`C2C_MESSAGE_CREATE`，`to` 无 `is_you`）、群仅 `@`（`GROUP_AT_MESSAGE_CREATE`，`to.is_you=true`）、群全量模式（`GROUP_MESSAGE_CREATE`，**戳机器人本身也改走 `GROUP_MESSAGE_CREATE` 且 `to.is_you=true`**）；插件统一判断 `event.nudge?.isTargetingBot`。
- 仿真器：`HeadlessSimulator.injectC2CNudge` / `injectGroupNudge`（按官方 `message_type=104` + `nudge` 契约注入并自动登记被动回复窗口）。
- 领域命名空间：`client.group.*`、`client.c2c.*`、`client.media.*`、`client.menu.*`、`client.guild.*`（同时保留所有顶层方法兼容）。

## 4. 错误码与重试白名单（必须按 `err_code` 判断，不要靠 `message`）
- **唯一通用重试白名单**：`50000000..59999999`（服务端临时错误，指数退避+抖动+限制总次数）、`40011027`（Token 失效，刷新一次后重试）。注：流式刷新遇 `50002`/`429` 限流由 `StreamReplyController` 单独降速退避，不在通用 HTTP 请求重试白名单内。
- **重试发送必须复用同一组 `msg_id` + `msg_seq`**，避免发出重复消息。
- **高频不可重试**：
  - `40034105`：群主动发言开关未打开
  - `40054013`：用户关闭了主动消息接收
  - `40034005`：被动回复 `msg_id` 已过期（>60 分钟）
  - `40034145` / `40034146`：单用户/单群每日 1000 条主动消息上限
  - `40035003`：Markdown 素材上传 MD5/ETag 不一致
  - `40103011` / `40103012`：移除群成员权限未在 Web/手机端开启
  - `40011028` / `40054004` / `40034101` / `40011036`：关系链已失效
