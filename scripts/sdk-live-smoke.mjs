#!/usr/bin/env node
/**
 * Real QQBot OpenAPI live smoke tester.
 * Default mode is strictly READ-ONLY (safe, zero side effects).
 * Write operations require `--write` plus explicit `--test-*` flags.
 * AppSecret is never printed or persisted.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import zlib from 'node:zlib';

const rootDir = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);

function hasFlag(flag) {
  return args.includes(flag);
}
function getFlagValue(flag, fallback = '') {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] && !args[idx + 1].startsWith('--') ? args[idx + 1] : fallback;
}

if (hasFlag('--help') || hasFlag('-h')) {
  console.log(`
QQBot SDK 真实接口联调脚本 (npm run sdk:smoke)

默认只跑只读安全检查（不会发消息、不改菜单/面板、不上传素材）：
  npm run sdk:smoke
  npm run sdk:smoke -- --user <user_openid> --group <group_openid> --member <member_openid>
  npm run sdk:smoke -- --test-ws
  npm run sdk:smoke -- --app-id <id> --app-secret <secret> --json

可选写入测试（必须同时传 --write，其中测试面板与 --test-media-md 素材会自动清理无残留；--test-formats 会保留 1 张 320×120 展示图供肉眼查验）：
  npm run sdk:smoke -- --write --test-media-md
  npm run sdk:smoke -- --write --test-panel --group <group_openid>
  npm run sdk:smoke -- --write --test-message --group <group_openid> [--test-recall]
  npm run sdk:smoke -- --write --test-formats --group <group_openid>
  npm run sdk:smoke -- --write --test-media-send --group <group_openid>

凭证自动发现顺序：CLI 参数 > 环境变量 (QQBOT_APP_ID / QQBOT_APP_SECRET) > packages/starter/local/ (qqbot.db + secrets.json)
`);
  process.exit(0);
}

function makeSolidPng(width = 16, height = 16, r = 0, g = 153, b = 255) {
  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let j = 0; j < 8; j += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    crcTable[i] = c >>> 0;
  }
  const crc32 = (buf) => {
    let crc = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) {
      crc = crcTable[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const typeBuf = Buffer.from(type, 'ascii');
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([len, typeBuf, data, crcBuf]);
  };
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const rowSize = 1 + width * 3;
  const raw = Buffer.alloc(rowSize * height);
  for (let y = 0; y < height; y += 1) {
    const off = y * rowSize;
    raw[off] = 0;
    for (let x = 0; x < width; x += 1) {
      raw[off + 1 + x * 3] = r;
      raw[off + 1 + x * 3 + 1] = g;
      raw[off + 1 + x * 3 + 2] = b;
    }
  }
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

function makeBannerPng(width = 320, height = 120) {
  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let j = 0; j < 8; j += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    crcTable[i] = c >>> 0;
  }
  const crc32 = (buf) => {
    let crc = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) {
      crc = crcTable[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const typeBuf = Buffer.from(type, 'ascii');
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([len, typeBuf, data, crcBuf]);
  };
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const rowSize = 1 + width * 3;
  const raw = Buffer.alloc(rowSize * height);
  for (let y = 0; y < height; y += 1) {
    const off = y * rowSize;
    raw[off] = 0;
    for (let x = 0; x < width; x += 1) {
      const t = x / Math.max(1, width - 1);
      const stripe = ((x + y) % 40) < 10 ? 18 : 0;
      const border = x < 4 || x >= width - 4 || y < 4 || y >= height - 4;
      const r = border ? 255 : Math.min(255, Math.round(14 + t * 90) + stripe);
      const g = border ? 255 : Math.min(255, Math.round(125 + (1 - y / height) * 80) + stripe);
      const b = border ? 255 : Math.min(255, Math.round(235 + t * 20));
      raw[off + 1 + x * 3] = r;
      raw[off + 1 + x * 3 + 1] = g;
      raw[off + 1 + x * 3 + 2] = b;
    }
  }
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

function loadLocalCredentials() {
  const localDir = process.env.LOCAL_DIR
    ? path.resolve(process.env.LOCAL_DIR)
    : path.join(rootDir, 'packages/starter/local');
  const dbPath = process.env.DB_PATH ?? path.join(localDir, 'qqbot.db');
  const secretsPath = process.env.SECRETS_PATH ?? path.join(localDir, 'secrets.json');

  let appId = '';
  let appSecret = '';

  if (fs.existsSync(secretsPath)) {
    try {
      const secrets = JSON.parse(fs.readFileSync(secretsPath, 'utf8'));
      appSecret = String(secrets.qqbot_app_secret ?? secrets.QQBOT_APP_SECRET ?? '').trim();
    } catch {
      // ignore parse error
    }
  }
  if (fs.existsSync(dbPath)) {
    try {
      const db = new DatabaseSync(dbPath, { readOnly: true });
      const row = db
        .prepare("SELECT value_json FROM module_kv WHERE namespace = 'core' AND key = 'runtime_config'")
        .get();
      if (row?.value_json) {
        const cfg = JSON.parse(String(row.value_json));
        appId = String(cfg.appId ?? '').trim();
      }
      db.close();
    } catch {
      // ignore db read error
    }
  }
  return { appId, appSecret };
}

const localCreds = loadLocalCredentials();
const appId = getFlagValue('--app-id') || process.env.QQBOT_APP_ID || localCreds.appId;
const appSecret = getFlagValue('--app-secret') || process.env.QQBOT_APP_SECRET || localCreds.appSecret;
const userOpenid = getFlagValue('--user');
const groupOpenid = getFlagValue('--group');
const memberOpenid = getFlagValue('--member');
const isJson = hasFlag('--json');
const allowWrite = hasFlag('--write');

if (!appId || !appSecret) {
  const payload = {
    ok: false,
    error: 'MISSING_CREDENTIALS',
    message: '未检测到本地 QQ 机器人凭证。请先运行 npm run login:chat 完成扫码绑定，或通过 --app-id / --app-secret 或环境变量传入。',
  };
  if (isJson) {
    console.log(JSON.stringify(payload, null, 2));
  } else {
    console.error(`[sdk:smoke] ${payload.message}`);
  }
  process.exit(1);
}

const sdkEntry = path.join(rootDir, 'packages/sdk/dist/src/index.js');
if (!fs.existsSync(sdkEntry)) {
  console.error('[sdk:smoke] 请先构建 @qqbot/sdk：npm run build -w @qqbot/sdk');
  process.exit(1);
}

const { QQBotClient, WebSocketTransport } = await import(pathToFileURL(sdkEntry).href);
const client = new QQBotClient({ appId, clientSecret: appSecret, maxRetries: 1 });

const results = [];
async function probe(name, fn, { critical = false } = {}) {
  const t0 = Date.now();
  const res = await client.callGracefully(fn);
  const latencyMs = Date.now() - t0;
  if (res.ok) {
    results.push({ name, status: 'PASS', latencyMs, detail: 'ok' });
    return res.data;
  }
  const status = critical ? 'FAIL' : 'GRACEFUL';
  const rawMessage = res.message || '';
  const hint = res.diagnosis?.userHint || '';
  const detail = [rawMessage, hint && hint !== rawMessage ? `(${hint})` : ''].filter(Boolean).join(' ') || 'error';
  results.push({
    name,
    status,
    latencyMs,
    errCode: res.errCode ?? null,
    httpStatus: res.httpStatus ?? null,
    traceId: res.traceId ?? null,
    rawMessage,
    detail,
  });
  return null;
}

// ── Read-only safe checks ──
await probe('getAccessToken', () => client.getAccessToken(true), { critical: true });
const botInfo = await probe('getBotInfo (/users/@me)', () => client.getBotInfo(), { critical: true });
await probe('getGatewayUrl (/gateway)', () => client.getGatewayUrl(), { critical: true });
await probe('generateUrlLink (/v2/generate_url_link)', () => client.generateUrlLink('smoke'));
await probe('getUserGuilds (/users/@me/guilds)', () => client.getUserGuilds());
await probe('menu.getMenu (GET /v2/menu)', () => client.menu.getMenu());
await probe('menu.listPanels(c2c)', () => client.menu.listPanels('c2c'));
await probe('menu.listPanels(group)', () => client.menu.listPanels('group'));
await probe('media.listMarkdownImages', () => client.media.listMarkdownImages());

if (userOpenid) {
  await probe('getUserInfo', () => client.getUserInfo(userOpenid));
}
if (groupOpenid) {
  await probe('getGroupInfo', () => client.getGroupInfo(groupOpenid));
  await probe('getGroupBotState', () => client.getGroupBotState(groupOpenid));
  await probe('getGroupAnnounces', () => client.getGroupAnnounces(groupOpenid, { limit: 10 }));
  await probe('getGroupMembers', () => client.getGroupMembers(groupOpenid));
  if (memberOpenid) {
    await probe('getGroupMember', () => client.getGroupMember(groupOpenid, memberOpenid));
  }
  await probe('getGroupBlacklist', () => client.getGroupBlacklist(groupOpenid));
  await probe('getGroupMuteSetting', () => client.getGroupMuteSetting(groupOpenid));
  await probe('listGroupJoinRequests', () => client.group.listJoinRequests(groupOpenid, { limit: 10 }));
  await probe('listJoinApprovalStrategies', () => client.group.listJoinStrategies());
}

// ── Optional WebSocket Gateway READY handshake check ──
if (hasFlag('--test-ws')) {
  const t0 = Date.now();
  let wsDone = false;
  let transport;
  const wsOutcome = await new Promise((resolve) => {
    const finish = (outcome) => {
      if (wsDone) return;
      wsDone = true;
      clearTimeout(timer);
      resolve(outcome);
    };
    const timer = setTimeout(() => {
      finish({ status: 'FAIL', detail: 'WebSocket IDENTIFY/READY timed out after 8000ms' });
    }, 8000);

    transport = new WebSocketTransport({
      client,
      firstHeartbeatJitter: false,
      onReady: (info) => {
        finish({
          status: 'PASS',
          detail: `READY session=${String(info?.sessionId ?? '').slice(0, 10)}... ua=${client.getUserAgent()}`,
        });
      },
      onDisconnected: (ev) => {
        if (ev?.fatal) {
          finish({ status: 'FAIL', detail: `Fatal WS close code=${ev.code} reason=${ev.reason || ''}` });
        }
      },
      onError: (err) => {
        finish({ status: 'FAIL', detail: err instanceof Error ? err.message : String(err) });
      },
    });
    transport.start(async () => {}).catch((err) => {
      finish({ status: 'FAIL', detail: err instanceof Error ? err.message : String(err) });
    });
  });
  try {
    await transport?.stop();
  } catch {
    // ignore stop error
  }
  results.push({
    name: 'ws: WebSocketTransport READY',
    status: wsOutcome.status,
    latencyMs: Date.now() - t0,
    detail: wsOutcome.detail,
  });
}

// ── Opt-in write checks (only with --write) ──
if (allowWrite && hasFlag('--test-media-md')) {
  const png16 = makeSolidPng(16, 16, 0, 153, 255);
  const uploaded = await probe('write: media.uploadMarkdownImage', () =>
    client.media.uploadMarkdownImage({ buffer: png16, fileName: 'sdk-smoke.png', contentType: 'image/png' }),
  );
  if (uploaded?.image_id) {
    await probe('write: media.listMarkdownImages (verify)', () => client.media.listMarkdownImages());
    await probe('write: media.deleteMarkdownImage (cleanup)', () =>
      client.media.deleteMarkdownImage(uploaded.image_id),
    );
  }
}

if (allowWrite && hasFlag('--test-panel')) {
  const scope = groupOpenid ? 'group' : userOpenid ? 'c2c' : '';
  if (!scope) {
    results.push({ name: 'write: menu.createPanel', status: 'SKIP', latencyMs: 0, detail: '需要配合 --group 或 --user' });
  } else {
    const created = await probe(`write: menu.createPanel (${scope}, specific)`, () =>
      client.menu.createPanel({
        scope,
        target_type: 'specific',
        ...(groupOpenid ? { group_openids: [groupOpenid] } : { user_openids: [userOpenid] }),
        panel: {
          items: [{ name: '/smoke', desc: 'SDK联调临时项', type: 'command', command: '/smoke' }],
          remark: 'qqbot-sdk-smoke-temp',
        },
      }),
    );
    if (created?.panel_id) {
      await probe('write: menu.getPanel', () => client.menu.getPanel(created.panel_id));
      await probe('write: menu.updatePanel', () =>
        client.menu.updatePanel(created.panel_id, {
          panel: { items: [{ name: '/smoke2', desc: 'SDK联调临时项', type: 'command', command: '/smoke2' }] },
        }),
      );
      await probe('write: menu.updatePanelTarget', () =>
        client.menu.updatePanelTarget(created.panel_id, {
          op: 'add',
          ...(groupOpenid ? { group_openids: [groupOpenid] } : { user_openids: [userOpenid] }),
        }),
      );
      await probe('write: menu.deletePanel (cleanup)', () => client.menu.deletePanel(created.panel_id));
    }
  }
}

if (allowWrite && hasFlag('--test-message')) {
  const keyboard = {
    content: {
      rows: [
        {
          buttons: [
            {
              id: 'smoke_cb',
              render_data: { label: '回调测试', visited_label: '已点击', style: 1 },
              action: { type: 1, permission: { type: 2 }, data: 'sdk-smoke:ping' },
            },
            {
              id: 'smoke_cmd',
              render_data: { label: '填入命令', style: 0 },
              action: { type: 2, permission: { type: 2 }, data: '/help', enter: false },
            },
          ],
        },
      ],
    },
  };
  if (userOpenid) {
    await probe('write: sendC2CMessage (md + keyboard)', () =>
      client.sendC2CMessage(userOpenid, {
        msg_type: 2,
        markdown: { content: '## QQBot SDK 联调测试\n\n使用 **Markdown (msg_type=2)** 携带内嵌互动按钮：' },
        keyboard,
      }),
    );
    if (hasFlag('--test-recall')) {
      const recallTarget = await probe('write: sendC2CMessage (for recall)', () =>
        client.sendC2CMessage(userOpenid, { msg_type: 0, content: 'QQBot SDK 撤回自检消息' }),
      );
      if (recallTarget?.id) {
        await probe('write: recallC2CMessage', () => client.recallC2CMessage(userOpenid, recallTarget.id));
      }
    }
  } else if (groupOpenid) {
    await probe('write: sendGroupMessage (md + keyboard)', () =>
      client.sendGroupMessage(groupOpenid, {
        msg_type: 2,
        markdown: { content: '## QQBot SDK 联调测试\n\n使用 **Markdown (msg_type=2)** 携带内嵌互动按钮：' },
        keyboard,
      }),
    );
    if (hasFlag('--test-recall')) {
      const recallTarget = await probe('write: sendGroupMessage (for recall)', () =>
        client.sendGroupMessage(groupOpenid, { msg_type: 0, content: 'QQBot SDK 撤回自检消息' }),
      );
      if (recallTarget?.id) {
        await probe('write: recallGroupMessage', () => client.recallGroupMessage(groupOpenid, recallTarget.id));
      }
    }
  } else {
    results.push({ name: 'write: sendMessage', status: 'SKIP', latencyMs: 0, detail: '需要配合 --user 或 --group' });
  }
}

if (allowWrite && hasFlag('--test-formats')) {
  const targetScope = groupOpenid ? 'group' : userOpenid ? 'c2c' : '';
  const targetId = groupOpenid || userOpenid;
  if (!targetScope || !targetId) {
    results.push({ name: 'write: --test-formats', status: 'SKIP', latencyMs: 0, detail: '需要配合 --group 或 --user' });
  } else {
    const sendFmt = (payload) =>
      targetScope === 'group'
        ? client.sendGroupMessage(targetId, payload)
        : client.sendC2CMessage(targetId, payload);

    // 1. Markdown (msg_type=2) + inline keyboard (styles 0/1/3/4, callback + modal, command)
    const msg1 = await probe('format: msg_type=2 md + keyboard (style 0/1/3/4 + modal)', () =>
      sendFmt({
        msg_type: 2,
        markdown: {
          content: '### 格式 1：Markdown + 内嵌按钮\n\n- 蓝底白字 `style=4` 回调（含二次确认弹窗）\n- 蓝线框 `style=1` 指令填入\n- 灰线框 `style=0` / 白底红字 `style=3` 回调',
        },
        keyboard: {
          content: {
            rows: [
              {
                buttons: [
                  {
                    id: 'fmt_cb_modal',
                    render_data: { label: '确认回调', visited_label: '已点击', style: 4 },
                    action: {
                      type: 1,
                      permission: { type: 2 },
                      data: 'sdk-smoke:confirm',
                      modal: { content: '确认触发 SDK 回调测试？', confirm_text: '确认', cancel_text: '取消' },
                    },
                  },
                  {
                    id: 'fmt_cmd',
                    render_data: { label: '填入指令', style: 1 },
                    action: { type: 2, permission: { type: 2 }, data: '/help', enter: false },
                  },
                ],
              },
              {
                buttons: [
                  {
                    id: 'fmt_gray',
                    render_data: { label: '灰线按钮', style: 0 },
                    action: { type: 1, permission: { type: 2 }, data: 'sdk-smoke:gray' },
                  },
                  {
                    id: 'fmt_red',
                    render_data: { label: '红字警示', style: 3 },
                    action: { type: 1, permission: { type: 2 }, data: 'sdk-smoke:warn' },
                  },
                ],
              },
            ],
          },
        },
      }),
    );

    // 2. Markdown (msg_type=2) + URL jump button (type=0, isolated)
    await probe('format: msg_type=2 md + jump url button (type=0)', () =>
      sendFmt({
        msg_type: 2,
        markdown: { content: '### 格式 2：Markdown + 跳转按钮\n点击下方按钮打开 QQBot API v2 文档：' },
        keyboard: {
          content: {
            rows: [
              {
                buttons: [
                  {
                    id: 'fmt_url',
                    render_data: { label: '查看官网文档', style: 1 },
                    action: {
                      type: 0,
                      permission: { type: 2 },
                      data: 'https://bot.q.qq.com/wiki/develop/api-v2/',
                    },
                  },
                ],
              },
            ],
          },
        },
      }),
    );

    // 3. Markdown rich formatting + qqbot-media:// image (kept so user can inspect rendering)
    const bannerPng = makeBannerPng(320, 120);
    const mdImg = await probe('format: uploadMarkdownImage (320x120 banner)', () =>
      client.media.uploadMarkdownImage({
        buffer: bannerPng,
        fileName: 'sdk-banner.png',
        contentType: 'image/png',
      }),
    );
    if (mdImg?.url) {
      await probe(`format: msg_type=2 rich md + qqbot-media:// (image_id=${mdImg.image_id})`, () =>
        sendFmt({
          msg_type: 2,
          markdown: {
            content: [
              '# 格式 3：Markdown 富排版',
              '## 子标题与文字样式',
              '**加粗** / _斜体_ / ~~删除线~~ / [🔗QQ开放平台](https://bot.q.qq.com/wiki/develop/api-v2/)',
              '> 这是一段块引用内容',
              '',
              '- 无序列表项 A',
              '- 无序列表项 B',
              '***',
              `![SDK测试图 #320px #120px](${mdImg.url})`,
            ].join('\n'),
            force_verify_image_resource: true,
          },
        }),
      );
    }

    // 4. Rich media image (msg_type=7) & file (msg_type=7)
    await probe('format: msg_type=7 image (320x120 PNG)', () =>
      client.sendImage(targetScope, targetId, { kind: 'buffer', buffer: bannerPng, fileName: 'sdk-image.png' }),
    );
    await probe('format: msg_type=7 file (qqbot-sdk-smoke.txt)', () =>
      client.sendFile(targetScope, targetId, {
        kind: 'buffer',
        buffer: Buffer.from('QQBotExpert SDK 富媒体文件发送测试。\n时间：' + new Date().toISOString() + '\n', 'utf8'),
        fileName: 'qqbot-sdk-smoke.txt',
      }),
    );

    // 5. Tuwen card (msg_type=8)
    const picUrl = (botInfo?.avatar && botInfo.avatar.startsWith('https://'))
      ? botInfo.avatar
      : 'https://q.qq.com/favicon.ico';
    await probe('format: msg_type=8 tuwen card', () =>
      sendFmt({
        msg_type: 8,
        card: {
          type: 'tuwen',
          content: {
            title: 'QQBot API v2 图文卡片测试',
            description: '验证 msg_type=8 图文卡片（type: tuwen）在群聊/单聊的展示效果。',
            url: 'https://bot.q.qq.com/wiki/develop/api-v2/',
            pic_url: picUrl,
          },
        },
      }),
    );

    // 6. Message reference (quote) using ext_info.ref_idx from message #1
    const refIdx = msg1?.ext_info?.ref_idx;
    if (refIdx) {
      await probe('format: msg_type=0 + message_reference (quote)', () =>
        sendFmt({
          msg_type: 0,
          content: '格式 6：这是一条引用回复「格式 1」的消息（基于 ext_info.ref_idx）。',
          message_reference: { message_id: refIdx },
        }),
      );
    } else {
      results.push({
        name: 'format: msg_type=0 + message_reference (quote)',
        status: 'SKIP',
        latencyMs: 0,
        detail: '格式 1 响应未返回 ext_info.ref_idx',
      });
    }
  }
}

if (allowWrite && hasFlag('--test-media-send')) {
  const png16 = makeSolidPng(16, 16, 0, 153, 255);
  if (userOpenid) {
    await probe('write: c2c.sendImage (uploadMediaAuto)', () =>
      client.c2c.sendImage(userOpenid, { kind: 'buffer', buffer: png16, fileName: 'sdk-smoke.png' }),
    );
  } else if (groupOpenid) {
    await probe('write: group.sendImage (uploadMediaAuto)', () =>
      client.group.sendImage(groupOpenid, { kind: 'buffer', buffer: png16, fileName: 'sdk-smoke.png' }),
    );
  } else {
    results.push({ name: 'write: sendImage', status: 'SKIP', latencyMs: 0, detail: '需要配合 --user 或 --group' });
  }
}

const passed = results.filter((r) => r.status === 'PASS').length;
const graceful = results.filter((r) => r.status === 'GRACEFUL').length;
const failed = results.filter((r) => r.status === 'FAIL').length;

if (isJson) {
  console.log(
    JSON.stringify(
      {
        ok: failed === 0,
        appId,
        botName: botInfo?.username ?? null,
        summary: { passed, graceful, failed, total: results.length },
        results,
      },
      null,
      2,
    ),
  );
} else {
  console.log(`\nQQBot SDK 联调结果（AppID=${appId}${botInfo?.username ? `, Bot=${botInfo.username}` : ''}）`);
  for (const r of results) {
    const tag = r.status.padEnd(8);
    const codePart = r.errCode ? ` [err=${r.errCode}${r.traceId ? `, trace=${r.traceId}` : ''}]` : '';
    const extra = r.status === 'PASS' ? (r.detail && r.detail !== 'ok' ? ` — ${r.detail}` : '') : ` — ${r.detail}`;
    console.log(`  ${tag} ${r.name} (${r.latencyMs}ms)${codePart}${extra}`);
  }
  console.log(`\n汇总: ${passed} PASS, ${graceful} GRACEFUL (权限/内邀/未配置跳过), ${failed} FAIL\n`);
}

if (failed > 0) process.exit(1);
