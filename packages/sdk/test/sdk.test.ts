import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { describe, it } from 'node:test';
import { WebSocketServer } from 'ws';
import {
  DEFAULT_USER_AGENT,
  EventDeduplicator,
  GatewayOpCode,
  HeadlessSimulator,
  InboundMessageType,
  MediaFileType,
  QQBotApiError,
  QQBotClient,
  QrBindStatus,
  SlidingWindowRateLimiter,
  WebSocketTransport,
  WebhookTransport,
  createQrBindTask,
  decryptQrBindSecret,
  diagnoseError,
  downloadAttachment,
  isNudgeMessage,
  isRetryableError,
  parseNudgeEvent,
  signWebhookMessage,
  startQrConnect,
  verifyWebhookSignature,
  type SessionSnapshot,
} from '../src/index.js';

describe('@qqbot/sdk', () => {
  it('verifies Ed25519 webhook signature and handles Op13 callback validation', async () => {
    const secret = 'my_short_secret';
    const transport = new WebhookTransport({ clientSecret: secret, verifySignature: true });
    let dispatchedType: string | undefined;
    await transport.start(async (payload) => {
      dispatchedType = payload.t;
    });

    // Op13 challenge
    const op13Body = JSON.stringify({
      op: 13,
      d: { plain_token: 'abc_token_123', event_ts: '1700000000' },
    });
    const op13Res = await transport.handleHttpRequest({ rawBody: op13Body });
    assert.equal(op13Res.status, 200);
    assert.equal(op13Res.body.plain_token, 'abc_token_123');
    assert.equal(
      verifyWebhookSignature({
        clientSecret: secret,
        timestamp: '1700000000',
        signatureHex: String(op13Res.body.signature),
        rawBody: 'abc_token_123',
      }),
      true,
    );

    // Valid Op0 dispatch
    const op0Body = JSON.stringify({ op: 0, t: 'C2C_MESSAGE_CREATE', d: { id: 'm1', content: 'hi' } });
    const ts = '1700000001';
    const sig = signWebhookMessage(secret, ts, op0Body);
    const op0Res = await transport.handleHttpRequest({ rawBody: op0Body, timestamp: ts, signature: sig });
    assert.equal(op0Res.status, 200);
    assert.equal(op0Res.body.op, 12);
    assert.equal(dispatchedType, 'C2C_MESSAGE_CREATE');

    // Invalid signature rejected
    const badRes = await transport.handleHttpRequest({ rawBody: op0Body, timestamp: ts, signature: '00'.repeat(64) });
    assert.equal(badRes.status, 401);
  });

  it('strictly enforces retryable error whitelist and beginner diagnoses', () => {
    assert.equal(isRetryableError(50000001), true);
    assert.equal(isRetryableError(59999999), true);
    assert.equal(isRetryableError(40011027), true);
    assert.equal(isRetryableError(40034105), false);
    assert.equal(isRetryableError(40054013), false);
    assert.equal(isRetryableError(40034005), false);

    const d = diagnoseError(40034105);
    assert.equal(d.retryable, false);
    assert.ok(d.userHint.includes('机器人主动在群聊内发言'));
  });

  it('refreshes AccessToken within 60s overlap and retries once on 40011027', async () => {
    const sim = new HeadlessSimulator();
    let tokenCalls = 0;
    let firstMsgFail = true;
    const baseFetch = sim.createFetchImpl();

    const client = new QQBotClient({
      appId: 'app_1',
      clientSecret: 'sec_1',
      retryBaseDelayMs: 1,
      now: () => sim.clock.now(),
      fetchImpl: async (url, init) => {
        if (url.endsWith('/app/getAppAccessToken')) {
          tokenCalls += 1;
        } else if (url.includes('/messages') && firstMsgFail) {
          firstMsgFail = false;
          return {
            ok: false,
            status: 401,
            headers: { get: () => 'trace_tok' },
            text: async () => JSON.stringify({ err_code: 40011027, message: 'token expired' }),
          };
        }
        return baseFetch(url, init);
      },
    });

    const msgId = 'msg_ok_1';
    sim.validator.registerInboundMessage({ msgId, scene: 'group', targetId: 'g1' });
    const res = await client.sendGroupMessage('g1', { msg_type: 0, content: 'hello', msg_id: msgId, msg_seq: 1 });
    assert.ok(res.id);
    assert.equal(tokenCalls, 2);

    // Advance 7145s (inside 60s overlap window) -> forces refresh
    sim.clock.advance(7145 * 1000);
    await client.getAccessToken();
    assert.equal(tokenCalls, 3);
  });

  it('enforces QQBot 2026 contract rules in HeadlessSimulator', async () => {
    const sim = new HeadlessSimulator();
    const client = new QQBotClient({
      appId: 'app_1',
      clientSecret: 'sec_1',
      maxRetries: 0,
      fetchImpl: sim.createFetchImpl(),
      now: () => sim.clock.now(),
    });

    await sim.transport.start(() => {});
    const msgId = await sim.injectGroupAtMessage({
      groupOpenid: 'g_contract',
      memberOpenid: 'u1',
      content: 'test',
    });

    // Markdown + content mutual exclusion fails
    await assert.rejects(
      () =>
        client.sendGroupMessage('g_contract', {
          msg_type: 2,
          content: 'illegal',
          markdown: { content: '# hi' },
          msg_id: msgId,
          msg_seq: 1,
        }),
      (err: unknown) => err instanceof QQBotApiError && err.errCode === 40034003,
    );

    // First valid reply succeeds
    await client.sendGroupMessage('g_contract', { msg_type: 0, content: 'ok', msg_id: msgId, msg_seq: 1 });

    // Duplicate msg_id + msg_seq fails
    await assert.rejects(
      () => client.sendGroupMessage('g_contract', { msg_type: 0, content: 'dup', msg_id: msgId, msg_seq: 1 }),
      (err: unknown) => err instanceof QQBotApiError && err.errCode === 40054005,
    );

    // >5 keyboard rows fails
    await assert.rejects(
      () =>
        client.sendGroupMessage('g_contract', {
          msg_type: 0,
          content: 'btn',
          msg_id: msgId,
          msg_seq: 2,
          keyboard: {
            content: {
              rows: Array.from({ length: 6 }, () => ({
                buttons: [
                  {
                    render_data: { label: 'x', style: 0 as const },
                    action: { type: 1 as const, permission: { type: 2 as const }, data: 'a' },
                  },
                ],
              })),
            },
          },
        }),
      (err: unknown) => err instanceof QQBotApiError && err.errCode === 40034010,
    );

    // suggest_prompt on stream_messages forbidden unless input_state === 20
    await assert.rejects(
      () =>
        client.sendStreamMessage('u1', {
          input_mode: 'replace',
          input_state: 1,
          index: 0,
          content_type: 'markdown',
          content_raw: 'partial',
          suggest_prompt: [{ text: '继续' }],
        }),
      (err: unknown) => err instanceof QQBotApiError && err.errCode === 40034022,
    );

    // Expired 60-minute passive window fails
    sim.clock.advance(61 * 60 * 1000);
    await assert.rejects(
      () => client.sendGroupMessage('g_contract', { msg_type: 0, content: 'late', msg_id: msgId, msg_seq: 3 }),
      (err: unknown) => err instanceof QQBotApiError && err.errCode === 40034005,
    );
  });

  it('supports fault injection and graceful degradation', async () => {
    const sim = new HeadlessSimulator();
    const client = new QQBotClient({
      appId: 'app_1',
      clientSecret: 'sec_1',
      maxRetries: 0,
      fetchImpl: sim.createFetchImpl(),
    });

    sim.injectFault({
      matcher: (method, path) => method === 'POST' && path.includes('/v2/groups/g_fault/messages'),
      errCode: 40034105,
      message: 'proactive switch off',
      remaining: 1,
    });

    const result = await client.callGracefully(() =>
      client.sendGroupMessage('g_fault', { msg_type: 0, content: 'proactive ping' }),
    );
    assert.equal(result.ok, false);
    assert.equal(result.errCode, 40034105);
    assert.equal(result.diagnosis?.category, 'permission');
  });

  it('supports getUserInfo, getGroupMembers, and onMessageSent observer hook', async () => {
    const sim = new HeadlessSimulator();
    const sent: Array<{ sceneType: string; sceneId: string; content?: string }> = [];
    sim.setUserProfile({ user_openid: 'u_99', username: '林小满', avatar: 'https://example.com/a.png', allow_proactive_msg: true });
    sim.setGroupMembers('g_99', [{ member_openid: 'm_1', username: '阿杰', member_role: 'admin' }]);

    const client = new QQBotClient({
      appId: 'app_1',
      clientSecret: 'sec_1',
      fetchImpl: sim.createFetchImpl(),
      onMessageSent: (r) => sent.push(r),
    });

    const user = await client.getUserInfo('u_99');
    assert.equal(user.username, '林小满');
    assert.equal(user.allow_proactive_msg, true);

    const members = await client.getGroupMembers('g_99');
    assert.equal(members.members.length, 1);
    assert.equal(members.members[0].username, '阿杰');
    assert.equal(members.members[0].member_role, 'admin');

    const botState = await client.getGroupBotState('g_99');
    assert.equal(Array.isArray(botState.admin_permissions), true);
    assert.equal(botState.recv_msg_setting, 'all');
    assert.equal(botState.allow_proactive_msg, true);

    const panels = await client.menu.listPanels('group');
    assert.equal(Array.isArray(panels.records), true);
    assert.equal(panels.is_end, true);

    const menuRes = await client.menu.putMenu({ menu: { items: [{ name: '总结', type: 'send_message', send_message: '总结' }] } });
    assert.equal(menuRes.version, 1);

    const joinReqs = await client.group.listJoinRequests('g_99');
    assert.equal(Array.isArray(joinReqs.list), true);

    sim.validator.registerInboundMessage({ msgId: 'msg_obs_1', scene: 'c2c', targetId: 'u_99' });
    await client.sendC2CMessage('u_99', { msg_type: 0, content: '你好！', msg_id: 'msg_obs_1', msg_seq: 1 });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].sceneType, 'c2c');
    assert.equal(sent[0].sceneId, 'u_99');
    assert.equal(sent[0].content, '你好！');
  });

  it('supports chunked upload, uploadMediaAuto, sendFile, and Markdown qqbot-media://', async () => {
    const sim = new HeadlessSimulator();
    const client = new QQBotClient({
      appId: 'app_1',
      clientSecret: 'sec_1',
      fetchImpl: sim.createFetchImpl(),
    });

    // Multi-part chunked upload (> 4096 simulated block size)
    const bigBuf = Buffer.alloc(10_500, 0x41);
    const progressEvents: number[] = [];
    const chunkedRes = await client.uploadChunked('group', 'g_file', {
      fileType: MediaFileType.FILE,
      source: { kind: 'buffer', buffer: bigBuf, fileName: 'report.pdf' },
      onProgress: (p) => progressEvents.push(p.completedParts),
    });
    assert.ok(chunkedRes.file_info);
    assert.equal(progressEvents.length, 3);
    // Verify 0-based upload_prepare/upload_part_finish with string sizes
    const chunkedCalls = sim.getOutboundCalls();
    const prepCall = chunkedCalls.find((c) => c.path.endsWith('/upload_prepare'));
    assert.equal(typeof (prepCall?.body as { file_size?: unknown })?.file_size, 'string');
    const finCalls = chunkedCalls.filter((c) => c.path.endsWith('/upload_part_finish'));
    assert.equal((finCalls[0]?.body as { part_index?: number })?.part_index, 0);
    assert.equal(typeof (finCalls[0]?.body as { block_size?: unknown })?.block_size, 'string');

    // Verify exact reassembled bytes (would fail if 0-based offset went negative!)
    assert.equal(sim.getUploadedMedia().at(-1)?.bytes?.length, 10_500);
    assert.ok(sim.getUploadedMedia().at(-1)?.bytes?.equals(bigBuf));

    // sendFile helper via small base64 path + reply validation
    const msgId = 'msg_file_1';
    sim.validator.registerInboundMessage({ msgId, scene: 'group', targetId: 'g_file' });
    const fileMsg = await client.group.sendFile(
      'g_file',
      { kind: 'buffer', buffer: Buffer.from('hello world'), fileName: 'note.txt' },
      { msg_id: msgId, msg_seq: 1 },
    );
    assert.ok(fileMsg.id);
    assert.equal(sim.getUploadedMedia().at(-1)?.filename, 'note.txt');
    assert.equal(sim.getUploadedMedia().at(-1)?.fileType, MediaFileType.FILE);

    // Official 3-step Markdown image material management
    const imgBuf = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const uploadedImg = await client.media.uploadMarkdownImage({
      buffer: imgBuf,
      fileName: 'chart.png',
      contentType: 'image/png',
    });
    assert.ok(uploadedImg.url.startsWith('qqbot-media://image/v1/'));

    const listed = await client.media.listMarkdownImages();
    assert.equal(listed.total, 1);
    assert.equal(listed.images[0].image_id, uploadedImg.image_id);

    await client.media.deleteMarkdownImage(uploadedImg.image_id);
    const listedAfter = await client.media.listMarkdownImages();
    assert.equal(listedAfter.total, 0);
  });

  it('handles WebSocket HEARTBEAT/ACK, zombie 4009 RESUME, Op9 reset, and fatal 4914 stop', async () => {
    const wss = new WebSocketServer({ port: 0 });
    await new Promise<void>((resolve) => wss.once('listening', resolve));
    const port = (wss.address() as AddressInfo).port;
    const wsUrl = `ws://127.0.0.1:${port}`;

    let connectionCount = 0;
    const receivedOps: Array<{ op: number; d: Record<string, unknown> }> = [];
    let ackHeartbeats = true;

    wss.on('connection', (socket) => {
      connectionCount += 1;
      const connNo = connectionCount;
      socket.send(JSON.stringify({ op: GatewayOpCode.Hello, d: { heartbeat_interval: 80 } }));

      socket.on('message', (raw) => {
        const msg = JSON.parse(raw.toString('utf8')) as { op: number; d: Record<string, unknown> };
        receivedOps.push(msg);

        if (msg.op === GatewayOpCode.Identify) {
          socket.send(
            JSON.stringify({ op: GatewayOpCode.Dispatch, s: 1, t: 'READY', d: { session_id: `sess_${connNo}` } }),
          );
          socket.send(
            JSON.stringify({ op: GatewayOpCode.Dispatch, s: 7, t: 'GROUP_AT_MESSAGE_CREATE', d: { id: 'm1', content: 'hi' } }),
          );
        } else if (msg.op === GatewayOpCode.Resume) {
          socket.send(JSON.stringify({ op: GatewayOpCode.Dispatch, s: 8, t: 'RESUMED', d: {} }));
        } else if (msg.op === GatewayOpCode.Heartbeat && ackHeartbeats) {
          socket.send(JSON.stringify({ op: GatewayOpCode.HeartbeatAck, d: null }));
        }
      });
    });

    const store: { snapshot: SessionSnapshot | null } = { snapshot: null };
    let heartbeatCount = 0;
    let resumedCount = 0;
    let fatalCode: number | undefined;
    const sim = new HeadlessSimulator();
    const baseFetch = sim.createFetchImpl();

    const client = new QQBotClient({
      appId: 'app_ws',
      clientSecret: 'sec_ws',
      fetchImpl: async (url, init) => {
        if (url.endsWith('/gateway')) {
          return {
            ok: true,
            status: 200,
            headers: { get: () => 'trace_gw' },
            text: async () => JSON.stringify({ url: wsUrl }),
          };
        }
        return baseFetch(url, init);
      },
    });

    const transport = new WebSocketTransport({
      client,
      firstHeartbeatJitter: false,
      heartbeatIntervalOverrideMs: 50,
      reconnectDelaysMs: [20, 40],
      invalidSessionDelayMs: 20,
      sessionPersistence: {
        load: () => store.snapshot,
        save: (snap) => {
          store.snapshot = snap;
        },
        clear: () => {
          store.snapshot = null;
        },
      },
      onHeartbeat: () => {
        heartbeatCount += 1;
      },
      onResumed: () => {
        resumedCount += 1;
      },
      onDisconnected: (ev) => {
        if (ev.fatal) fatalCode = ev.code;
      },
    });

    await transport.start(() => {});
    await new Promise((r) => setTimeout(r, 150));
    assert.ok(heartbeatCount >= 1, 'should receive HEARTBEAT_ACK');
    assert.equal(store.snapshot?.sessionId, 'sess_1');
    assert.equal(store.snapshot?.lastSeq, 7);

    // Stop sending ACKs -> zombie detection closes with 4009 and reconnects via RESUME
    ackHeartbeats = false;
    await new Promise((r) => setTimeout(r, 220));
    assert.ok(resumedCount >= 1, 'should RESUME after zombie 4009 close');
    assert.ok(receivedOps.some((o) => o.op === GatewayOpCode.Resume && o.d.session_id === 'sess_1'));

    // Non-resumable InvalidSession clears persisted session
    const activeSocket = Array.from(wss.clients).at(-1);
    activeSocket?.send(JSON.stringify({ op: GatewayOpCode.InvalidSession, d: false }));
    await new Promise((r) => setTimeout(r, 120));
    assert.ok(receivedOps.filter((o) => o.op === GatewayOpCode.Identify).length >= 2);

    // Fatal close 4914 stops reconnecting permanently
    const connsBeforeFatal = connectionCount;
    const latestSocket = Array.from(wss.clients).at(-1);
    latestSocket?.close(4914, 'offline/sandbox-only');
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(fatalCode, 4914);
    assert.equal(connectionCount, connsBeforeFatal);

    await transport.stop();
    await new Promise<void>((resolve) => wss.close(() => resolve()));
  });

  it('decrypts AES-256-GCM QR bind secrets and refreshes expired tasks in startQrConnect', async () => {
    const keyBuf = crypto.randomBytes(32);
    const keyBase64 = keyBuf.toString('base64');
    const plaintext = 'super_secret_qqbot_value_123';
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', keyBuf, iv);
    const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    const encryptedBase64 = Buffer.concat([iv, enc, tag]).toString('base64');

    assert.equal(decryptQrBindSecret(encryptedBase64, keyBase64), plaintext);

    let createCount = 0;
    let pollCount = 0;
    let expiredFired = false;
    let serverKey = '';

    const mockFetch = async (url: string, init: { method: string; body?: string | Buffer | Uint8Array }) => {
      const payload = init.body ? JSON.parse(String(init.body)) : {};
      if (url.endsWith('/lite/create_bind_task')) {
        createCount += 1;
        serverKey = payload.key;
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          text: async () => JSON.stringify({ retcode: 0, data: { task_id: `task_${createCount}` } }),
        };
      }
      pollCount += 1;
      if (pollCount === 1) {
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          text: async () => JSON.stringify({ retcode: 0, data: { status: QrBindStatus.EXPIRED } }),
        };
      }
      const k = Buffer.from(serverKey, 'base64');
      const iv2 = crypto.randomBytes(12);
      const c2 = crypto.createCipheriv('aes-256-gcm', k, iv2);
      const e2 = Buffer.concat([c2.update('real_secret_ok', 'utf8'), c2.final()]);
      const t2 = c2.getAuthTag();
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        text: async () =>
          JSON.stringify({
            retcode: 0,
            data: {
              status: QrBindStatus.COMPLETED,
              bot_appid: '102099887',
              bot_encrypt_secret: Buffer.concat([iv2, e2, t2]).toString('base64'),
              user_openid: 'U_SCAN_01',
            },
          }),
      };
    };

    const creds = await new Promise<Array<{ appId: string; appSecret: string; userOpenid?: string }>>((resolve, reject) => {
      startQrConnect(
        {
          onQrExpired: () => {
            expiredFired = true;
          },
          onSuccess: resolve,
          onFailure: reject,
        },
        { fetchImpl: mockFetch, pollIntervalMs: 5 },
      );
    });

    assert.equal(expiredFired, true);
    assert.equal(createCount, 2);
    assert.equal(creds[0].appId, '102099887');
    assert.equal(creds[0].appSecret, 'real_secret_ok');
    assert.equal(creds[0].userOpenid, 'U_SCAN_01');
  });

  it('supports ReplySession, StreamReplyController, deduper, rate limiter, bot info, and group management', async () => {
    const sim = new HeadlessSimulator();
    const client = new QQBotClient({
      appId: 'app_1',
      clientSecret: 'sec_1',
      fetchImpl: sim.createFetchImpl(),
    });

    const bot = await client.getBotInfo();
    assert.equal(bot.bot, true);
    const link = await client.generateUrlLink('ref_123');
    assert.ok(link.data.url.includes('ref_123'));

    // ReplySession auto-increments msg_seq for passive replies and omits msg_seq for proactive messages
    const msgId = 'msg_sess_1';
    sim.validator.registerInboundMessage({ msgId, scene: 'group', targetId: 'g_s1' });
    const reply = client.createReplySession({ scope: 'group', targetId: 'g_s1', msgId });
    await reply.text('first');
    await reply.markdown('# second');
    assert.equal(reply.getCurrentSeq(), 3);

    sim.validator.registerInboundEvent('evt_sess_1');
    const eventReply = client.createReplySession({ scope: 'group', targetId: 'g_s1', eventId: 'evt_sess_1' });
    await eventReply.text('via event');

    const proactiveReply = client.createReplySession({ scope: 'group', targetId: 'g_s1' });
    await proactiveReply.text('proactive push');

    await reply.text('with button', {
      keyboard: {
        content: {
          rows: [
            {
              buttons: [
                {
                  id: 'auto_md',
                  render_data: { label: '点我', style: 4 },
                  action: { type: 1, permission: { type: 2 }, data: 'sdk:btn' },
                },
              ],
            },
          ],
        },
      },
    });

    const msgCalls = sim.getOutboundCalls().filter((c) => c.path === '/v2/groups/g_s1/messages');
    const b0 = msgCalls[0].body as Record<string, unknown>;
    const b1 = msgCalls[1].body as Record<string, unknown>;
    const b2 = msgCalls[2].body as Record<string, unknown>;
    const b3 = msgCalls[3].body as Record<string, unknown>;
    const b4 = msgCalls[4].body as Record<string, unknown>;
    assert.equal(b0.msg_id, msgId);
    assert.equal(b0.msg_seq, 1);
    assert.equal(b1.msg_id, msgId);
    assert.equal(b1.msg_seq, 2);
    assert.equal(b2.event_id, 'evt_sess_1');
    assert.equal(b2.msg_seq, 1);
    assert.equal('msg_id' in b3, false);
    assert.equal('event_id' in b3, false);
    assert.equal('msg_seq' in b3, false);
    assert.equal(b4.msg_type, 2);
    assert.equal((b4.markdown as { content?: string })?.content, 'with button');
    assert.equal('content' in b4, false);

    // StreamReplyController manages input_state 1 -> 20 with suggest_prompt
    const stream = client.c2c.createStreamReply({ userOpenid: 'u_str', msgId: 'm_str', throttleMs: 300 });
    await stream.update('thinking...');
    const done = await stream.complete({
      finalText: 'all done',
      suggestPrompt: [{ text: '继续追问' }],
    });
    assert.ok(done?.id);
    assert.ok(stream.getStreamMsgId());

    // Group management calls
    const member = await client.group.getMember('g_s1', 'MEM_1');
    assert.equal(member.member_openid, 'MEM_1');
    const rm = await client.group.batchRemoveMembers('g_s1', ['MEM_2']);
    assert.equal(rm.remove_members_result, 'success');

    // Deduper & RateLimiter
    let now = 1000;
    const deduper = new EventDeduplicator({ ttlMs: 500, now: () => now });
    assert.equal(deduper.hasOrMark('e1'), false);
    assert.equal(deduper.hasOrMark('e1'), true);
    now = 1600;
    assert.equal(deduper.hasOrMark('e1'), false);

    const limiter = new SlidingWindowRateLimiter({ limit: 2, windowMs: 1000, now: () => now });
    assert.equal(limiter.tryAcquire('g1'), true);
    assert.equal(limiter.tryAcquire('g1'), true);
    assert.equal(limiter.tryAcquire('g1'), false);
    assert.equal(limiter.remaining('g1'), 0);
    now = 2700;
    assert.equal(limiter.tryAcquire('g1'), true);
  });

  it('emits canonical UTC Z timestamps in onMessageSent even when API returns +08:00', async () => {
    const sent: Array<{ timestamp: string }> = [];
    const fixedNow = Date.parse('2026-12-27T15:53:28.456Z');
    const mockFetch = async (url: string) => {
      if (url.includes('/getAppAccessToken')) {
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          text: async () => JSON.stringify({ access_token: 'tok_tz', expires_in: 7200 }),
        };
      }
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        text: async () => JSON.stringify({ id: 'out_tz_1', timestamp: '2026-12-27T23:53:28+08:00' }),
      };
    };

    const client = new QQBotClient({
      appId: 'app_tz',
      clientSecret: 'sec_tz',
      fetchImpl: mockFetch,
      now: () => fixedNow,
      onMessageSent: (r) => sent.push(r),
    });

    await client.sendC2CMessage('u_tz', { msg_type: 0, content: 'hello' });
    await client.sendGroupMessage('g_tz', { msg_type: 0, content: 'world' });
    await client.sendStreamMessage('u_tz', {
      input_mode: 'replace',
      input_state: 20,
      content_type: 'text',
      content_raw: 'done',
      event_id: 'evt_1',
      msg_id: 'in_1',
      msg_seq: 1,
      index: 0,
    });

    assert.equal(sent.length, 3);
    for (const rec of sent) {
      assert.equal(rec.timestamp, '2026-12-27T15:53:28.456Z');
      assert.ok(rec.timestamp.endsWith('Z'));
    }
  });

  it(`sends unified ${DEFAULT_USER_AGENT} User-Agent on HTTP, QR bind, download, and WebSocket`, async () => {
    assert.equal(DEFAULT_USER_AGENT, 'QQBotExpert/0.3.1');
    const seenUa: Array<{ url: string; ua: string | undefined }> = [];
    const mockFetch = async (url: string, init?: { headers?: Record<string, string> }) => {
      seenUa.push({ url, ua: init?.headers?.['User-Agent'] });
      if (url.includes('/getAppAccessToken')) {
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          text: async () => JSON.stringify({ access_token: 'tok_ua', expires_in: 7200 }),
        };
      }
      if (url.includes('create_bind_task')) {
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          text: async () => JSON.stringify({ retcode: 0, data: { task_id: 'ua_task_1' } }),
        };
      }
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'text/plain' },
        text: async () => JSON.stringify({ id: 'bot_1', username: 'Bot', bot: true }),
      };
    };

    const client = new QQBotClient({ appId: 'app_ua', clientSecret: 'sec_ua', fetchImpl: mockFetch });
    assert.equal(client.getUserAgent(), DEFAULT_USER_AGENT);
    await client.getBotInfo();
    await createQrBindTask({ fetchImpl: mockFetch });
    await downloadAttachment('https://example.com/file.txt', { fetchImpl: mockFetch });
    assert.ok(seenUa.length >= 4);
    for (const item of seenUa) {
      assert.equal(item.ua, DEFAULT_USER_AGENT, `Expected default User-Agent for ${item.url}`);
    }

    // Custom User-Agent override on QQBotClient
    const customSeen: string[] = [];
    const customClient = new QQBotClient({
      appId: 'app_ua2',
      clientSecret: 'sec_ua2',
      userAgent: 'MyCustomBot/1.0.0',
      fetchImpl: async (url, init) => {
        customSeen.push(init?.headers?.['User-Agent'] ?? '');
        if (url.includes('/getAppAccessToken')) {
          return {
            ok: true,
            status: 200,
            headers: { get: () => null },
            text: async () => JSON.stringify({ access_token: 'tok_ua2', expires_in: 7200 }),
          };
        }
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          text: async () => JSON.stringify({ id: 'bot_2', username: 'Bot2', bot: true }),
        };
      },
    });
    await customClient.getBotInfo();
    assert.deepEqual(customSeen, ['MyCustomBot/1.0.0', 'MyCustomBot/1.0.0']);

    // WebSocket handshake User-Agent + Op2 Identify properties
    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise<void>((resolve) => wss.once('listening', resolve));
    const wsPort = (wss.address() as AddressInfo).port;
    let handshakeUa: string | undefined;
    let identifyProps: Record<string, string> | undefined;

    wss.on('connection', (socket, req) => {
      handshakeUa = req.headers['user-agent'];
      socket.send(JSON.stringify({ op: GatewayOpCode.Hello, d: { heartbeat_interval: 60_000 } }));
      socket.on('message', (raw) => {
        const msg = JSON.parse(raw.toString()) as { op: number; d?: { properties?: Record<string, string> } };
        if (msg.op === GatewayOpCode.Identify) {
          identifyProps = msg.d?.properties;
          socket.send(JSON.stringify({ op: GatewayOpCode.Dispatch, t: 'READY', s: 1, d: { session_id: 's_ua' } }));
        }
      });
    });

    const wsClient = new QQBotClient({
      appId: 'app_ws_ua',
      clientSecret: 'sec_ws_ua',
      fetchImpl: async (url) => ({
        ok: true,
        status: 200,
        headers: { get: () => null },
        text: async () =>
          url.includes('/getAppAccessToken')
            ? JSON.stringify({ access_token: 'tok_ws_ua', expires_in: 7200 })
            : JSON.stringify({ url: `ws://127.0.0.1:${wsPort}` }),
      }),
    });

    let readyResolve!: () => void;
    const readyPromise = new Promise<void>((resolve) => {
      readyResolve = resolve;
    });
    const transport = new WebSocketTransport({
      client: wsClient,
      firstHeartbeatJitter: false,
      onReady: () => readyResolve(),
    });
    try {
      await transport.start(async () => {});
      await readyPromise;
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(handshakeUa, DEFAULT_USER_AGENT);
      assert.equal(identifyProps?.$browser, DEFAULT_USER_AGENT);
      assert.equal(identifyProps?.$device, DEFAULT_USER_AGENT);
    } finally {
      await transport.stop();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    }
  });

  it('covers interactive keyboard/ACK, stateful menu, panel CRUD, recall, media helpers, group mgmt, and guild/DM', async () => {
    const sim = new HeadlessSimulator();
    const client = new QQBotClient({
      appId: 'app_full',
      clientSecret: 'sec_full',
      fetchImpl: sim.createFetchImpl(),
      now: () => sim.clock.now(),
    });
    const receivedInteractions: string[] = [];
    await sim.transport.start(async (ev) => {
      if (ev.t === 'INTERACTION_CREATE') {
        const d = ev.d as { id: string; group_openid?: string };
        receivedInteractions.push(d.id);
        await client.replyInteraction(d.id, 0);
        if (d.group_openid) {
          await client.sendGroupMessage(d.group_openid, {
            msg_type: 0,
            content: '已收到按钮点击',
            event_id: d.id,
            msg_seq: 1,
          });
        }
      }
    });

    // 1. Inline keyboard + interaction ACK + event_id reply
    const msgId = await sim.injectGroupAtMessage({ groupOpenid: 'g_full', memberOpenid: 'u_full', content: '/vote' });
    await client.sendGroupMessage('g_full', {
      msg_type: 0,
      content: '请投票',
      msg_id: msgId,
      msg_seq: 1,
      keyboard: {
        content: {
          rows: [
            {
              buttons: [
                {
                  id: 'b1',
                  render_data: { label: '赞成', visited_label: '已赞成', style: 1 },
                  action: { type: 1, permission: { type: 2 }, data: 'vote:yes' },
                },
              ],
            },
          ],
        },
      },
    });
    await sim.injectInteraction({ scene: 'group', groupOpenid: 'g_full', memberOpenid: 'u_full', buttonData: 'vote:yes' });
    assert.equal(receivedInteractions.length, 1);

    // 2. Stateful C2C custom menu
    const putRes = await client.menu.putMenu({
      menu: { items: [{ name: '帮助', type: 'send_message', send_message: '帮助' }] },
    });
    assert.equal(putRes.version, 1);
    const gotMenu = await client.menu.getMenu();
    assert.equal(gotMenu.version, 1);
    assert.equal(gotMenu.menu?.items.length, 1);

    // 3. Stateful command panel CRUD + target
    const createdPanel = await client.menu.createPanel({
      scope: 'group',
      target_type: 'specific',
      group_openids: ['g_full'],
      panel: { items: [{ name: '/vote', desc: '发起投票', type: 'command', command: '/vote' }] },
    });
    assert.ok(createdPanel.panel_id);
    const listedPanels = await client.menu.listPanels('group');
    assert.equal(listedPanels.records.length, 1);
    const gotPanel = await client.menu.getPanel(createdPanel.panel_id);
    assert.equal(gotPanel.panel.items[0].command, '/vote');
    const updatedPanel = await client.menu.updatePanel(createdPanel.panel_id, {
      panel: { items: [{ name: '/poll', desc: '新版投票', type: 'command', command: '/poll' }] },
    });
    assert.equal(updatedPanel.panel.items[0].command, '/poll');
    await client.menu.updatePanelTarget(createdPanel.panel_id, { op: 'add', group_openids: ['g_2'] });
    await client.menu.deletePanel(createdPanel.panel_id);
    assert.equal((await client.menu.listPanels('group')).records.length, 0);

    // 4. Recall & input notify
    const c2cMsgId = await sim.injectC2CMessage({ userOpenid: 'u_full', content: 'hi' });
    const notifyRes = await client.sendInputNotify('u_full', { msgId: c2cMsgId, inputSecond: 10 });
    assert.ok(notifyRes.id);
    await client.recallGroupMessage('g_full', 'msg_r1');
    await client.recallC2CMessage('u_full', 'msg_r2', true);

    // 5. Media helpers (sendImage / sendVideo / sendVoice / uploadMediaAuto)
    const pngBuf = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    await client.group.sendImage('g_full', { kind: 'buffer', buffer: pngBuf, fileName: 'a.png' }, { msg_id: msgId, msg_seq: 2 });
    await client.sendVideo('group', 'g_full', { kind: 'buffer', buffer: Buffer.from('mp4'), fileName: 'v.mp4' }, { msg_id: msgId, msg_seq: 3 });
    await client.sendVoice('c2c', 'u_full', { kind: 'buffer', buffer: Buffer.from('silk'), fileName: 'a.silk' }, { msg_id: c2cMsgId, msg_seq: 2 });
    const autoSmall = await client.uploadMediaAuto('c2c', 'u_full', {
      fileType: MediaFileType.FILE,
      source: { kind: 'buffer', buffer: Buffer.from('small'), fileName: 's.txt' },
    });
    assert.ok(autoSmall.file_info);

    // 6. Group info, announces, blacklist, mute, join approval + strategy CRUD
    const gInfo = await client.group.getInfo('g_full');
    assert.equal(gInfo.group_openid, 'g_full');
    const announces = await client.group.getAnnounces('g_full', { limit: 10 });
    assert.equal(Array.isArray(announces.announces), true);
    await client.group.updateBlacklist('g_full', { op: 'add', member_openids: ['m_bad'] });
    await client.group.getBlacklist('g_full');
    await client.group.updateMuteSetting('g_full', { global_rule: { mode: 'none' } });
    await client.group.getMuteSetting('g_full');
    await client.group.approveJoinRequest('g_full', 'm_req', { op: 'approve' });

    const strat = await client.group.createJoinStrategy({ name: '默认放行', enabled: true });
    assert.ok(strat.strategy_id);
    assert.equal((await client.group.listJoinStrategies()).strategies?.length, 1);
    const stratUpd = await client.group.updateJoinStrategy(strat.strategy_id!, { enabled: false });
    assert.equal(stratUpd.enabled, false);
    await client.group.deleteJoinStrategy(strat.strategy_id!);
    assert.equal((await client.group.listJoinStrategies()).strategies?.length, 0);

    // 7. Guild & DM
    const guilds = await client.getUserGuilds();
    assert.equal(guilds.length, 1);
    const chRes = await client.sendChannelMessage('ch_1', { content: 'hello channel' });
    assert.ok(chRes.id);
    const dmRes = await client.sendDmMessage('guild_sim_1', { content: 'hello dm' });
    assert.ok(dmRes.id);
  });

  it('detects, parses, simulates, and passively replies to C2C and Group nudge (message_type=104) events', async () => {
    assert.equal(InboundMessageType.NUDGE, 104);
    assert.equal(isNudgeMessage(null), false);
    assert.equal(isNudgeMessage([]), false);
    assert.equal(isNudgeMessage({ message_type: 0, content: 'hi' }), false);
    assert.equal(isNudgeMessage({ message_type: '104', content: 'str' }), false);
    assert.equal(isNudgeMessage({ message_type: '', content: 'empty' }), false);
    assert.equal(isNudgeMessage({ message_type: [104], content: 'arr' }), false);
    assert.equal(isNudgeMessage({ content: 'no type' }), false);
    assert.equal(parseNudgeEvent({ message_type: 0, content: 'hi' }), null);
    assert.equal(parseNudgeEvent({ message_type: '104', content: 'str' }), null);
    assert.equal(parseNudgeEvent({ content: 'plain text' }, 'C2C_MESSAGE_CREATE'), null);

    // Direct parser checks matching official 2026-12-24 docs
    const c2cBotNudge = parseNudgeEvent(
      {
        id: 'ROBOT1.0_c2c_1',
        content: '小华戳了戳你',
        timestamp: '2026-12-24T21:50:16+08:00',
        author: { id: 'USER_OPENID', username: '小华', user_openid: 'USER_OPENID', union_openid: 'USER_UNION_OPENID' },
        message_type: 104,
        nudge: {
          from: { id: 'USER_OPENID', username: '小华', user_openid: 'USER_OPENID', union_openid: 'USER_UNION_OPENID' },
          to: { id: 'BOT_OPENID', username: '机器人123', user_openid: 'BOT_OPENID', union_openid: 'BOT_UNION_OPENID' },
          action: '戳一戳',
        },
      },
      'C2C_MESSAGE_CREATE',
    );
    assert.ok(c2cBotNudge);
    assert.equal(c2cBotNudge.scene, 'c2c');
    assert.equal(c2cBotNudge.msgId, 'ROBOT1.0_c2c_1');
    assert.equal(c2cBotNudge.action, '戳一戳');
    assert.equal(c2cBotNudge.isTargetingBot, true);
    assert.equal(c2cBotNudge.from.name, '小华');
    assert.equal(c2cBotNudge.to.openid, 'BOT_OPENID');

    const c2cSelfNudge = parseNudgeEvent(
      {
        id: 'ROBOT1.0_c2c_self',
        content: '小华戳了戳自己',
        author: { id: 'USER_OPENID', username: '小华', user_openid: 'USER_OPENID' },
        message_type: 104,
        nudge: {
          from: { id: 'USER_OPENID', username: '小华', user_openid: 'USER_OPENID' },
          to: { id: 'USER_OPENID', username: '小华', user_openid: 'USER_OPENID' },
          action: '戳一戳',
        },
      },
      'C2C_MESSAGE_CREATE',
    );
    assert.ok(c2cSelfNudge);
    assert.equal(c2cSelfNudge.isTargetingBot, false);

    const grpBotNudge = parseNudgeEvent(
      {
        id: 'ROBOT1.0_grp_bot',
        content: '小华戳了戳你',
        group_openid: 'GROUP_OPENID',
        union_group_openid: 'GROUP_UNION_OPENID',
        author: { id: 'MEMBER_OPENID', username: '小华', member_openid: 'MEMBER_OPENID', member_nickname: '小华群昵称' },
        message_type: 104,
        nudge: {
          from: { id: 'MEMBER_OPENID', username: '小华', member_openid: 'MEMBER_OPENID', member_nickname: '小华群昵称' },
          to: {
            id: 'BOT_MEMBER_OPENID',
            username: '机器人123',
            bot: true,
            member_openid: 'BOT_MEMBER_OPENID',
            is_you: true,
            member_nickname: '机器人123',
          },
          action: '戳一戳',
        },
      },
      'GROUP_AT_MESSAGE_CREATE',
    );
    assert.ok(grpBotNudge);
    assert.equal(grpBotNudge.scene, 'group');
    assert.equal(grpBotNudge.groupOpenid, 'GROUP_OPENID');
    assert.equal(grpBotNudge.unionGroupOpenid, 'GROUP_UNION_OPENID');
    assert.equal(grpBotNudge.isTargetingBot, true);
    assert.equal(grpBotNudge.from.name, '小华群昵称');
    assert.equal(grpBotNudge.to.isYou, true);

    const grpOtherNudge = parseNudgeEvent(
      {
        id: 'ROBOT1.0_grp_other',
        content: '小华戳了戳小红',
        group_openid: 'GROUP_OPENID',
        author: { id: 'MEMBER_OPENID', username: '小华', member_openid: 'MEMBER_OPENID' },
        message_type: 104,
        nudge: {
          from: { id: 'MEMBER_OPENID', username: '小华', member_openid: 'MEMBER_OPENID' },
          to: { id: 'OTHER_OPENID', username: '小红', member_openid: 'OTHER_OPENID', bot: false, is_you: false },
          action: '戳一戳',
        },
      },
      'GROUP_MESSAGE_CREATE',
    );
    assert.ok(grpOtherNudge);
    assert.equal(grpOtherNudge.scene, 'group');
    assert.equal(grpOtherNudge.isTargetingBot, false);
    assert.equal(grpOtherNudge.to.isYou, false);

    // Full-mode group bot poke arrives as GROUP_MESSAGE_CREATE with is_you: true
    const grpFullBotNudge = parseNudgeEvent(
      {
        id: 'ROBOT1.0_grp_full_bot',
        content: '小华戳了戳你',
        group_openid: 'GROUP_OPENID',
        author: { id: 'MEMBER_OPENID', username: '小华', member_openid: 'MEMBER_OPENID' },
        message_type: 104,
        nudge: {
          from: { id: 'MEMBER_OPENID', member_openid: 'MEMBER_OPENID' },
          to: { id: 'BOT_OPENID', member_openid: 'BOT_OPENID', bot: true, is_you: true },
          action: '戳一戳',
        },
      },
      'GROUP_MESSAGE_CREATE',
    );
    assert.ok(grpFullBotNudge);
    assert.equal(grpFullBotNudge.scene, 'group');
    assert.equal(grpFullBotNudge.isTargetingBot, true);
    assert.equal(grpFullBotNudge.from.name, '小华');

    // Poking another bot in the group must NOT match this bot when is_you: false
    const grpOtherBotNudge = parseNudgeEvent(
      {
        id: 'ROBOT1.0_grp_other_bot',
        content: '小华戳了戳别的Bot',
        group_openid: 'GROUP_OPENID',
        message_type: 104,
        nudge: {
          from: { id: 'MEMBER_OPENID', member_openid: 'MEMBER_OPENID' },
          to: { id: 'OTHER_BOT_OPENID', member_openid: 'OTHER_BOT_OPENID', bot: true, is_you: false },
          action: '戳一戳',
        },
      },
      'GROUP_MESSAGE_CREATE',
    );
    assert.ok(grpOtherBotNudge);
    assert.equal(grpOtherBotNudge.isTargetingBot, false);

    // Missing nudge sub-object falls back to author & default action; omitting eventType infers group via group_openid
    const minimalGroupNudge = parseNudgeEvent({
      id: 'ROBOT1.0_min_grp',
      group_openid: 'GROUP_MIN',
      author: { id: 'M_1', member_openid: 'M_1', username: '阿花' },
      message_type: 104,
    });
    assert.ok(minimalGroupNudge);
    assert.equal(minimalGroupNudge.scene, 'group');
    assert.equal(minimalGroupNudge.action, '戳一戳');
    assert.equal(minimalGroupNudge.from.name, '阿花');
    assert.equal(minimalGroupNudge.isTargetingBot, false);

    // Simulator injection + passive ReplySession verification
    const sim = new HeadlessSimulator();
    const client = new QQBotClient({
      appId: 'app_nudge',
      clientSecret: 'sec_nudge',
      fetchImpl: sim.createFetchImpl(),
      now: () => sim.clock.now(),
    });
    const received: Array<{ eventType: string; msgType?: number; isTargetingBot: boolean }> = [];
    await sim.transport.start(async (ev) => {
      if (!ev.t || !isNudgeMessage(ev.d)) return;
      const parsed = parseNudgeEvent(ev.d, ev.t);
      assert.ok(parsed);
      received.push({ eventType: ev.t, msgType: ev.d.message_type, isTargetingBot: parsed.isTargetingBot });
      if (parsed.isTargetingBot) {
        const reply = client.createReplySession({
          scope: parsed.scene,
          targetId: parsed.scene === 'group' ? parsed.groupOpenid! : parsed.from.openid,
          msgId: parsed.msgId,
        });
        await reply.text(`收到${parsed.from.name}的${parsed.action}`);
      }
    });

    const c2cId = await sim.injectC2CNudge({ userOpenid: 'u_n1', username: '小华' });
    const c2cSelfId = await sim.injectC2CNudge({ userOpenid: 'u_n2', username: '小明', toSelf: true });
    const grpBotId = await sim.injectGroupNudge({ groupOpenid: 'g_n1', memberOpenid: 'm_n1', memberNickname: '群友A' });
    await sim.injectGroupNudge({
      groupOpenid: 'g_n1',
      memberOpenid: 'm_n1',
      memberNickname: '群友A',
      targetMemberOpenid: 'm_n2',
      targetNickname: '群友B',
      targetIsBot: false,
    });
    assert.ok(c2cId && c2cSelfId && grpBotId);
    assert.deepEqual(received, [
      { eventType: 'C2C_MESSAGE_CREATE', msgType: 104, isTargetingBot: true },
      { eventType: 'C2C_MESSAGE_CREATE', msgType: 104, isTargetingBot: false },
      { eventType: 'GROUP_AT_MESSAGE_CREATE', msgType: 104, isTargetingBot: true },
      { eventType: 'GROUP_MESSAGE_CREATE', msgType: 104, isTargetingBot: false },
    ]);

    const outbound = sim.getOutboundCalls().filter((c) => c.path.endsWith('/messages'));
    assert.equal(outbound.length, 2);
    assert.equal(outbound[0].path, '/v2/users/u_n1/messages');
    assert.equal((outbound[0].body as { msg_id?: string; msg_seq?: number }).msg_id, c2cId);
    assert.equal((outbound[0].body as { msg_seq?: number }).msg_seq, 1);
    assert.equal(outbound[1].path, '/v2/groups/g_n1/messages');
    assert.equal((outbound[1].body as { msg_id?: string; msg_seq?: number }).msg_id, grpBotId);
    assert.equal((outbound[1].body as { msg_seq?: number }).msg_seq, 1);
  });
});
