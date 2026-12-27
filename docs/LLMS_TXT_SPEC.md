# QQBot 官方文档 `llms.txt` 契约草案

为让所有 LLM / Coding Agent（包括本项目 `skills/qqbot-dev`）稳定获取最新 QQBot 平台事实，建议官方文档站在构建期同步输出 `/wiki/llms.txt` 与纯 `.md` 页面：

```markdown
# QQ 机器人开放平台开发文档
> API v2 开发文档索引，供 LLM / Coding Agent 消费。docs_version: 2026-12-25
> canonical_api_base: https://api.bot.qq.com
> transport_policy: WebSocket 长期支持（推荐本地/个人）；Webhook 推荐公网生产服务；IP 白名单非强制。

## 接入与鉴权
- [接口调用与鉴权](https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/interface-framework/api-use.md): getAppAccessToken（7200s / 60s 重叠）、QQBot 鉴权头
- [错误处理与重试策略](https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/api-call-guide.md): 仅重试 50000000..59999999 与 40011027
- [Webhook 方式](https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/event-emit/webhook.md): Ed25519 原始 body 验签、op13 校验、op12 ACK

## 消息与互动
- [消息收发概述](https://bot.q.qq.com/wiki/develop/api-v2/server-inter/message/overview.md): 被动窗口 60min、频控与 msg_seq 去重
- [发送群消息](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_groups_group_openid_messages.post.md): msg_type 0/2/7/8、keyboard
- [单聊流式消息](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_users_user_openid_stream_messages.post.md): input_state、suggest_prompt（仅 state=20）
- [素材管理](https://bot.q.qq.com/wiki/develop/api-v2/server-inter/message/material-management.md): qqbot-media:// 预上传

## 状态与群管理
- [获取机器人群内状态](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_groups_group_openid_bot_state.get.md): admin_permissions
- [群成员与群公告](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_groups_group_openid_announces.get.md): [部分能力逐步开放，调用需柔性降级]

## 变更与生态
- [变更记录](https://bot.q.qq.com/wiki/develop/api-v2/changelog.md): 含已下线事件与接口清单
```
