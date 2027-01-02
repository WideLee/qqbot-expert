# QQBot API v2 逐接口与事件细节速查

> 本文按需加载，所有路径、限频、字段均对照 `https://bot.q.qq.com/wiki/develop/api-v2/autogen/` 官方文档核验。统一域名：`https://api.bot.qq.com`，鉴权头：`Authorization: QQBot {ACCESS_TOKEN}`。

---

## 1. 鉴权、扫码与基础信息

| 接口 | 限频 | 请求关键字段 | 响应关键字段 | 官网文档 |
|---|---|---|---|---|
| `POST /app/getAppAccessToken` | — | `appId`, `clientSecret` | `access_token`, `expires_in`（7200s） | [API v2](https://bot.q.qq.com/wiki/develop/api-v2/) |
| `POST https://q.qq.com/lite/create_bind_task` | — | `key`（随机 32B base64） | `retcode`, `data.task_id` | [Agent 接入](https://bot.q.qq.com/wiki/agent-qqbot/) |
| `POST https://q.qq.com/lite/poll_bind_result` | — | `task_id` | `data.status`（0无/1待扫/2完成/3过期）, `bot_appid`, `bot_encrypt_secret`（AES-256-GCM）, `user_openid` | [Agent 接入](https://bot.q.qq.com/wiki/agent-qqbot/) |
| `GET /gateway` | — | — | `url`（WSS 接入点） | [gateway.get](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/gateway.get.html) |
| `GET /users/@me` | 50 QPS | — | `id`, `username`, `avatar`, `bot`, `share_url`, `welcome_msg`, `union_openid?` | [users_me.get](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/users_me.get.html) |
| `GET /users/@me/guilds` | — | — | 频道列表数组（`id`, `name`, `icon`, `owner`, `member_count`） | [users_me_guilds.get](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/users_me_guilds.get.html) |
| `POST /v2/generate_url_link` | 50 QPS | `callback_data?`（最长 32 字符） | `data.url`（`https://qun.qq.com/qunpro/robot/qunshare?...`） | [generate_url_link](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_generate_url_link.post.html) |

---

## 2. 消息发送、流式、互动回调与撤回

### 2.1 发送群聊消息 — `POST /v2/groups/{group_openid}/messages`（100 QPS）
- 文档：[v2_groups_group_openid_messages.post](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_groups_group_openid_messages.post.html)
- 关键限制：
  - 不支持流式参数；被动窗口 **60 分钟**，单条 `msg_id` 最多回复 **5 次**（开发者为该群群主/管理员时提升至 **50 次**）。
  - 可用群消息 `msg_id` 调单聊接口私聊回复发送者（需好友关系，共用回复次数上限）。
  - 主动消息频控：发送方企业/个人认证 **60 QPM**、未认证 **30 QPM**；单群 **20 QPM / 1000 条每天**。
- 请求体：`msg_type`（`0` 文本 / `2` Markdown / `7` 富媒体 / `8` 图文卡片）、`content`（传 `markdown` 时必须为空）、`markdown`（`{ content, force_verify_image_resource? }`，与 `content`/`ark` 互斥）、`media`（`{ file_info }`）、`card`、`keyboard`、`msg_id`、`event_id`（与 `msg_id` 二选一，支持 `INTERACTION_CREATE`/`GROUP_ADD_ROBOT`）、`msg_seq`（默认 1，重复 `msg_id + msg_seq` 失败）、`message_reference`。

### 2.2 发送单聊消息 — `POST /v2/users/{user_openid}/messages`（100 QPS）
- 文档：[v2_users_user_openid_messages.post](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_users_user_openid_messages.post.html)
- 关键限制：
  - 被动窗口 **60 分钟**，单条最多回复 **4 次**；支持传群消息 `msg_id` 跨场景私聊回复发送者（需好友关系）。
  - 主动消息频控：发送方企业/个人认证 **10 QPS**、未认证 **5 QPS 且 30 QPM**；单好友 **20 QPM / 1000 条每天**。
  - **互动召回（`is_wakeup: true`）**：用户主动对话后 30 天内 4 个周期各可发 1 条（当天 / 1–3天 / 3–7天 / 7–30天）。
- 请求体：同群聊，额外支持 `msg_type=6`（输入中提示 `input_notify: { input_type: 1, input_second }`）、`is_wakeup`、`suggest_prompt`（≤3 条，每条 ≤20 字）。

### 2.3 流式发送单聊消息 — `POST /v2/users/{user_openid}/stream_messages`（50 QPS）
- 文档：[v2_users_user_openid_stream_messages.post](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_users_user_openid_stream_messages.post.html)
- 请求体：
  - `input_mode`：`append`（默认）或 `replace`（须以上游已下发前缀开头）
  - `input_state`：`1` 生成中 / `10` 生成结束 / `11` 自动建议生成中 / `20` 消息发送完成（**要发 `suggest_prompt` 时不能发 `10`，只能在 `20` 携带**）
  - `index`：从 `0` 递增的分片序号
  - `content_type`：`text` / `markdown`
  - `content_raw`：分片/全量正文
  - `stream_msg_id`：首片由服务端返回，后续分片必须回传
  - `msg_id` / `event_id`、`msg_seq`、`is_wakeup`、`suggest_prompt`（≤3 条，每条 1–20 汉字）

### 2.4 撤回消息 — `DELETE /v2/{groups|users}/{id}/messages/{message_id}`（10 QPS）
- 文档：[group delete](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_groups_group_openid_messages_message_id.delete.html)
- 发送超过 **2 分钟** 不可撤回；机器人为群管理员时可撤回普通成员消息，否则只能撤回自身消息。
- 常见错误码：`40061001`（参数无效）、`40062003`（无权限）、`40064004`（超 2 分钟）、`40064009`（已被他人撤回）、`40064010`（已被本机器人撤回）、`50065001`（重试）。

### 2.5 互动回调确认、内嵌键盘、图文卡片与引用回复
- `PUT /interactions/{interaction_id}`：body `{ code: 0 }`（仅 `INTERACTION_CREATE.type` 为 `11` 内嵌按钮 / `12` 快捷菜单回调需 ACK）。
- `keyboard`：短形式 `{ id }` 或长形式 `{ content: { rows: [{ buttons: [...] }] } }`；最多 **5 行 × 5 按钮**；**实机要求搭配 `msg_type: 2`（Markdown）发送**（挂 `msg_type: 0` 可能返回 200 但客户端不展示按钮）。
  - `button.render_data`：`label`（≤10 字符）、`visited_label`、`style`（`0` 灰线框 / `1` 蓝线框 / `3` 白底红字 / `4` 蓝底白字）。
  - `button.group_id`：仅 `action.type=1` 有效，同组任一按钮操作后其余按钮置灰。
  - `button.action`：`type`（`0` 跳转 URL / `1` 回调触发 `INTERACTION_CREATE` / `2` 填入指令）、`enter`（仅单聊生效）、`reply`、`anchor=1`（仅手机单聊 8983+ 唤起选图）、`modal`（`content` ≤40 字无 URL、`confirm_text`/`cancel_text` ≤4 字）。
- `card`（`msg_type=8` 图文卡片）：`{ type: "tuwen", content: { title(1-50), description(1-200), url(https, <=1024), pic_url(https, <=1024) } }`；实测部分图片源会触发 `50035007`（图片转存失败，建议改用稳定公网图源或 `msg_type=2` + `qqbot-media://`）。
- `message_reference`：`{ message_id: "<ext_info.ref_idx 或入站 MessageScene.ext 中 msg_idx>" }`。
- 实测高频额外错误码：`40093003`（群文件超过上限）、`50035007`（图文卡片图片转存失败）、`40012010`（应用无该接口访问权限，如未获内邀的群成员/黑名单接口）。

---

## 3. 富媒体上传、大文件分片与 Markdown 素材

### 3.1 小文件 / 分片合并 — `POST /v2/{groups|users}/{id}/files`（50 QPS）
- 文档：[group files](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_groups_group_openid_files.post.html)
- 群上传的 `file_info` 仅能发群聊，单聊上传的仅能发单聊。
- 大小限制（超过软限制降级为文件类型，超过硬限制报错）：
  - `file_type=1` 图片（png/jpg）：软 **20MB** / 硬 **200MB**
  - `file_type=2` 视频（mp4）：软 **30MB** / 硬 **200MB**
  - `file_type=3` 语音（silk/mp3/wav）：软 **20MB** / 硬 **200MB**
  - `file_type=4` 文件：软/硬 **200MB**
- 三种方式：`url`（平台拉取，可能因网络失败）/ `file_data` base64 直传（**≤5MB**）/ `upload_id`（分片合并，推荐大文件）。
- `srv_send_msg`：`true` 直接发送并占用主动频次；`false` 仅返回 `{ file_uuid, file_info, ttl }`。

### 3.2 分片预上传与分片确认（均 10 QPS）
- `POST /v2/{groups|users}/{id}/upload_prepare`（[文档](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_groups_group_id_upload_prepare.post.html)）：
  - 请求：`file_type`, `file_size`（**string**）, `file_name`, `md5`, `sha1`, `md5_10m`（前 `10,002,432` 字节的 MD5）
  - 响应：`upload_id`, `block_size`（**string**，默认 5MB）, `parts: [{ index, presigned_url }]`（**`index` 从 0 开始**）, `upload_config: { concurrency, retry_timeout, retry_delay }`
- 每片 `PUT presigned_url` 成功后调用 `POST /v2/{groups|users}/{id}/upload_part_finish`（[文档](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_groups_group_id_upload_part_finish.post.html)）：
  - 请求：`upload_id`, `part_index`（**0-based**）, `block_size`（**string**，实际字节数）, `md5`
  - 常见错误码：`850018`（被禁言）、`850019`（不支持格式）、`850026`（拉 URL 失败）、`850031`（超大小上限）、`40093001`（BDH 异常重试）、`40093002`（超今日文件容量上限）。
- 全部分片完成后调 `POST /v2/{groups|users}/{id}/files` 传入 `{ upload_id }`。

### 3.3 Markdown 图片素材管理（`qqbot-media://`）
- 文档：[material-management.html](https://bot.q.qq.com/wiki/develop/api-v2/server-inter/message/material-management.html)
- 限制：单图 ≤**10MB**（`png`/`jpeg`/`gif`/`webp`），单机器人上限 **100 张**，**90 天滑动有效期**（上传任务 `upload_id` 4 小时有效）。
- 流程：
  1. `POST /v2/media-images/prepare`（`file_name`, `file_size`, `content_type`, `md5`, `sha1`）→ `{ upload_id, presigned_url, expires_in }`
  2. `PUT <presigned_url>`（请求头 `Content-Type` 必须与 `prepare` 严格一致，否则 COS 返回 `403`）
  3. `POST /v2/media-images/complete`（`upload_id`, `md5` = COS 响应 ETag 去引号；不一致报错 `40035003`）→ `{ image_id, url: "qqbot-media://image/v1/...", ttl, preview_url }`
  4. 查询：`GET /v2/media-images?cursor=`；删除：`DELETE /v2/media-images/{image_id}/delete`

---

## 4. 用户、群信息、公告与群管理

| 接口 | 限频 | 关键参数 / 返回 | 注意与官网链接 |
|---|---|---|---|
| `GET /v2/users/{user_openid}/info` | 10 QPS | 返回 `username`, `avatar`, `allow_proactive_msg`, `union_openid?` | `40184001` 无好友关系 · [文档](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_users_user_openid_info.get.html) |
| `GET /v2/groups/{group_openid}/info` | 30 QPS | 返回 `group_name`, `group_finger_memo`, `group_class_text`, `group_tags`, `group_member_num`, `owner_openid` | `40011028` 群不存在 · [文档](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_groups_group_openid_info.get.html) |
| `GET /v2/groups/{group_openid}/bot_state` | — | 返回 `member_openid`, `allow_proactive_msg`, `recv_msg_setting`（`all`/`only_mention`/`mention_and_context`）, `member_role`, `admin_permissions[]` | [文档](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_groups_group_openid_bot_state.get.html) |
| `GET /v2/groups/{group_openid}/announces` | 30 QPS | query: `cursor`, `limit<=50`；返回 `announces[]`（`type`: `announcement`/`instruction`, `pinned`, `read_count`） | [文档](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_groups_group_openid_announces.get.html) |
| `GET /v2/groups/{group_openid}/members` | 60 QPM | query: `cursor`（每次最多 30 条）；返回 `member_openid`, `username`, `member_role`, `bot`, `joined_at` | 内邀接入中 · [文档](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_groups_group_openid_members.get.html) |
| `GET /v2/groups/{g}/members/{m}` | — | 单成员详情 | [文档](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_groups_group_openid_members_member_openid.get.html) |
| `POST /v2/groups/{g}/batch_remove_members` | 30 QPM | `member_openids[]`（单次 ≤20）；返回 `remove_members_result: "success"` | 需白名单 + 双端开关（`40103011`/`40103012`）· [文档](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_groups_group_openid_batch_remove_members.post.html) |
| `GET/POST /v2/groups/{g}/member_blacklist` | — | 仅目标不在群内时可加黑名单 | 内邀接入中 · [文档](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_groups_group_openid_member_blacklist.post.html) |
| `GET/POST /v2/groups/{g}/restrict_chat_setting` | 30 QPM | `global_rule`（`none`/`always`/`schedule` 含定时/周期规则）+ `members[]`（`op=add|del`, `mute_expire_at`） | 需群管理身份 · [文档](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_groups_group_openid_restrict_chat_setting.get.html) |
| `GET /v2/groups/{g}/join_request_list` | 30 QPM | query: `cursor`, `limit<=50`；返回 `join_request_id`, `member_openid`, `apply_source`, `verify_info`, `risk_tips` | 需群管理身份 · [文档](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_groups_group_openid_join_request_list.get.html) |
| `POST /v2/groups/{g}/approval_join_request/{m}` | 60 QPM | `op`: `approve`/`decline`, `join_request_id?`, `reject_reason?`, `add_to_member_blacklist?` | [文档](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_groups_group_openid_approval_join_request_member_openid.post.html) |
| `GET/POST/PATCH/DELETE /v2/groups/join_approval_strategy[/{strategy_id}]` | 60 QPM | 入群自动审批策略 CRUD（`strategy_id`, `group_openids`, `is_enable`, `expire_at`） | [文档](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_groups_join_approval_strategy.get.html) |

---

## 5. 自定义菜单与指令面板

| 接口 | 限频 | 核心规则 | 官网文档 |
|---|---|---|---|
| `GET /v2/menu` | 30 QPM | 查询当前 C2C 全局自定义菜单 | [文档](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_menu.get.html) |
| `PUT /v2/menu` | 5 QPM | 仅 C2C 全局生效，最多 10 项（`switch`/`send_message`/`link`/`menu`），名称 ≤10 字符（1 中文算 2），二级最多 5 项且链接须 `https://` | [文档](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_menu.put.html) |
| `GET /v2/panels` | 30 QPM | query **`scope` 必填**（`c2c`/`group`/`channel`/`dm`）, `cursor`, `limit<=50` | [文档](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_panels.get.html) |
| `POST /v2/panels` | 10 QPM | 单机器人最多 20 个面板，每面板最多 20 项；`target_type`（`all`/`specific`，仅 c2c/group 支持 `specific`） | [文档](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_panels.post.html) |
| `PUT /v2/panels/{panel_id}/target` | 60 QPM | `op`: `add`/`del`, `user_openids[]`/`group_openids[]`（单次 ≤20）；错误码 `40030013`/`40030017`/`40030018`/`40030021` | [文档](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_panels_panel_id_target.put.html) |

---

## 6. 核心入站事件 Payload 速查（均属 `GROUP_AND_C2C_EVENT 1<<25` 或 `INTERACTION 1<<26`）

- **`GROUP_AT_MESSAGE_CREATE`**（[文档](https://bot.q.qq.com/wiki/develop/api-v2/autogen/event/group_at_message_create.html)）：`id`、`content`（已去除 `@机器人` 前缀；`message_type=104` 时为戳一戳文案）、`group_openid`、`union_group_openid`、`timestamp`（RFC3339）、`author.{member_openid, username, member_nickname, avatar, member_role}`、`attachments[]`、`mentions[]`、`ark_data`、`msg_elements[]`、`message_scene.{source, ext}`、`message_type`（`0`=纯文本，`3`=ARK卡片，`101`=并行消息，`102`=聊天记录，`103`=引用消息，`104`=戳一戳）、`nudge.{from, to, action}`（仅 `104` 有值；`GroupNudgeUser` 含 `id, username, member_openid, member_nickname, union_openid, bot, is_you`）。**同一 `msg_id` 可能重推，需去重。**
- **`GROUP_MESSAGE_CREATE`**（[文档](https://bot.q.qq.com/wiki/develop/api-v2/autogen/event/group_message_create.html)）：字段同上（含 `message_type=104` 与 `nudge`），需群主打开「获取群内全部消息」；`@` 成员保留 `<@member_openid>` 或 `<@all>`。**实测注意**：群聊切到全量模式（`recv_msg_setting: "all"`）后，**戳机器人本身会改走 `GROUP_MESSAGE_CREATE`（而非 `GROUP_AT_MESSAGE_CREATE`）且 `nudge.to.is_you: true`**，目标判定必须依据 `nudge.to.is_you` / `event.nudge.isTargetingBot`。
- **`C2C_MESSAGE_CREATE`**（[文档](https://bot.q.qq.com/wiki/develop/api-v2/autogen/event/c2c_message_create.html)）：单聊消息，`id`、`content`（`message_type=104` 时为戳一戳文案）、`timestamp`、`author.{id, user_openid, username, nickname, avatar, bot, union_openid}`、`attachments[]`、`ark_data`、`msg_elements[]`、`message_scene.{source, ext}`、`message_type`（同群消息枚举：`0`/`3`/`101`/`102`/`103`/`104`）、`nudge.{from, to, action}`（仅 `104` 有值；`C2CNudgeUser` 含 `id, username, user_openid, union_openid`，**不含 `bot` / `is_you` 字段**，目标判定请比较 `to.user_openid !== from.user_openid` 或直接读 `event.nudge.isTargetingBot`）。
- **`INTERACTION_CREATE`**（Intent `1<<26`）：`id`、`type`（`11` 内嵌按钮 / `12` 快捷菜单 / `13` 点赞反馈 / `14` 清空会话 / `18` 用户授权 / `19` 群授权）、`scene`、`group_openid`/`user_openid`、`data.resolved.{button_data, button_id, feature_id, message_id}`。
- **`GROUP_BOT_RECV_SCOPE_CHANGE`**（[文档](https://bot.q.qq.com/wiki/develop/api-v2/autogen/event/group_bot_recv_scope_change.html)）：`timestamp`（Unix 秒）、`group_openid`、`recv_msg_setting`（`all`/`only_mention`/`mention_and_context`）、`previous_recv_msg_setting`。
- **`GROUP_BOT_PROACTIVE_MSG_CHANGE`**（[文档](https://bot.q.qq.com/wiki/develop/api-v2/autogen/event/group_bot_proactive_msg_change.html)）：`allow_proactive_msg`、`previous_allow_proactive_msg`。
- **`GROUP_BOT_PERMISSION_CHANGE`**（[文档](https://bot.q.qq.com/wiki/develop/api-v2/autogen/event/group_bot_permission_change.html)）：`changes: [{ permission: "remove_member" | "recall_others_message" | "at_all_members", enabled }]`。
- **其他生命周期事件**：`GROUP_ADD_ROBOT`、`GROUP_DEL_ROBOT`、`GROUP_MEMBER_ADD`、`GROUP_MEMBER_REMOVE`、`GROUP_MEMBER_ROLE_CHANGE`、`GROUP_JOIN_REQUEST`、`FRIEND_ADD`、`FRIEND_DEL`。
