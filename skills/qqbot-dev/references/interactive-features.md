# 高级交互能力与多插件路由指南

> 本文覆盖 **内嵌互动按钮（`keyboard`）**、**单聊底部自定义菜单（`/v2/menu`）**、**快捷指令面板（`/v2/panels`）** 的使用时机、确认规范、可直接复用的代码范式，以及底座 `BotRuntime` 的**多插件事件路由机制**。

---

## 1. 使用前确认原则（硬规则）

快捷指令面板（`/v2/panels`）与单聊底部自定义菜单（`/v2/menu`）属于**机器人全局或群级常驻入口配置**：多个插件共享同一份配额（菜单 10 项、面板 20 个），且直接改动用户在 QQ 聊天窗口里看到的界面。

- **严禁未经确认擅自写入或覆盖**全局菜单或指令面板。
- 开发或安装**指令型触发**的机器人/插件时，在阶段 1 聊需求（或安装完成交付前）主动用大白话选择题问用户：
  > “这个功能主要靠发指令触发，要不要顺手帮你把快捷入口配好？（直接回选项或‘按推荐来’）
  > - **A. 配好 `/` 快捷指令面板（推荐）**：在输入框打 `/` 就能直接点选指令，不用背口令
  > - **B. 单聊再加一个底部自定义菜单**：私聊底部常驻按钮，一点就发指令
  > - **C. 消息下方带一键操作按钮**：比如投票、确认、翻页、重新生成
  > - **D. 先不配，只用文字指令**”
- 同步已有菜单/面板前，先调 `getMenu()` / `listPanels(scope)` 查看现有项，保留用户已配置的条目做合并，不要整表粗暴覆盖。

---

## 2. 能力选型速查表

| 能力 | 适用场景 | 生效范围 | 核心限制 |
|---|---|---|---|
| **内嵌互动按钮（`keyboard`）** | 投票、确认/取消、翻页、重新生成、点赞反馈、快捷跳转 | 单聊 + 群聊（**需随 `msg_type: 2` Markdown 发送**） | 单条消息最多 **5 行 × 5 个按钮**；`style` 支持 `0/1/3/4`；回调按钮必须及时 ACK |
| **快捷指令面板（`/v2/panels`）** | 高频指令免记忆（用户打 `/` 弹出列表直接点） | 单聊（`c2c`）+ 群聊（`group`）+ 频道 | 单机器人最多 **20 个面板 × 20 项**；支持全量或指定群/用户（`target_type: 'specific'`） |
| **单聊底部自定义菜单（`/v2/menu`）** | 私聊常驻导航（帮助、我的账单、跳转后台等） | **仅单聊（C2C）全局生效** | 最多 **10 项**（名称 ≤10 字符，1 中文算 2），二级 ≤5 项，链接须 `https://`，限频 **5 QPM** |
| **图文卡片 / Markdown / 引用** | 榜单、报表、带图通知、结构化信息、上下文引用 | 单聊 + 群聊 | Markdown 不能与 `content`/`ark` 同时传；图片素材走 `qqbot-media://`；`msg_type: 8` `tuwen` 需公网可转存 `https://` 图片（失败可报 `50035007`）；引用回复通过 `ext_info.ref_idx` 传入 `message_reference.message_id` |

---

## 3. 内嵌键盘 / 互动按钮（`keyboard` + `INTERACTION_CREATE`）

> **踩坑提醒（已实机验证）**：**内嵌按钮 `keyboard` 必须搭配 `msg_type: 2`（Markdown）发送！** 若挂在 `msg_type: 0`（纯文本）上，开放平台可能返回 `200 OK` 但 QQ 客户端不会展示按钮。使用 `@qqbot/sdk` 的 `ReplySession.text(content, { keyboard })` 会自动升级为 `msg_type: 2` 避免踩坑；直接调 `sendGroupMessage` / `sendC2CMessage` 时请显式传 `msg_type: 2` 和 `markdown: { content }`。

### 3.1 发送带按钮的消息

