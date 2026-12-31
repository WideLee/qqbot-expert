import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { promisify } from 'node:util';
import {
  QrBindStatus,
  createQrBindTask,
  decryptQrBindSecret,
  pollQrBindResult,
} from '@qqbot/sdk';
import QRCode from 'qrcode';
import {
  AdminAuthManager,
  buildClearSessionCookie,
  buildSessionCookie,
  getClientIp,
  isRequestSecure,
  type InitialAdminCredentials,
} from './admin-auth.js';
import { findWorkspaceRoot } from './plugin-loader.js';
import { BotRuntime } from './runtime.js';
import { maskSecretValue } from './secrets.js';
import type { BotModule, ConversationSummary, EventCategory, EventDecision, ModuleRoute } from './types.js';

const execFileAsync = promisify(execFile);

function resolvePluginCliPath(rootDir: string): string | null {
  const candidates = [
    path.join(rootDir, 'scripts/qqbot/scripts/plugin-cli.mjs'),
    path.join(rootDir, 'skills/qqbot-dev/scripts/plugin-cli.mjs'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

const PLUGIN_ID_RE = /^[a-z][a-z0-9-]{1,40}$/;

function isLocalLoopbackRequest(req: http.IncomingMessage): boolean {
  const remote = req.socket.remoteAddress ?? '';
  const isLoopback = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
  const isPublicMode =
    process.env.PUBLIC_ADMIN_UI === 'true' ||
    (process.env.HOST === '0.0.0.0' && process.env.PUBLIC_ADMIN_UI !== 'false');
  const hasProxyHeader = Boolean(
    req.headers['x-forwarded-for'] ||
      req.headers['x-real-ip'] ||
      req.headers['forwarded'] ||
      req.headers['x-forwarded-host'] ||
      req.headers['x-cloudbase-context'] ||
      req.headers['cf-connecting-ip'],
  );
  return isLoopback && !isPublicMode && !hasProxyHeader;
}

export * from './types.js';
export * from './admin-auth.js';
export * from './runtime.js';
export * from './storage/sqlite.js';
export * from './storage/media.js';
export * from './secrets.js';
export * from './observability.js';
export * from './poster.js';
export * from './llm.js';

const MIME_MAP: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function sendJson(
  res: http.ServerResponse,
  status: number,
  body: unknown,
  extraHeaders?: Record<string, string | string[]>,
): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(payload);
}

class HttpError extends Error {
  public readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const MAX_BODY_BYTES = 2 * 1024 * 1024;

async function readRawBody(req: http.IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new HttpError(413, '请求体过大');
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

async function readJsonObject(req: http.IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<Record<string, unknown>> {
  const raw = await readRawBody(req, maxBytes);
  if (raw.length === 0) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.toString('utf8'));
  } catch {
    throw new HttpError(400, '请求体不是合法的 JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpError(400, '请求体必须是 JSON 对象');
  }
  return parsed as Record<string, unknown>;
}

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw new HttpError(400, 'URL 参数编码无效');
  }
}

function matchRoute(pattern: string, subPath: string): Record<string, string> | null {
  const pParts = pattern.split('/').filter(Boolean);
  const sParts = subPath.split('/').filter(Boolean);
  if (pParts.length !== sParts.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < pParts.length; i += 1) {
    if (pParts[i].startsWith(':')) {
      params[pParts[i].slice(1)] = safeDecode(sParts[i]);
    } else if (pParts[i] !== sParts[i]) {
      return null;
    }
  }
  return params;
}

export interface CreateStarterServerOptions {
  runtime: BotRuntime;
  webDistDir?: string;
  /** Disable admin login protection (intended only for internal module E2E tests). */
  disableAuth?: boolean;
}

export interface StartedServer {
  server: http.Server;
  url: string;
  port: number;
  initialAdminCredentials?: InitialAdminCredentials | null;
  close(): Promise<void>;
}

function verifyAdminToken(req: http.IncomingMessage, expectedToken: string): boolean {
  const auth = String(req.headers.authorization ?? '');
  const bearer = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
  const headerToken = String(req.headers['x-admin-token'] ?? '').trim();
  const candidate = bearer || headerToken;
  if (!candidate) return false;
  const a = Buffer.from(candidate, 'utf8');
  const b = Buffer.from(expectedToken, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export async function createStarterServer(options: CreateStarterServerOptions): Promise<StartedServer> {
  const { runtime } = options;
  const webDistDir = options.webDistDir
    ? path.resolve(options.webDistDir)
    : path.resolve(import.meta.dirname, '../web');
  const adminAccessToken = (process.env.ADMIN_ACCESS_TOKEN ?? '').trim();
  const publicAdminUi = process.env.PUBLIC_ADMIN_UI !== 'false';
  const disableAuth = Boolean(options.disableAuth);
  const adminAuth = new AdminAuthManager(runtime.storage, runtime.secrets);
  const initAuthResult = disableAuth
    ? { initializedNow: false, initialCredentials: null }
    : adminAuth.ensureInitialized();

  const pendingQrTasks = new Map<string, { taskId: string; key: string; connectUrl: string; createdAtMs: number }>();
  const pruneQrTasks = () => {
    const cutoff = Date.now() - 10 * 60 * 1000;
    for (const [id, task] of pendingQrTasks.entries()) {
      if (task.createdAtMs < cutoff) pendingQrTasks.delete(id);
    }
  };

  const server = http.createServer(async (req, res) => {
    try {
      const method = (req.method ?? 'GET').toUpperCase();
      const parsedUrl = new URL(req.url ?? '/', 'http://localhost');
      const pathname = parsedUrl.pathname;

      // QQBot Webhook endpoint (raw body preserved for Ed25519 signature verification)
      if (method === 'POST' && pathname === (runtime.getConfig().webhookPath ?? '/webhook/qqbot')) {
        const webhook = runtime.getWebhookTransport();
        if (!webhook) {
          sendJson(res, 409, { error: '当前运行模式不是 Webhook，请在设置中切换到 Webhook 模式' });
          return;
        }
        const rawBody = await readRawBody(req);
        const result = await webhook.handleHttpRequest({
          rawBody,
          timestamp: String(req.headers['x-signature-timestamp'] ?? ''),
          signature: String(req.headers['x-signature-ed25519'] ?? ''),
        });
        sendJson(res, result.status, result.body);
        return;
      }

      // Core APIs
      if (method === 'GET' && pathname === '/api/health') {
        const st = runtime.getStatus();
        if (!publicAdminUi) {
          sendJson(res, 200, { ok: true, mode: st.mode, connected: st.connected });
          return;
        }
        sendJson(res, 200, { ok: true, status: st });
        return;
      }

      // Public CloudRun admin protection guard:
      // - When PUBLIC_ADMIN_UI=false: block static WebUI & /api/auth/* with 403.
      //   Only non-auth /api/* carrying valid ADMIN_ACCESS_TOKEN are allowed.
      // - When UI is enabled and auth is active, expose only /api/auth/{status,login,magic-login,token-login,logout} publicly;
      //   all other /api/* (including /api/auth/change-password and /api/auth/qr/*) require a valid
      //   HttpOnly session cookie, signed Bearer JWT, or ADMIN_ACCESS_TOKEN.
      const isApiPath = pathname.startsWith('/api/');
      if (!publicAdminUi) {
        if (!isApiPath || pathname.startsWith('/api/auth/')) {
          sendJson(res, 403, {
            error: '云端生产模式默认关闭公网管理端与登录页，请设置 PUBLIC_ADMIN_UI=true 开启，或仅用 ADMIN_ACCESS_TOKEN 调用后端接口',
          });
          return;
        }
        if (!adminAccessToken) {
          sendJson(res, 403, {
            error: '云端生产模式默认关闭公网管理端，请配置 ADMIN_ACCESS_TOKEN 后访问',
          });
          return;
        }
        if (!verifyAdminToken(req, adminAccessToken)) {
          sendJson(res, 401, {
            error: '需要有效的 ADMIN_ACCESS_TOKEN',
            authRequired: true,
          });
          return;
        }
      }

      if (method === 'GET' && pathname === '/api/auth/status') {
        if (disableAuth) {
          sendJson(res, 200, {
            authEnabled: false,
            authenticated: true,
            username: 'admin',
            mustChangePassword: false,
            supportsTokenHeader: Boolean(adminAccessToken),
          });
          return;
        }
        const session = adminAuth.extractSessionFromRequest(req);
        const tokenOk = Boolean(adminAccessToken && verifyAdminToken(req, adminAccessToken));
        const authenticated = Boolean(session || tokenOk);
        const meta = adminAuth.getMeta();
        sendJson(res, 200, {
          authEnabled: true,
          authenticated,
          username: authenticated ? (session?.sub ?? meta.username) : '',
          mustChangePassword: authenticated && session ? meta.mustChangePassword : false,
          supportsTokenHeader: Boolean(adminAccessToken),
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/auth/magic-login') {
        if (disableAuth) {
          sendJson(res, 200, { ok: true, authEnabled: false, username: 'admin', mustChangePassword: false });
          return;
        }
        const existingSession = adminAuth.extractSessionFromRequest(req);
        if (existingSession) {
          const body = await readJsonObject(req, 16 * 1024).catch(() => ({} as Record<string, unknown>));
          adminAuth.tryBurnMagicToken(String(body.token ?? '').trim());
          const meta = adminAuth.getMeta();
          sendJson(res, 200, {
            ok: true,
            authEnabled: true,
            alreadyAuthenticated: true,
            username: existingSession.sub,
            mustChangePassword: meta.mustChangePassword,
          });
          return;
        }
        const body = await readJsonObject(req, 16 * 1024);
        const result = adminAuth.consumeMagicLoginToken(
          String(body.token ?? '').trim(),
          getClientIp(req),
        );
        if (!result.ok) {
          sendJson(res, result.status, {
            ok: false,
            error: result.error,
            retryAfterSec: result.retryAfterSec,
          });
          return;
        }
        sendJson(
          res,
          200,
          {
            ok: true,
            authEnabled: true,
            username: result.username,
            mustChangePassword: result.mustChangePassword,
          },
          {
            'Set-Cookie': buildSessionCookie(result.token, { secure: isRequestSecure(req) }),
          },
        );
        return;
      }

      if (method === 'POST' && pathname === '/api/auth/login') {
        if (disableAuth) {
          sendJson(res, 200, { ok: true, username: 'admin', mustChangePassword: false });
          return;
        }
        const body = await readJsonObject(req, 16 * 1024);
        const result = adminAuth.login(
          getClientIp(req),
          String(body.username ?? ''),
          String(body.password ?? ''),
        );
        if (!result.ok) {
          sendJson(res, result.status, {
            ok: false,
            error: result.error,
            retryAfterSec: result.retryAfterSec,
          });
          return;
        }
        sendJson(
          res,
          200,
          {
            ok: true,
            username: result.username,
            mustChangePassword: result.mustChangePassword,
          },
          {
            'Set-Cookie': buildSessionCookie(result.token, { secure: isRequestSecure(req) }),
          },
        );
        return;
      }

      if (method === 'POST' && pathname === '/api/auth/token-login') {
        if (!adminAccessToken) {
          sendJson(res, 404, { ok: false, error: '当前未配置 ADMIN_ACCESS_TOKEN' });
          return;
        }
        const ip = getClientIp(req);
        const rate = adminAuth.checkRateLimit(ip);
        if (!rate.allowed) {
          sendJson(res, 429, {
            ok: false,
            error: `尝试次数过多，请在 ${rate.retryAfterSec} 秒后重试`,
            retryAfterSec: rate.retryAfterSec,
          });
          return;
        }
        const body = await readJsonObject(req, 16 * 1024);
        const candidate = String(body.token ?? '').trim();
        const a = Buffer.from(candidate, 'utf8');
        const b = Buffer.from(adminAccessToken, 'utf8');
        const ok = a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
        if (!ok) {
          adminAuth.recordFailure(ip);
          sendJson(res, 401, { ok: false, error: 'ADMIN_ACCESS_TOKEN 不正确' });
          return;
        }
        adminAuth.clearFailures(ip);
        const sessionToken = adminAuth.issueSessionToken();
        const meta = adminAuth.getMeta();
        sendJson(
          res,
          200,
          {
            ok: true,
            username: meta.username,
            mustChangePassword: false,
          },
          {
            'Set-Cookie': buildSessionCookie(sessionToken, { secure: isRequestSecure(req) }),
          },
        );
        return;
      }

      if (method === 'POST' && pathname === '/api/auth/logout') {
        sendJson(
          res,
          200,
          { ok: true },
          {
            'Set-Cookie': buildClearSessionCookie({ secure: isRequestSecure(req) }),
          },
        );
        return;
      }

      if (isApiPath && !disableAuth) {
        const session = adminAuth.extractSessionFromRequest(req);
        const tokenOk = Boolean(adminAccessToken && verifyAdminToken(req, adminAccessToken));
        if (!session && !tokenOk) {
          sendJson(res, 401, {
            error: '请先登录管理员控制台',
            authRequired: true,
          });
          return;
        }
      }

      if (method === 'POST' && pathname === '/api/auth/change-password') {
        const body = await readJsonObject(req, 16 * 1024);
        const result = adminAuth.changePassword(
          String(body.currentPassword ?? ''),
          String(body.newPassword ?? ''),
          body.newUsername ? String(body.newUsername) : undefined,
        );
        if (!result.ok) {
          sendJson(res, result.status, { ok: false, error: result.error });
          return;
        }
        sendJson(
          res,
          200,
          {
            ok: true,
            username: result.username,
            mustChangePassword: false,
          },
          {
            'Set-Cookie': buildSessionCookie(result.token, { secure: isRequestSecure(req) }),
          },
        );
        return;
      }

      // Official QR Scan Authorization APIs (protected by admin guard above)
      if (method === 'POST' && pathname === '/api/auth/qr/start') {
        pruneQrTasks();
        const task = await createQrBindTask({ source: 'qqbot-expert' });
        const svg = await QRCode.toString(task.connectUrl, {
          type: 'svg',
          margin: 2,
          width: 220,
          color: { dark: '#111827', light: '#ffffff' },
        });
        const qrDataUrl = `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
        pendingQrTasks.set(task.taskId, {
          taskId: task.taskId,
          key: task.key,
          connectUrl: task.connectUrl,
          createdAtMs: Date.now(),
        });
        sendJson(res, 200, {
          ok: true,
          taskId: task.taskId,
          connectUrl: task.connectUrl,
          qrDataUrl,
        });
        return;
      }

      if (method === 'GET' && pathname === '/api/auth/qr/poll') {
        pruneQrTasks();
        const taskId = (parsedUrl.searchParams.get('taskId') ?? '').trim();
        const pending = pendingQrTasks.get(taskId);
        if (!taskId || !pending) {
          sendJson(res, 404, { status: 'missing', error: '未找到对应的扫码任务，请重新生成二维码' });
          return;
        }
        const polled = await pollQrBindResult(taskId);
        if (polled.status === QrBindStatus.COMPLETED) {
          const appSecret = decryptQrBindSecret(polled.botEncryptSecret, pending.key);
          pendingQrTasks.delete(taskId);
          const status = await runtime.updateSettings({
            appId: polled.botAppId,
            appSecret,
            transportMode: 'websocket',
          });
          sendJson(res, 200, {
            status: 'completed',
            appId: polled.botAppId,
            appSecretMasked: maskSecretValue(appSecret),
            userOpenid: polled.userOpenid,
            runtimeStatus: status,
          });
          return;
        }
        if (polled.status === QrBindStatus.EXPIRED) {
          pendingQrTasks.delete(taskId);
          sendJson(res, 200, { status: 'expired' });
          return;
        }
        sendJson(res, 200, { status: 'pending' });
        return;
      }

      if (method === 'POST' && pathname === '/api/auth/qr/cancel') {
        const body = await readJsonObject(req, 16 * 1024);
        if (typeof body.taskId === 'string' && body.taskId) pendingQrTasks.delete(body.taskId);
        sendJson(res, 200, { ok: true });
        return;
      }

      if (method === 'GET' && pathname === '/api/bot/share-qr') {
        const callbackData = (parsedUrl.searchParams.get('callbackData') ?? '').trim().slice(0, 32);
        const client = runtime.getClient();
        const infoRes = await client.callGracefully(() => client.getBotInfo());
        let botName = infoRes.ok ? (infoRes.data?.username ?? '') : '';
        let avatar = infoRes.ok ? (infoRes.data?.avatar ?? '') : '';
        let shareUrl = !callbackData && infoRes.ok ? (infoRes.data?.share_url ?? '') : '';

        if (!shareUrl) {
          const linkRes = await client.callGracefully(() =>
            client.generateUrlLink(callbackData || undefined),
          );
          if (linkRes.ok && linkRes.data?.data?.url) {
            shareUrl = linkRes.data.data.url;
          } else if (infoRes.ok && infoRes.data?.share_url) {
            shareUrl = infoRes.data.share_url;
          }
        }

        if (!shareUrl) {
          sendJson(res, 400, {
            ok: false,
            error: '尚未绑定机器人或无法获取分享链接，请先完成扫码授权',
          });
          return;
        }

        const svg = await QRCode.toString(shareUrl, {
          type: 'svg',
          margin: 2,
          width: 200,
          color: { dark: '#111827', light: '#ffffff' },
        });
        const qrDataUrl = `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
        sendJson(res, 200, {
          ok: true,
          mode: runtime.getStatus().mode,
          botName,
          avatar,
          shareUrl,
          qrDataUrl,
        });
        return;
      }

      if (method === 'GET' && pathname === '/api/diagnostics') {
        sendJson(res, 200, runtime.getDiagnostics());
        return;
      }

      if (method === 'GET' && pathname === '/api/overview') {
        const status = runtime.getStatus();
        const eventCounts = runtime.storage.countEvents();
        const recentEvents = runtime.storage.listEvents({ limit: 8 });
        const allEvents = runtime.storage.listEvents({ limit: 500 });
        const groups = runtime.storage.listGroups();

        // Build 7-bucket trend series for dashboard chart
        const bucketCount = 7;
        const bucketMap = Array.from({ length: bucketCount }, (_, i) => ({
          label: `T-${bucketCount - 1 - i}`,
          platform: 0,
          business: 0,
        }));
        const nowMs = allEvents.length > 0 ? Math.max(...allEvents.map((e) => Date.parse(e.receivedAt) || Date.now())) : Date.now();
        const windowMs = 60 * 60 * 1000;
        let totalTokens = 0;
        for (const ev of allEvents) {
          if (ev.eventType === 'summary.created' && ev.payload && typeof ev.payload === 'object') {
            const p = ev.payload as { totalTokens?: number };
            totalTokens += Number(p.totalTokens ?? 0);
          }
          const ts = Date.parse(ev.receivedAt) || nowMs;
          const ageBuckets = Math.floor((nowMs - ts) / windowMs);
          const idx = ageBuckets >= 0 && ageBuckets < bucketCount ? bucketCount - 1 - ageBuckets : 0;
          if (ev.category === 'business') {
            bucketMap[idx].business += 1;
          } else {
            bucketMap[idx].platform += 1;
          }
        }

        const users = runtime.storage.listUsers();
        const handledTotal = eventCounts.replied + eventCounts.degraded + eventCounts.failed;
        const replyRate = handledTotal > 0 ? Math.round((eventCounts.replied / handledTotal) * 100) : 100;

        sendJson(res, 200, {
          status,
          eventCounts,
          recentEvents,
          groupCount: groups.length,
          userCount: users.length,
          conversationCount: groups.length + users.length,
          totalTokens,
          replyRate,
          trend: bucketMap,
        });
        return;
      }

      if (method === 'GET' && pathname === '/api/conversations') {
        const typeFilter = parsedUrl.searchParams.get('type') ?? 'all';
        const q = (parsedUrl.searchParams.get('q') ?? '').trim().toLowerCase();
        const list: ConversationSummary[] = [];

        if (typeFilter === 'all' || typeFilter === 'group') {
          for (const g of runtime.storage.listGroups()) {
            const recentMsgs = runtime.storage.listMessages({ sceneType: 'group', sceneId: g.groupOpenid, limit: 1 });
            const members = runtime.storage.listGroupMembers(g.groupOpenid);
            const last = recentMsgs[recentMsgs.length - 1];
            list.push({
              sceneType: 'group',
              sceneId: g.groupOpenid,
              name: g.name,
              active: g.active,
              recvScope: g.recvScope,
              proactiveEnabled: g.proactiveEnabled,
              messageCount: Math.max(g.messageCount, recentMsgs.length),
              memberCount: members.length,
              lastMessagePreview: last ? `${last.senderName}: ${last.content.replace(/\n/g, ' ').slice(0, 40)}` : '暂无消息记录',
              lastActiveAt: last?.createdAt ?? g.lastActiveAt,
            });
          }
        }

        if (typeFilter === 'all' || typeFilter === 'c2c') {
          for (const u of runtime.storage.listUsers()) {
            const recentMsgs = runtime.storage.listMessages({ sceneType: 'c2c', sceneId: u.userOpenid, limit: 1 });
            const last = recentMsgs[recentMsgs.length - 1];
            list.push({
              sceneType: 'c2c',
              sceneId: u.userOpenid,
              name: u.nickname,
              avatar: u.avatar,
              active: u.isFriend,
              isFriend: u.isFriend,
              messageCount: Math.max(u.messageCount, recentMsgs.length),
              lastMessagePreview: last ? last.content.replace(/\n/g, ' ').slice(0, 44) : '暂无消息记录',
              lastActiveAt: last?.createdAt ?? u.lastActiveAt,
              syncedAt: u.syncedAt,
            });
          }
        }

        const filtered = list
          .filter((item) => !q || item.name.toLowerCase().includes(q) || item.sceneId.toLowerCase().includes(q))
          .sort((a, b) => Date.parse(b.lastActiveAt) - Date.parse(a.lastActiveAt));

        sendJson(res, 200, { items: filtered });
        return;
      }

      const convMsgMatch = pathname.match(/^\/api\/conversations\/(group|c2c)\/([^/]+)\/messages$/);
      if (method === 'GET' && convMsgMatch) {
        const sceneType = convMsgMatch[1] as 'group' | 'c2c';
        const sceneId = safeDecode(convMsgMatch[2]);
        const limit = Number(parsedUrl.searchParams.get('limit') ?? 120);
        const items = runtime.storage.listMessages({
          sceneType,
          sceneId,
          limit: Number.isFinite(limit) ? limit : 120,
        });
        sendJson(res, 200, { items });
        return;
      }

      const convDetailMatch = pathname.match(/^\/api\/conversations\/(group|c2c)\/([^/]+)\/detail$/);
      if (method === 'GET' && convDetailMatch) {
        const sceneType = convDetailMatch[1] as 'group' | 'c2c';
        const sceneId = safeDecode(convDetailMatch[2]);
        if (sceneType === 'group') {
          const group = runtime.storage.getGroup(sceneId);
          const members = runtime.storage.listGroupMembers(sceneId);
          sendJson(res, 200, { sceneType, group, members });
        } else {
          const user = runtime.storage.getUser(sceneId);
          sendJson(res, 200, { sceneType, user });
        }
        return;
      }

      const convSyncMatch = pathname.match(/^\/api\/conversations\/(group|c2c)\/([^/]+)\/sync$/);
      if (method === 'POST' && convSyncMatch) {
        const sceneType = convSyncMatch[1] as 'group' | 'c2c';
        const sceneId = safeDecode(convSyncMatch[2]);
        if (sceneType === 'group') {
          await runtime.syncGroupAll(sceneId);
          sendJson(res, 200, {
            ok: true,
            group: runtime.storage.getGroup(sceneId),
            members: runtime.storage.listGroupMembers(sceneId),
          });
        } else {
          await runtime.syncUserProfile(sceneId);
          sendJson(res, 200, {
            ok: true,
            user: runtime.storage.getUser(sceneId),
          });
        }
        return;
      }

      if (method === 'GET' && pathname === '/api/analytics') {
        const days = Number(parsedUrl.searchParams.get('days') ?? 7);
        const summary = runtime.storage.getAnalyticsSummary(days);
        sendJson(res, 200, summary);
        return;
      }

      if (method === 'GET' && pathname === '/api/analytics/export.csv') {
        const days = Number(parsedUrl.searchParams.get('days') ?? 7);
        const s = runtime.storage.getAnalyticsSummary(days);
        const lines = [
          'metric,value',
          `days,${s.days}`,
          `friend_add,${s.growth.friendAdd}`,
          `friend_del,${s.growth.friendDel}`,
          `friend_net,${s.growth.friendNet}`,
          `group_add,${s.growth.groupAdd}`,
          `group_del,${s.growth.groupDel}`,
          `group_net,${s.growth.groupNet}`,
          `member_join,${s.growth.memberJoin}`,
          `member_leave,${s.growth.memberLeave}`,
          `c2c_inbound,${s.messages.c2cInbound}`,
          `group_at_inbound,${s.messages.groupAtInbound}`,
          `group_normal_inbound,${s.messages.groupNormalInbound}`,
          `total_outbound,${s.messages.totalOutbound}`,
          `interactions,${s.messages.interactions}`,
          `reply_rate_pct,${s.quality.replyRate}`,
          `avg_latency_ms,${s.quality.avgLatencyMs}`,
          `total_tokens,${s.cost.totalTokens}`,
        ];
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="qqbot-analytics-${s.days}d.csv"`,
        });
        res.end(lines.join('\n'));
        return;
      }

      if (method === 'DELETE' && pathname === '/api/events') {
        runtime.storage.clearEvents();
        sendJson(res, 200, { ok: true });
        return;
      }

      if (method === 'GET' && pathname === '/api/events') {
        const category = parsedUrl.searchParams.get('category') as EventCategory | null;
        const decision = parsedUrl.searchParams.get('decision') as EventDecision | null;
        const sceneId = parsedUrl.searchParams.get('sceneId') ?? undefined;
        const limit = Number(parsedUrl.searchParams.get('limit') ?? 100);
        const items = runtime.storage.listEvents({
          category: category && ['platform', 'business'].includes(category) ? category : undefined,
          decision: decision && ['replied', 'ignored', 'degraded', 'failed', 'recorded'].includes(decision)
            ? decision
            : undefined,
          sceneId,
          limit: Number.isFinite(limit) ? limit : 100,
        });
        sendJson(res, 200, { items });
        return;
      }

      if (method === 'GET' && pathname === '/api/groups') {
        sendJson(res, 200, { items: runtime.storage.listGroups() });
        return;
      }

      if (method === 'GET' && (pathname === '/api/plugins' || pathname === '/api/modules')) {
        sendJson(res, 200, {
          items: runtime.getMountedModules(),
          systemPlugins: runtime.listSystemPlugins(),
        });
        return;
      }

      const sysToggleMatch = pathname.match(/^\/api\/plugins\/system\/([^/]+)\/toggle$/);
      if (method === 'PUT' && sysToggleMatch) {
        const sysId = safeDecode(sysToggleMatch[1]);
        const body = await readJsonObject(req, 16 * 1024);
        const updated = runtime.setSystemPluginEnabled(sysId, Boolean(body.enabled));
        if (!updated) {
          sendJson(res, 404, { error: `System plugin not found: ${sysId}` });
          return;
        }
        sendJson(res, 200, { ok: true, plugin: updated });
        return;
      }

      if (method === 'GET' && pathname === '/api/plugins/search') {
        const q = (parsedUrl.searchParams.get('q') ?? '').trim();
        const rootDir = findWorkspaceRoot();
        const cliPath = resolvePluginCliPath(rootDir);
        if (!cliPath) {
          sendJson(res, 200, { items: [], offline: true, rateLimited: false });
          return;
        }
        try {
          const cliArgs = [cliPath, 'search', '--json'];
          if (q) cliArgs.push(`--query=${q}`);
          const { stdout } = await execFileAsync(process.execPath, cliArgs, {
            cwd: rootDir,
            timeout: 15_000,
          });
          const parsed = JSON.parse(stdout || '{}');
          sendJson(res, 200, parsed);
        } catch (err) {
          sendJson(res, 200, {
            items: [],
            offline: true,
            rateLimited: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        return;
      }

      if (method === 'POST' && pathname === '/api/plugins/install') {
        if (!isLocalLoopbackRequest(req)) {
          sendJson(res, 403, {
            ok: false,
            error: '为保障云端安全，仅本地工作台（127.0.0.1）支持直接安装插件；正式环境请先在本地 Eject 至 plugins/ 后再部署。',
          });
          return;
        }
        const body = await readJsonObject(req, 16 * 1024);
        const spec = String(body.spec ?? '').trim();
        if (!spec || spec.startsWith('-')) {
          sendJson(res, 400, { ok: false, error: '请填写合法的插件名称或 GitHub 仓库地址' });
          return;
        }
        const rootDir = findWorkspaceRoot();
        const cliPath = resolvePluginCliPath(rootDir);
        if (!cliPath) {
          sendJson(res, 500, { ok: false, error: '未找到 plugin-cli.mjs 脚本' });
          return;
        }
        try {
          const { stdout } = await execFileAsync(
            process.execPath,
            [cliPath, 'add', spec, '--json'],
            { cwd: rootDir, timeout: 120_000 },
          );
          const result = JSON.parse(stdout || '{"ok":true}') as Record<string, unknown>;
          sendJson(res, result.ok === false ? 400 : 200, result);
        } catch (err) {
          const stdout = (err as { stdout?: string })?.stdout;
          if (stdout) {
            try {
              const parsed = JSON.parse(stdout) as Record<string, unknown>;
              sendJson(res, 400, parsed);
              return;
            } catch {
              // fallback below
            }
          }
          sendJson(res, 400, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        return;
      }

      const ejectMatch = pathname.match(/^\/api\/plugins\/([^/]+)\/eject$/);
      if (method === 'POST' && ejectMatch) {
        if (!isLocalLoopbackRequest(req)) {
          sendJson(res, 403, {
            ok: false,
            error: '为保障云端安全，仅本地工作台支持执行 Eject 操作。',
          });
          return;
        }
        const pluginId = safeDecode(ejectMatch[1]);
        if (!PLUGIN_ID_RE.test(pluginId)) {
          sendJson(res, 400, { ok: false, error: `非法插件 ID：${pluginId}` });
          return;
        }
        const rootDir = findWorkspaceRoot();
        const cliPath = resolvePluginCliPath(rootDir);
        if (!cliPath) {
          sendJson(res, 500, { ok: false, error: '未找到 plugin-cli.mjs 脚本' });
          return;
        }
        try {
          const { stdout } = await execFileAsync(
            process.execPath,
            [cliPath, 'eject', pluginId, '--json'],
            { cwd: rootDir, timeout: 60_000 },
          );
          const result = JSON.parse(stdout || '{"ok":true}') as Record<string, unknown>;
          sendJson(res, result.ok === false ? 400 : 200, result);
        } catch (err) {
          const stdout = (err as { stdout?: string })?.stdout;
          if (stdout) {
            try {
              const parsed = JSON.parse(stdout) as Record<string, unknown>;
              sendJson(res, 400, parsed);
              return;
            } catch {
              // fallback below
            }
          }
          sendJson(res, 400, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        return;
      }

      const toggleMatch = pathname.match(/^\/api\/(?:plugins|modules)\/([^/]+)\/toggle$/);
      if (method === 'PUT' && toggleMatch) {
        const moduleId = safeDecode(toggleMatch[1]);
        const body = await readJsonObject(req, 16 * 1024);
        const updated = runtime.setModuleEnabled(moduleId, Boolean(body.enabled));
        if (!updated) {
          sendJson(res, 404, { error: `Plugin not found: ${moduleId}` });
          return;
        }
        sendJson(res, 200, { ok: true, module: updated });
        return;
      }

      const exportMatch = pathname.match(/^\/api\/(?:plugins|modules)\/([^/]+)\/export$/);
      if (method === 'GET' && exportMatch) {
        const moduleId = safeDecode(exportMatch[1]);
        if (!PLUGIN_ID_RE.test(moduleId)) {
          sendJson(res, 400, { error: `非法插件 ID：${moduleId}` });
          return;
        }
        const mod = runtime.getMountedModules().find((m) => m.id === moduleId);
        const sysMod = !mod ? runtime.listSystemPlugins().find((p) => p.id === moduleId) : undefined;
        if (!mod && !sysMod) {
          sendJson(res, 404, { error: `Plugin not found: ${moduleId}` });
          return;
        }
        const rootDir = findWorkspaceRoot();
        const candidateDirs = [
          path.join(rootDir, 'plugins', moduleId),
          path.join(rootDir, 'modules', moduleId),
          path.join(rootDir, 'local/plugins', moduleId),
          path.join(rootDir, 'packages/starter/plugins', moduleId),
        ];
        const modDir = candidateDirs.find((d) => fs.existsSync(d)) ?? candidateDirs[0];
        let manifest: Record<string, unknown> = mod
          ? {
              id: mod.id,
              name: mod.name,
              version: mod.version,
              description: mod.description,
            }
          : {
              id: sysMod!.id,
              name: sysMod!.name,
              version: '0.1.0',
              kind: 'system',
              description: sysMod!.description,
            };
        const files: string[] = [];
        if (fs.existsSync(modDir)) {
          const manifestFile = fs.existsSync(path.join(modDir, 'qqbot-plugin.json'))
            ? path.join(modDir, 'qqbot-plugin.json')
            : path.join(modDir, 'module.json');
          if (fs.existsSync(manifestFile)) {
            try {
              manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8')) as Record<string, unknown>;
            } catch {
              // keep fallback manifest
            }
          }
          const collect = (dir: string, rel = '') => {
            for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
              if (
                entry.name === 'node_modules' ||
                entry.name === 'dist' ||
                entry.name === 'local' ||
                entry.name === '.git' ||
                entry.name === 'secrets.json' ||
                entry.name.endsWith('.db') ||
                entry.name.endsWith('.db-wal') ||
                entry.name.endsWith('.db-shm')
              ) {
                continue;
              }
              if (entry.isSymbolicLink()) continue;
              const nextRel = rel ? `${rel}/${entry.name}` : entry.name;
              if (entry.isDirectory()) collect(path.join(dir, entry.name), nextRel);
              else files.push(nextRel);
            }
          };
          collect(modDir);
        }
        sendJson(res, 200, {
          manifest,
          files: files.sort(),
          isolatedSecretsNote: '导出清单已自动排除 local/secrets.json、数据库数据与真实群 openid，可直接打包分享给他人二开。',
        });
        return;
      }

      if (method === 'GET' && pathname === '/api/schedules') {
        sendJson(res, 200, { items: runtime.listAllSchedules() });
        return;
      }

      const schRunMatch = pathname.match(/^\/api\/schedules\/([^/]+)\/([^/]+)\/run$/);
      if (method === 'POST' && schRunMatch) {
        const moduleId = safeDecode(schRunMatch[1]);
        const scheduleId = safeDecode(schRunMatch[2]);
        await runtime.triggerSchedule(moduleId, scheduleId);
        sendJson(res, 200, { ok: true, items: runtime.listAllSchedules() });
        return;
      }

      if (method === 'GET' && pathname === '/api/settings') {
        const cfg = runtime.getConfig();
        const secretInfo = runtime.secrets.listMaskedSecrets(['qqbot_app_secret'])[0];
        sendJson(res, 200, {
          appId: cfg.appId,
          transportMode: cfg.transportMode,
          llmBaseUrl: cfg.llmBaseUrl,
          llmModel: cfg.llmModel,
          webhookPath: cfg.webhookPath,
          appSecretConfigured: secretInfo?.configured ?? false,
          appSecretMasked: secretInfo?.masked ?? '',
          status: runtime.getStatus(),
        });
        return;
      }

      if (method === 'PUT' && pathname === '/api/settings') {
        const body = await readJsonObject(req);
        const status = await runtime.updateSettings(body);
        const cfg = runtime.getConfig();
        const secretInfo = runtime.secrets.listMaskedSecrets(['qqbot_app_secret'])[0];
        sendJson(res, 200, {
          ok: true,
          appId: cfg.appId,
          transportMode: cfg.transportMode,
          llmBaseUrl: cfg.llmBaseUrl,
          llmModel: cfg.llmModel,
          appSecretConfigured: secretInfo?.configured ?? false,
          appSecretMasked: secretInfo?.masked ?? '',
          status,
        });
        return;
      }

      // Media serving
      const mediaMatch = pathname.match(/^\/api\/media\/([^/]+)\/([^/]+)$/);
      if (method === 'GET' && mediaMatch) {
        const ns = safeDecode(mediaMatch[1]);
        const file = safeDecode(mediaMatch[2]);
        const item = await runtime.media.read(ns, file);
        if (!item) {
          sendJson(res, 404, { error: 'Media not found' });
          return;
        }
        res.writeHead(200, {
          'Content-Type': item.contentType,
          'Content-Length': item.data.length,
          'Cache-Control': 'private, max-age=3600',
        });
        res.end(item.data);
        return;
      }

      // Plugin custom routes: /api/plugins/:pluginId/... (and legacy /api/modules/:moduleId/...)
      const moduleMatch = pathname.match(/^\/api\/(?:plugins|modules)\/([^/]+)(\/.*)?$/);
      if (moduleMatch) {
        const moduleId = safeDecode(moduleMatch[1]);
        const subPath = moduleMatch[2] || '/';
        const routes: ModuleRoute[] = runtime.getModuleRoutes(moduleId);

        for (const route of routes) {
          if (route.method !== method) continue;
          const params = matchRoute(route.path, subPath);
          if (!params) continue;
          const body = method === 'GET' || method === 'DELETE' ? {} : await readJsonObject(req);
          const result = await route.handler({
            method,
            subPath,
            query: parsedUrl.searchParams,
            body,
            params,
          });
          sendJson(res, result.status ?? 200, result.body);
          return;
        }

        sendJson(res, 404, { error: `Module route not found: ${method} ${pathname}` });
        return;
      }

      // Static WebUI with SPA fallback (explicit path containment)
      if (method === 'GET' && fs.existsSync(webDistDir)) {
        const rootResolved = path.resolve(webDistDir);
        const relPath = safeDecode(pathname).replace(/^\/+/, '');
        let target = path.resolve(rootResolved, relPath || 'index.html');
        if (target !== rootResolved && !target.startsWith(rootResolved + path.sep)) {
          sendJson(res, 403, { error: 'Forbidden' });
          return;
        }
        if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
          target = path.join(rootResolved, 'index.html');
        }
        if (fs.existsSync(target)) {
          const ext = path.extname(target).toLowerCase();
          res.writeHead(200, { 'Content-Type': MIME_MAP[ext] ?? 'application/octet-stream' });
          fs.createReadStream(target).pipe(res);
          return;
        }
      }

      sendJson(res, 404, { error: 'Not Found' });
    } catch (err) {
      if (err instanceof HttpError) {
        sendJson(res, err.status, { error: err.message });
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      sendJson(res, 500, { error: msg });
    }
  });

  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;

  return {
    server,
    url: '',
    port: 0,
    initialAdminCredentials: initAuthResult.initialCredentials,
    async close() {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };
}

export async function listenStarterServer(
  options: CreateStarterServerOptions & { port?: number; host?: string },
): Promise<StartedServer> {
  const created = await createStarterServer(options);
  const port = options.port ?? Number(process.env.PORT ?? 3210);
  const host = options.host ?? process.env.HOST ?? '127.0.0.1';

  await new Promise<void>((resolve, reject) => {
    created.server.once('error', reject);
    created.server.listen(port, host, () => resolve());
  });

  const addr = created.server.address() as AddressInfo;
  const displayHost = host === '0.0.0.0' ? '127.0.0.1' : host;
  return {
    ...created,
    port: addr.port,
    url: `http://${displayHost}:${addr.port}`,
  };
}

export type { BotModule };
