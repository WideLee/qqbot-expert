# WebUI 设计规范（自包含 · 浅/暗双主题）

本规范完全自包含（不依赖外部文档）。AI 新增或修改管理端页面时必须遵守：

1. **像专业产品，不像说明书**：不要在页面标题、KPI 卡片、列表项下方写长段解释文字；信息通过清晰的层级、等宽数字（`tabular-nums`）与状态胶囊表达。
2. **标准布局骨架**：
   - 使用 `TopBar`（`48px` 高，左标题+状态徽章，右 1–2 个高频按钮）；
   - 使用全宽 `.toolbar` 放 `AppPillTabs` 与 `SearchInput`，**严禁把多标签页签塞进卡片标题栏挤碎标题**；
   - 日志/追踪/消息详情页优先使用 `.split-pane`（宽屏左右分栏 + 窄屏 `AppDrawer`）；
   - 会话中心（单聊/群聊双向对话）使用 IM 三栏 `.conv-shell`；
   - 设置页使用 `.settings-layout`（左侧竖向分组 + 右侧聚焦表单）。
3. **颜色令牌与双主题（Light / Dark）**：
   - 仅使用 `--ds-*` 三层语义变量（基础中性色 `--ds-neutral-*` → 语义角色 → 交互状态），**严禁在 CSS/TSX 中硬编码 `#hex` 颜色**。
   - 自动同时兼容 `:root` 浅色（QQBot 灰白清爽风）与 `[data-theme="dark"]` 暗色（黑曜石石板风），持久化于 `localStorage('qqbot_theme')`。
   - 静态信息卡片禁止 hover 灰底、位移或缩放；可点击行 hover 使用 `--ds-item-hover-bg`。
4. **标准公共组件清单**（Starter 与所有插件统一使用路径别名 `@/components/index`，源码位于 `packages/starter/web/components/index.tsx`）：
   - `AppButton`：`variant` 仅限 `'default' | 'primary' | 'outline' | 'ghost' | 'text' | 'danger' | 'danger-text'`；`size` 固定 `26 / 30 / 34px`（`small` / `medium` / `large` / `inline`）。
   - `AppCard`：`title`、`description`、`actions`（注意**不是** `extra`）、`flush`、`borderlessHeader`。
   - 其余常用：`TopBar`、`SearchInput`、`AppPillTabs`、`AppStatusBadge`、`AppKpiGrid`、`AppDrawer`、`AppEmptyState`、`AppInput`、`SecretInput`、`AppSwitch`、`AppTextarea`。
5. **图标与动效**：
   - 图标强制使用 `lucide-react`，禁止 AI 手绘 SVG；
   - 禁止 `transition: all`，必须显式声明过渡属性并尊重 `prefers-reduced-motion`。
6. **交付前校验**（Starter 仓库内）：运行 `npm run ui:check-colors` 和 `npm run ui:check-buttons`，并在浅色/暗色及宽窄屏下确认零挤压、零截断。