- `button.render_data.style`：`0` 灰线框 / `1` 蓝线框 / `3` 白底红字 / `4` 蓝底白字。
- `button.group_id`：同一分组内仅当 `action.type = 1` 时有效，任一按钮被操作后同组其他按钮置灰不可点。
- `button.action.type` 三种类型：
  - `0`：跳转 URL（`data` 填 `https://...`）
  - `1`：回调按钮（点击后推送 `INTERACTION_CREATE` 给机器人）
  - `2`：填入指令（`enter: true` 仅单聊生效，直接发送；`false` 仅填进输入框）
- `button.action.modal`：点击前弹出二次确认弹窗（`content` ≤40 字符且不含 URL，`confirm_text` / `cancel_text` ≤4 字符）。
- `button.action.permission.type`：`0` 指定用户 / `1` 仅管理员 / `2` 所有人可点 / `3` 指定身份组（仅频道）。

```ts
import type { KeyboardPayload } from '@qqbot/sdk';

export const pollKeyboard: KeyboardPayload = {
  content: {
    rows: [
      {
        buttons: [
          {
            id: 'poll_yes',
            render_data: { label: '赞成', visited_label: '已赞成', style: 4 },
            action: {
              type: 1,
              permission: { type: 2 },
              // 约定：统一带 `<pluginId>:` 前缀，防止多插件回调冲突
              data: 'group-poll:vote:yes',
              unsupport_tips: '请升级最新版 QQ 后使用按钮投票',
              modal: { content: '确认投赞成票？', confirm_text: '确认', cancel_text: '取消' },
            },
          },
          {
            id: 'poll_help',
            render_data: { label: '查看规则', style: 1 },
            action: {
              type: 2,
              permission: { type: 2 },
              data: '/投票 帮助',
              enter: true,
            },
          },
        ],
      },
    ],
  },
};

// 发送时务必使用 msg_type: 2 (Markdown)
await ctx.getClient().sendGroupMessage(groupOpenid, {
  msg_type: 2,
  markdown: { content: '### 请参与本群投票' },
  keyboard: pollKeyboard,
  msg_id: msgId,
  msg_seq: 1,
});
```

### 3.2 处理回调（必须先 ACK！）

收到 `INTERACTION_CREATE` 后，**必须先调 `replyInteraction(interactionId, 0)`** 告知平台已收到（否则用户手机端按钮会一直转圈），再用 `event_id` 回复结果（不占被动 `msg_id` 次数）。

```ts
if (event.eventType === 'INTERACTION_CREATE') {
  const client = ctx.getClient();
  const data = event.data as {
    id?: string;
    type?: number;
    group_openid?: string;
    user_openid?: string;
    data?: { resolved?: { button_data?: string } };
  };
  const buttonData = data.data?.resolved?.button_data ?? '';
  if (!buttonData.startsWith('group-poll:')) return null; // 不归本插件，放行给其他插件

  if (data.id && (data.type === undefined || data.type === 11 || data.type === 12)) {
    await client.callGracefully(() => client.replyInteraction(data.id!, 0));
  }
  const reply = data.group_openid
    ? client.createReplySession({ scope: 'group', targetId: data.group_openid, eventId: data.id })
    : data.user_openid
      ? client.createReplySession({ scope: 'c2c', targetId: data.user_openid, eventId: data.id })
      : null;
  if (reply) {
    await reply.text(data.group_openid ? '投票已记录！' : '操作已记录！');
  }
  return { decision: 'replied', summary: `处理按钮回调: ${buttonData}` };
}
```

---

## 4. 单聊底部自定义菜单（`GET/PUT /v2/menu`）

- 仅在 **C2C 单聊** 生效（群聊没有底部菜单，群聊请用下面的指令面板 `/v2/panels`）。
- 同步时机：仅在**用户确认 + 已完成扫码绑定**后同步一次（或在管理端提供「同步菜单」按钮手动触发），**绝不要在每条消息回调里重复调用**（限频 `5 QPM`）。

