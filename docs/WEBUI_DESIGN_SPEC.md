# WebUI 设计规范（浅/暗双主题 · 高信噪比控制台）

核心参考基准：
- **设计令牌与样式源码**：`packages/starter/web/styles/tokens.css` 与 `packages/starter/web/styles/buttons.css`
- **视觉与信息架构理念**：清爽灰白浅色主题 + 黑曜石石板暗色主题、可折叠侧边栏、固定 `48px` 顶栏、高密度专业 Bot 控制台（`仪表盘` / `数据统计` / `会话管理` / `事件与追踪` / `插件中心` / `定时任务` / `系统设置`）

## 1. 核心原则：像专业产品，不像说明书
- **去冗长文案**：禁止在标题、KPI 卡片、列表项下面堆砌整行解释性废话；用清晰结构、等宽数字（`tabular-nums`）、状态胶囊与图标说话。
- **固定 48px 顶栏（`TopBar`）**：左侧仅放页面标题 + 状态胶囊，右侧放 1–2 个高频操作按钮。
- **独立工具栏（`.toolbar`）**：所有 `AppPillTabs` 筛选、搜索框与批量操作必须独占一行全宽 `.toolbar`（支持 `flex-wrap`），**严禁塞在卡片标题右侧挤压标题文字**。
- **Master-Detail 左右分栏（`.split-pane`）**：事件流/日志排查页在宽屏（`≥1080px`）采用左列表 + 右侧粘性详情面板，窄屏降级为 `AppDrawer`。
- **IM 会话中心（`.conv-shell`）**：`会话管理` 统一承载单聊与群聊的会话列表、双向消息气泡（含 `@机器人` 标签与内嵌海报预览）与右侧群成员/用户资料同步面板。
- **可折叠侧边栏（`216px` / `58px`）**：导航分「控制台」与「业务应用」两组，带计数角标；底部提供浅色/暗色主题切换与折叠按钮。

## 2. 颜色令牌与双主题（Light / Dark）
- 单向三层依赖：基础色阶 `--ds-neutral-*` → 语义角色 → 组件交互状态。
- 支持 `:root`（浅色）与 `[data-theme="dark"]`（暗色），切换状态持久化到 `localStorage('qqbot_theme')`。
- 静态信息卡片禁止 hover 灰底、位移或缩放；可点击列表行 hover 使用 `--ds-item-hover-bg`，选中行使用 `--ds-table-selected-bg`。

## 3. 控件、排版与图标
- 按钮尺寸：小 / 中 / 大固定 `26 / 30 / 34px`，字号 `13px / 20px`；`AppButton` `variant` 仅限 `'default' | 'primary' | 'outline' | 'ghost' | 'text' | 'danger' | 'danger-text'`。
- `AppCard` 属性：`title`、`description`、`actions`、`flush`、`borderlessHeader`。
- 图标：**强制使用 `lucide-react`**，严禁 AI 手绘或拼接 SVG 图标路径。
- 密钥输入框默认掩码且永不回显明文；字数限制采用框内计数软限制。
- 动效：显式声明 CSS 过渡属性，禁止 `transition: all`，兼容 `prefers-reduced-motion: reduce`。

## 4. 自动化检查门禁
- `npm run ui:check-colors`（校验 `:root` 与 `[data-theme="dark"]` 双块依赖图）
- `npm run ui:check-buttons`（校验无 `transition: all` 与非法 `.btn` 覆盖）
