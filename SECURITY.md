# 安全策略（Security Policy）

## 漏洞报告方式

如果你发现了安全漏洞（例如鉴权绕过、密钥泄露、SSRF、容器镜像误打入敏感文件等），**请不要直接发公开 Issue**。

请通过 GitHub Private Vulnerability Reporting 私下提交：
<https://github.com/WideLee/qqbot-expert/security/advisories/new>

请在报告中尽量包含：
- 受影响的模块或文件路径；
- 最小复现步骤；
- 可能造成的影响与修复建议（如有）。

## 密钥与隐私红线

在使用和参与 **QQBotExpert** 共建时，请严格遵守：
1. **切勿公开粘贴或提交**：`AppSecret`、LLM API Key、`ADMIN_ACCESS_TOKEN`、`local/secrets.json`、真实 `qqbot.db`、以及未经脱敏的群聊正文或成员隐私信息。
2. **切勿重复点击平台「查看 AppSecret」**：QQ 开放平台后台不保存明文，第二次点击查看会强制重置密钥并导致线上机器人断线。
3. **默认本地回环 + 登录鉴权**：本地默认监听 `127.0.0.1:3210` 并启用 AstrBot 同款登录保护（首次启动自动生成随机管理员密码与随机 HS256 会话密钥，使用 `HttpOnly` Cookie 与登录防爆破限流；忘密码可运行 `npm run admin:reset`）。容器 `Dockerfile` 默认 `ENV HOST=0.0.0.0` 且 `ENV PUBLIC_ADMIN_UI=false`，仅在显式配置 `PUBLIC_ADMIN_UI=true` 或 `ADMIN_ACCESS_TOKEN` 时开放公网管理端（多实例部署建议固定 `ADMIN_SESSION_SECRET`）。
4. **注意 `.gitignore` 与 `.dockerignore`**：本仓库已默认忽略 `local/`、`packages/*/local/`、`.qqbot-local/`、`.env*`、`*.db*`；提 PR 前请先确认 `git diff --cached` 不含敏感数据。