```ts
// 同步前先读现有菜单，避免粗暴覆盖用户原有菜单项
const client = ctx.getClient();
const current = await client.callGracefully(() => client.menu.getMenu());
const existingItems = current.ok ? (current.data?.menu?.items ?? []) : [];

// 合并去重后写入（总项数 <= 10，名称 <= 10 字符，1 中文算 2）
const nextItems = [
  ...existingItems.filter((item) => item.name !== '记账'),
  {
    name: '记账',
    type: 'menu',
    sub_menu_items: [
      { name: '本月账单', type: 'send_message', send_message: '账单' },
      { name: '使用帮助', type: 'send_message', send_message: '帮助' },
    ],
  },
].slice(0, 10);

await client.menu.putMenu({ menu: { items: nextItems } });
```

---

## 5. 快捷指令面板（`/v2/panels`）

用户在输入框敲 `/` 即可弹出快捷指令列表并点选发送；单聊与群聊均适用，还能用 `target_type: 'specific'` 仅对指定测试群/用户生效。

```ts
const client = ctx.getClient();
const existing = await client.menu.listPanels('group');
const panel = {
  items: [
    { name: '/投票', desc: '发起群内按钮投票', type: 'command', command: '/投票' },
    { name: '/截止', desc: '结束当前投票并统计', type: 'command', command: '/截止', only_admin: true },
  ],
  remark: 'group-poll',
};

const matched = existing.records.find((r) => r.panel.remark === 'group-poll');
if (matched) {
  await client.menu.updatePanel(matched.panel_id, { panel });
} else {
  await client.menu.createPanel({
    scope: 'group',
    target_type: 'all', // 灰度测试可改 'specific' 并传 group_openids: [...]
    panel,
  });
}
```

---

## 6. 多插件事件路由与防冲突规范

Starter 内核（`BotRuntime`）按以下确定性顺序分发每一条入站事件：

1. **排序规则**：所有已启用的插件按 `priority` **升序**排列（默认 `100`）；`priority` 相同时按插件 `id` 字典序排列。
2. **第一阶段 `beforeEvent`（中间件）**：
   - 按顺序执行全部已注册的 `beforeEvent`（适合做去重、鉴权、黑白名单、消息归档或统一改写）。
   - 返回 `{ event }` 可继续传递改写后的事件；返回 `{ continue: false, outcome }` 则**立即终止**后续派发。
3. **第二阶段 `onEvent`（区分旁听与消费，防止重复回复）**：
   - 按 `priority` 升序逐个调用 `onEvent(event)`。
   - **返回 `null` / `undefined`**：不归本插件处理，继续交给下一个插件。
   - **返回 `decision: 'recorded'`（旁听归档）**：默认**不阻断**，内核记录事件后继续向后续插件派发（除非显式传 `stopPropagation: true`）。
   - **返回 `decision: 'replied'`（已回复消费）**：默认**停止向后冒泡**（除非显式传 `stopPropagation: false`），确保同一条消息不会触发多个插件重复回复。
4. **第三阶段 内核统一兜底帮助（避免多插件兜底打架）**：
   - 插件可在 `qqbot-plugin.json` 中声明可选字段：
     - `commands`: `[{ command, desc, example?, scope?: 'c2c' | 'group' | 'all' }]`（**同样可直接复用至 `/v2/panels` 快捷指令面板，先经用户确认**）
     - `buttonPrefix`: 推荐 `<pluginId>:`（互动按钮回调命名空间）
     - `helpSummary`: 一句话功能摘要
   - 当用户发来 `C2C_MESSAGE_CREATE` 或 `GROUP_AT_MESSAGE_CREATE`、且所有已启用插件都未 `replied` 时，内核会自动聚合已启用插件声明的 `commands` / `helpSummary`，统一被动回复一条简洁帮助指引（群内未 `@` 的普通消息保持静默）。
5. **防冲突约定（必守）**：
   - **指令型插件**：通过明确的指令词或前缀匹配（如 `/投票`、`记账`、`总结`），不要吞掉不相关的普通文本。
   - **互动按钮回调**：`INTERACTION_CREATE` 统一通过 `button_data` 的 `<pluginId>:` 前缀路由，不匹配立即返回 `null`。
   - **通用 AI 陪聊插件**：把 `priority` 设为较大值（例如 `900`），确保具体指令插件先命中。
   - **群聊旁听（未 `@`）**：全量群消息未命中触发规则时返回 `null` 或 `recorded`，保持群聊安静。

---

## 7. 消息回复优先级护栏（被动优先、主动兜底）

