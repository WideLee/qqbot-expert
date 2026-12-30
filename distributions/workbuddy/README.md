# WorkBuddy 专家包（qqbot-dev-expert）

本目录是 **WorkBuddy 平台适配包**，不重复维护领域知识。全部领域知识与规范统一维护在仓库根目录的 `skills/qqbot-dev/`（符合 `agentskills.io` 开放标准，同时兼容 Codex / DeepSeek Harness / Antigravity / Claude Code / Cursor / WorkBuddy）。

开源仓库：<https://github.com/WideLee/qqbot-expert>

## 构建产物

在仓库根目录执行：

```bash
npm run experts:sync
```

产物输出到 `distributions/workbuddy/dist/qqbot-dev-expert/`（同步包含 `.codebuddy-plugin/`、`agents/`、`avatars/qqbot-dev-expert.png` 与 `skills/qqbot-dev/`）。在 GitHub 打 `v*` Tag 时，Actions 会自动打包 `qqbot-dev-expert-workbuddy.zip` 并挂载到 [GitHub Releases](https://github.com/WideLee/qqbot-expert/releases)。
