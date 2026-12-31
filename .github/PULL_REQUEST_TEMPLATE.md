## 变更摘要

<!-- 简要说明本次 PR 解决了什么问题或新增了什么能力，以及相关 Issue 链接（如 Fixes #12） -->

## 改动范围
- [ ] `packages/sdk`
- [ ] `packages/starter`（Server / WebUI）
- [ ] `plugins/` 插件（或兼容旧版 `modules/`）
- [ ] `skills/qqbot-dev`（规范 / 脚本）
- [ ] `distributions/workbuddy`（同步产物）
- [ ] 文档 / `.github/` 工作流

## 自检清单（提 PR 前必过）
- [ ] 已运行 `node skills/qqbot-dev/scripts/verify-project.mjs`（build / colors / buttons / test / test:e2e 全通过）
- [ ] 若改动了 `packages/starter/web`，已运行 `npm exec -w @qqbot/starter -- tsc -p tsconfig.web.json --noEmit`（0 错误）
- [ ] 若改动了 `skills/qqbot-dev`，已运行 `npm run experts:sync` 保持 WorkBuddy 包同步
- [ ] 已确认未提交 `local/`、`secrets.json`、`*.db`、`AppSecret`、API Key 或真实群聊内容