响应用户消息、按钮回调、进群事件时，**一律优先使用 `@qqbot/sdk` 的 `ReplySession` 走被动回复**：

1. **优先级顺序**：`msg_id` 被动回复 → `event_id` 事件回复（如按钮回调 `INTERACTION_CREATE`、进群事件）→ 主动消息。
2. **主动消息不附带多余 `msg_seq`**：`ReplySession.anchorFields()` 在既无 `msgId` 也无 `eventId` 时返回空对象 `{}`，避免把被动参数混入主动发送。
3. **何时才用主动消息**：仅限**定时推送、后台告警/异步通知**，或被动回复窗口过期（`40034005`）需降级时；所有主动发送务必包裹 `client.callGracefully()`，对 `40034105`（群主动发言未开）/ `40054013`（用户关闭主动消息）做柔性降级。

---

## 8. 戳一戳事件（Nudge，`message_type === 104`）

QQBot API v2 会把单聊/群聊戳一戳包装在既有消息事件中下发（无需额外订阅新 Intent），特征为 `message_type === 104`、`content` 为戳一戳文案，且携带 `nudge.{ from, to, action }`。

### 3 种模式 / 4 个实测情形（2027-01-02 真机实测验证）

| 场景 | 实际推送事件 | `nudge.to` 特征 | `isTargetingBot` 判定方式 |
|---|---|---|---|
| 单聊戳机器人 | `C2C_MESSAGE_CREATE` | **无 `is_you` / `bot` 字段** | `to.openid !== from.openid` |
| 群仅 `@` 模式（`only_mention`）戳机器人 | `GROUP_AT_MESSAGE_CREATE` | `bot: true, is_you: true` | 优先取 `to.is_you`（`true`） |
| 群全量模式（`all`）戳机器人 | **`GROUP_MESSAGE_CREATE`（不是 `GROUP_AT_MESSAGE_CREATE`！）** | `bot: true, is_you: true` | 优先取 `to.is_you`（`true`） |
| 群全量模式（`all`）成员互戳 | `GROUP_MESSAGE_CREATE` | `is_you: false` | 优先取 `to.is_you`（`false`） |

- **SDK 工具**：`InboundMessageType.NUDGE`（`104`）、`isNudgeMessage(data)`、`parseNudgeEvent(data, eventType)`。
- **Starter 运行时**：`IncomingBotEvent` 已预解析 `event.nudge?: ParsedNudgeEvent`；未处理的戳一戳事件**不会触发内核统一兜底帮助**（记录为 `ignored`），并在会话记录中以 `msgType: 104` 归档及展示「戳一戳」标签（群全量模式下戳机器人时 `isAtBot` 也会标为 `true`）。
- **核心避坑**：
  1. **切勿写死 `eventType === 'GROUP_AT_MESSAGE_CREATE'`** —— 群开启「接收所有消息」（`recv_msg_setting: "all"`）后，戳机器人本身会改走 `GROUP_MESSAGE_CREATE`，必须统一判断 `ev.nudge?.isTargetingBot`；
  2. 支持全量群聊模式的插件请在 `qqbot-plugin.json` 的 `capabilities.optional` 中声明 `GROUP_MESSAGE_CREATE`；
  3. 成员互戳或单聊戳自己时 `isTargetingBot` 为 `false`，返回 `null` 或 `recorded` 以免误打扰。

```ts
onEvent: async (ev) => {
  if (!ev.nudge || !ev.nudge.isTargetingBot) return null;
  const reply = ctx.getClient().createReplySession({
    scope: ev.nudge.scene,
    targetId: ev.nudge.scene === 'group' ? ev.nudge.groupOpenid! : ev.nudge.from.openid,
    msgId: ev.nudge.msgId,
  });
  const sent = await reply.text(`别戳啦，${ev.nudge.from.name}！`);
  return { decision: 'replied', outboundMsgId: sent.id, summary: '回复戳一戳' };
}
```

- **无头仿真测试**：`simulator.injectC2CNudge(...)`（支持 `toSelf`）与 `simulator.injectGroupNudge(...)`（支持 `targetIsBot: true | false` 以及 `isAt: false` 模拟群全量模式戳机器人）。

