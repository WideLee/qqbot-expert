import crypto from 'node:crypto';
import type http from 'node:http';
import type { SecretStore, StorageAdapter } from './types.js';

const SESSION_COOKIE_NAME = 'qqbot_session';
const SESSION_SECRET_KEY = 'admin_session_secret';
const PASSWORD_HASH_KEY = 'admin_password_hash';
const ADMIN_AUTH_KV_NS = 'core';
const ADMIN_AUTH_KV_KEY = 'admin_auth';
const MAGIC_JTI_KV_KEY = 'used_magic_jtis';
const DEFAULT_TTL_SEC = 7 * 24 * 3600;
const DEFAULT_MAGIC_TTL_SEC = 600;
const MAX_MAGIC_TTL_SEC = 3600;
const RATE_LIMIT_WINDOW_MS = 5 * 60 * 1000;
const RATE_LIMIT_MAX_FAILURES = 5;
const RATE_LIMIT_GLOBAL_MAX_FAILURES = 50;
const RATE_LIMIT_MAX_TRACKED_IPS = 10000;
const MAX_PASSWORD_LENGTH = 256;
const READABLE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';

// Precomputed dummy scrypt hash to prevent username timing enumeration
const DUMMY_PASSWORD_HASH = hashPassword('__qqbot_timing_dummy_value__');

export interface AdminAuthMeta {
  username: string;
  mustChangePassword: boolean;
  tokenVersion: number;
  updatedAt: string;
}

export interface InitialAdminCredentials {
  username: string;
  password: string;
}

export interface AdminAuthInitResult {
  initializedNow: boolean;
  initialCredentials: InitialAdminCredentials | null;
}

export interface SessionPayload {
  sub: string;
  ver: number;
  iat: number;
  exp: number;
  typ?: string;
  jti?: string;
}

export type LoginResult =
  | {
      ok: true;
      token: string;
      username: string;
      mustChangePassword: boolean;
    }
  | {
      ok: false;
      status: 401 | 429;
      error: string;
      retryAfterSec?: number;
    };

export type MagicLoginResult = LoginResult;

export function generateReadablePassword(length = 12): string {
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += READABLE_ALPHABET[crypto.randomInt(0, READABLE_ALPHABET.length)];
  }
  return out;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPasswordHash(password: string, storedHash: string): boolean {
  if (typeof password !== 'string' || password.length === 0 || password.length > MAX_PASSWORD_LENGTH) {
    return false;
  }
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  const actual = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function base64UrlDecode(input: string): string {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (normalized.length % 4)) % 4;
  return Buffer.from(`${normalized}${'='.repeat(padLen)}`, 'base64').toString('utf8');
}

export function parseCookieHeader(cookieHeader: string | undefined, name: string): string {
  if (!cookieHeader) return '';
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      const rawVal = part.slice(idx + 1).trim();
      try {
        return decodeURIComponent(rawVal);
      } catch {
        return '';
      }
    }
  }
  return '';
}

export function isRequestSecure(req: http.IncomingMessage): boolean {
  const proto = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim().toLowerCase();
  const socketEncrypted = Boolean((req.socket as { encrypted?: boolean } | undefined)?.encrypted);
  return socketEncrypted || proto === 'https' || process.env.COOKIE_SECURE === 'true';
}

export function buildSessionCookie(token: string, opts: { secure?: boolean; maxAgeSec?: number } = {}): string {
  const maxAge = opts.maxAgeSec ?? DEFAULT_TTL_SEC;
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    `Max-Age=${maxAge}`,
  ];
  if (opts.secure) parts.push('Secure');
  return parts.join('; ');
}

export function buildClearSessionCookie(opts: { secure?: boolean } = {}): string {
  return buildSessionCookie('', { secure: opts.secure, maxAgeSec: 0 });
}

export function getClientIp(req: http.IncomingMessage): string {
  if (process.env.TRUST_PROXY === 'true') {
    const forwarded = String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim();
    if (forwarded) return forwarded;
  }
  return req.socket?.remoteAddress || 'unknown';
}

export class AdminAuthManager {
  private readonly storage: StorageAdapter;
  private readonly secrets: SecretStore;
  private readonly failuresByIp = new Map<string, number[]>();
  private globalFailures: number[] = [];

  constructor(storage: StorageAdapter, secrets: SecretStore) {
    this.storage = storage;
    this.secrets = secrets;
  }

  public getMeta(): AdminAuthMeta {
    const saved = this.storage.getModuleKv<Partial<AdminAuthMeta>>(ADMIN_AUTH_KV_NS, ADMIN_AUTH_KV_KEY);
    return {
      username: typeof saved?.username === 'string' && saved.username.trim() ? saved.username.trim() : 'admin',
      mustChangePassword: Boolean(saved?.mustChangePassword),
      tokenVersion: Number.isInteger(saved?.tokenVersion) && (saved?.tokenVersion ?? 0) > 0 ? (saved!.tokenVersion as number) : 1,
      updatedAt: typeof saved?.updatedAt === 'string' ? saved.updatedAt : new Date().toISOString(),
    };
  }

  private saveMeta(meta: AdminAuthMeta): void {
    this.storage.setModuleKv(ADMIN_AUTH_KV_NS, ADMIN_AUTH_KV_KEY, meta);
  }

  private ensureSessionSecret(): string {
    const envSecret = (process.env.ADMIN_SESSION_SECRET ?? '').trim();
    if (envSecret.length >= 32) return envSecret;
    const existing = this.secrets.getSecret(SESSION_SECRET_KEY);
    if (existing && existing.length >= 32) return existing;
    const generated = crypto.randomBytes(32).toString('hex');
    this.secrets.setSecret(SESSION_SECRET_KEY, generated);
    return generated;
  }

  public ensureInitialized(): AdminAuthInitResult {
    this.ensureSessionSecret();
    const envUsername = (process.env.ADMIN_USERNAME ?? 'admin').trim() || 'admin';
    const existingHash = this.secrets.getSecret(PASSWORD_HASH_KEY);
    if (existingHash) {
      const saved = this.storage.getModuleKv<Partial<AdminAuthMeta>>(ADMIN_AUTH_KV_NS, ADMIN_AUTH_KV_KEY);
      if (!saved) {
        this.saveMeta({
          username: envUsername,
          mustChangePassword: false,
          tokenVersion: 1,
          updatedAt: new Date().toISOString(),
        });
      }
      return { initializedNow: false, initialCredentials: null };
    }

    const envPassword = (process.env.ADMIN_PASSWORD ?? '').trim();
    if (envPassword) {
      this.secrets.setSecret(PASSWORD_HASH_KEY, hashPassword(envPassword.slice(0, MAX_PASSWORD_LENGTH)));
      this.saveMeta({
        username: envUsername,
        mustChangePassword: false,
        tokenVersion: 1,
        updatedAt: new Date().toISOString(),
      });
      return { initializedNow: true, initialCredentials: null };
    }

    const randomPassword = generateReadablePassword(12);
    this.secrets.setSecret(PASSWORD_HASH_KEY, hashPassword(randomPassword));
    this.saveMeta({
      username: envUsername,
      mustChangePassword: true,
      tokenVersion: 1,
      updatedAt: new Date().toISOString(),
    });
    return {
      initializedNow: true,
      initialCredentials: {
        username: envUsername,
        password: randomPassword,
      },
    };
  }

  public issueSessionToken(ttlSec = DEFAULT_TTL_SEC): string {
    const secret = this.ensureSessionSecret();
    const meta = this.getMeta();
    const nowSec = Math.floor(Date.now() / 1000);
    const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
    const payload = base64UrlEncode(
      JSON.stringify({
        sub: meta.username,
        ver: meta.tokenVersion,
        iat: nowSec,
        exp: nowSec + ttlSec,
      } satisfies SessionPayload),
    );
    const signingInput = `${header}.${payload}`;
    const sig = crypto.createHmac('sha256', secret).update(signingInput).digest();
    return `${signingInput}.${base64UrlEncode(sig)}`;
  }

  public issueMagicLoginToken(
    ttlSec = DEFAULT_MAGIC_TTL_SEC,
  ): { token: string; expiresInSec: number; username: string } {
    const secret = this.ensureSessionSecret();
    const meta = this.getMeta();
    const clampedTtl = Math.max(30, Math.min(MAX_MAGIC_TTL_SEC, Math.floor(Number(ttlSec) || DEFAULT_MAGIC_TTL_SEC)));
    const nowSec = Math.floor(Date.now() / 1000);
    const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
    const payload = base64UrlEncode(
      JSON.stringify({
        typ: 'magic',
        jti: crypto.randomBytes(12).toString('hex'),
        sub: meta.username,
        ver: meta.tokenVersion,
        iat: nowSec,
        exp: nowSec + clampedTtl,
      } satisfies SessionPayload),
    );
    const signingInput = `${header}.${payload}`;
    const sig = crypto.createHmac('sha256', secret).update(signingInput).digest();
    return {
      token: `${signingInput}.${base64UrlEncode(sig)}`,
      expiresInSec: clampedTtl,
      username: meta.username,
    };
  }

  /**
   * Best-effort burns a valid unused magic token's jti when clicked in an already-authenticated browser,
   * so single-use links cannot be replayed by another client after being clicked.
   */
  public tryBurnMagicToken(token: string): void {
    try {
      if (!token || typeof token !== 'string') return;
      const parts = token.split('.');
      if (parts.length !== 3) return;
      const [headerB64, payloadB64, sigB64] = parts;
      const secret = (process.env.ADMIN_SESSION_SECRET ?? '').trim().length >= 32
        ? (process.env.ADMIN_SESSION_SECRET ?? '').trim()
        : this.secrets.getSecret(SESSION_SECRET_KEY);
      if (!secret) return;
      const signingInput = `${headerB64}.${payloadB64}`;
      const expectedSigB64 = base64UrlEncode(crypto.createHmac('sha256', secret).update(signingInput).digest());
      const a = Buffer.from(sigB64, 'utf8');
      const b = Buffer.from(expectedSigB64, 'utf8');
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return;
      const payload = JSON.parse(base64UrlDecode(payloadB64)) as Partial<SessionPayload>;
      const nowSec = Math.floor(Date.now() / 1000);
      if (
        payload.typ !== 'magic' ||
        typeof payload.jti !== 'string' ||
        payload.jti.length < 8 ||
        typeof payload.exp !== 'number' ||
        payload.exp <= nowSec
      ) {
        return;
      }
      const rawUsed = this.storage.getModuleKv<Record<string, number>>(ADMIN_AUTH_KV_NS, MAGIC_JTI_KV_KEY) ?? {};
      const usedMap = new Map<string, number>(
        Object.entries(rawUsed).filter(([, exp]) => typeof exp === 'number' && exp > nowSec),
      );
      if (usedMap.has(payload.jti)) return;
      usedMap.set(payload.jti, payload.exp);
      const trimmedEntries = Array.from(usedMap.entries())
        .sort((x, y) => y[1] - x[1])
        .slice(0, 500);
      this.storage.setModuleKv(ADMIN_AUTH_KV_NS, MAGIC_JTI_KV_KEY, Object.fromEntries(trimmedEntries));
    } catch {
      // best-effort only
    }
  }

  public consumeMagicLoginToken(token: string, ip: string): MagicLoginResult {
    const rate = this.checkRateLimit(ip);
    if (!rate.allowed) {
      return {
        ok: false,
        status: 429,
        error: `尝试次数过多，请在 ${rate.retryAfterSec} 秒后重试`,
        retryAfterSec: rate.retryAfterSec,
      };
    }

    const invalidMsg = '一键登录链接已失效或已使用，请重新生成或使用账号密码登录';
    if (!token || typeof token !== 'string') {
      this.recordFailure(ip);
      return { ok: false, status: 401, error: invalidMsg };
    }
    const parts = token.split('.');
    if (parts.length !== 3) {
      this.recordFailure(ip);
      return { ok: false, status: 401, error: invalidMsg };
    }
    const [headerB64, payloadB64, sigB64] = parts;
    const secret = (process.env.ADMIN_SESSION_SECRET ?? '').trim().length >= 32
      ? (process.env.ADMIN_SESSION_SECRET ?? '').trim()
      : this.secrets.getSecret(SESSION_SECRET_KEY);
    if (!secret) {
      this.recordFailure(ip);
      return { ok: false, status: 401, error: invalidMsg };
    }

    const signingInput = `${headerB64}.${payloadB64}`;
    const expectedSigB64 = base64UrlEncode(crypto.createHmac('sha256', secret).update(signingInput).digest());
    const a = Buffer.from(sigB64, 'utf8');
    const b = Buffer.from(expectedSigB64, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      this.recordFailure(ip);
      return { ok: false, status: 401, error: invalidMsg };
    }

    let payload: Partial<SessionPayload>;
    try {
      payload = JSON.parse(base64UrlDecode(payloadB64)) as Partial<SessionPayload>;
    } catch {
      this.recordFailure(ip);
      return { ok: false, status: 401, error: invalidMsg };
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const meta = this.getMeta();
    if (
      payload.typ !== 'magic' ||
      typeof payload.jti !== 'string' ||
      payload.jti.length < 8 ||
      typeof payload.exp !== 'number' ||
      payload.exp <= nowSec ||
      payload.ver !== meta.tokenVersion ||
      payload.sub !== meta.username
    ) {
      this.recordFailure(ip);
      return { ok: false, status: 401, error: invalidMsg };
    }

    const rawUsed = this.storage.getModuleKv<Record<string, number>>(ADMIN_AUTH_KV_NS, MAGIC_JTI_KV_KEY) ?? {};
    const usedEntries = Object.entries(rawUsed).filter(([, exp]) => typeof exp === 'number' && exp > nowSec);
    const usedMap = new Map<string, number>(usedEntries);
    if (usedMap.has(payload.jti)) {
      this.recordFailure(ip);
      return { ok: false, status: 401, error: invalidMsg };
    }
    usedMap.set(payload.jti, payload.exp);
    const trimmedEntries = Array.from(usedMap.entries())
      .sort((x, y) => y[1] - x[1])
      .slice(0, 500);
    this.storage.setModuleKv(ADMIN_AUTH_KV_NS, MAGIC_JTI_KV_KEY, Object.fromEntries(trimmedEntries));

    this.clearFailures(ip);
    return {
      ok: true,
      token: this.issueSessionToken(),
      username: meta.username,
      mustChangePassword: meta.mustChangePassword,
    };
  }

  public verifySessionToken(token: string): SessionPayload | null {
    if (!token) return null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [headerB64, payloadB64, sigB64] = parts;
    const secret = (process.env.ADMIN_SESSION_SECRET ?? '').trim().length >= 32
      ? (process.env.ADMIN_SESSION_SECRET ?? '').trim()
      : this.secrets.getSecret(SESSION_SECRET_KEY);
    if (!secret) return null;

    const signingInput = `${headerB64}.${payloadB64}`;
    const expectedSigB64 = base64UrlEncode(crypto.createHmac('sha256', secret).update(signingInput).digest());
    const a = Buffer.from(sigB64, 'utf8');
    const b = Buffer.from(expectedSigB64, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

    try {
      const payload = JSON.parse(base64UrlDecode(payloadB64)) as Partial<SessionPayload>;
      if (payload.typ === 'magic') return null;
      const nowSec = Math.floor(Date.now() / 1000);
      if (typeof payload.exp !== 'number' || payload.exp <= nowSec) return null;
      const meta = this.getMeta();
      if (payload.ver !== meta.tokenVersion) return null;
      if (typeof payload.sub !== 'string' || !payload.sub) return null;
      return payload as SessionPayload;
    } catch {
      return null;
    }
  }

  public extractSessionFromRequest(req: http.IncomingMessage): SessionPayload | null {
    const cookieToken = parseCookieHeader(req.headers.cookie, SESSION_COOKIE_NAME);
    if (cookieToken) {
      const verified = this.verifySessionToken(cookieToken);
      if (verified) return verified;
    }
    const authHeader = String(req.headers.authorization ?? '');
    if (authHeader.toLowerCase().startsWith('bearer ')) {
      const bearer = authHeader.slice(7).trim();
      const verified = this.verifySessionToken(bearer);
      if (verified) return verified;
    }
    return null;
  }

  private pruneRateLimitMaps(now: number): void {
    const cutoff = now - RATE_LIMIT_WINDOW_MS;
    this.globalFailures = this.globalFailures.filter((t) => t > cutoff);
    if (this.failuresByIp.size > 256) {
      for (const [key, list] of this.failuresByIp.entries()) {
        const alive = list.filter((t) => t > cutoff);
        if (alive.length === 0) {
          this.failuresByIp.delete(key);
        } else {
          this.failuresByIp.set(key, alive);
        }
      }
    }
    while (this.failuresByIp.size > RATE_LIMIT_MAX_TRACKED_IPS) {
      const oldestKey = this.failuresByIp.keys().next().value;
      if (!oldestKey) break;
      this.failuresByIp.delete(oldestKey);
    }
  }

  public checkRateLimit(ip: string): { allowed: boolean; retryAfterSec?: number } {
    const now = Date.now();
    const cutoff = now - RATE_LIMIT_WINDOW_MS;
    this.pruneRateLimitMaps(now);

    if (this.globalFailures.length >= RATE_LIMIT_GLOBAL_MAX_FAILURES) {
      const oldest = this.globalFailures[0];
      const retryAfterSec = Math.max(1, Math.ceil((oldest + RATE_LIMIT_WINDOW_MS - now) / 1000));
      return { allowed: false, retryAfterSec };
    }

    const list = (this.failuresByIp.get(ip) ?? []).filter((t) => t > cutoff);
    if (list.length === 0) {
      this.failuresByIp.delete(ip);
      return { allowed: true };
    }
    this.failuresByIp.set(ip, list);
    if (list.length >= RATE_LIMIT_MAX_FAILURES) {
      const oldest = list[0];
      const retryAfterSec = Math.max(1, Math.ceil((oldest + RATE_LIMIT_WINDOW_MS - now) / 1000));
      return { allowed: false, retryAfterSec };
    }
    return { allowed: true };
  }

  public recordFailure(ip: string): void {
    const now = Date.now();
    const cutoff = now - RATE_LIMIT_WINDOW_MS;
    this.pruneRateLimitMaps(now);
    const list = (this.failuresByIp.get(ip) ?? []).filter((t) => t > cutoff);
    list.push(now);
    this.failuresByIp.set(ip, list);
    this.globalFailures.push(now);
  }

  public clearFailures(ip: string): void {
    this.failuresByIp.delete(ip);
  }

  public login(ip: string, username: string, password: string): LoginResult {
    const rate = this.checkRateLimit(ip);
    if (!rate.allowed) {
      return {
        ok: false,
        status: 429,
        error: `尝试次数过多，请在 ${rate.retryAfterSec} 秒后重试`,
        retryAfterSec: rate.retryAfterSec,
      };
    }

    if (typeof password !== 'string' || password.length === 0 || password.length > MAX_PASSWORD_LENGTH) {
      this.recordFailure(ip);
      return {
        ok: false,
        status: 401,
        error: '用户名或密码错误',
      };
    }

    const meta = this.getMeta();
    const storedHash = this.secrets.getSecret(PASSWORD_HASH_KEY);
    const trimmedUser = username.trim();
    const userMatches = trimmedUser === meta.username;
    // Always run scrypt verification to avoid username timing enumeration
    const hashMatches = verifyPasswordHash(password, storedHash ?? DUMMY_PASSWORD_HASH);

    if (!storedHash || !userMatches || !hashMatches) {
      this.recordFailure(ip);
      return {
        ok: false,
        status: 401,
        error: '用户名或密码错误',
      };
    }

    this.clearFailures(ip);
    return {
      ok: true,
      token: this.issueSessionToken(),
      username: meta.username,
      mustChangePassword: meta.mustChangePassword,
    };
  }

  public changePassword(
    currentPassword: string,
    newPassword: string,
    newUsername?: string,
  ): { ok: true; token: string; username: string } | { ok: false; status: 400 | 401; error: string } {
    if (typeof currentPassword !== 'string' || currentPassword.length > MAX_PASSWORD_LENGTH) {
      return { ok: false, status: 401, error: '当前密码不正确' };
    }
    const storedHash = this.secrets.getSecret(PASSWORD_HASH_KEY);
    if (!storedHash || !verifyPasswordHash(currentPassword, storedHash)) {
      return { ok: false, status: 401, error: '当前密码不正确' };
    }
    if (
      typeof newPassword !== 'string' ||
      newPassword.trim().length < 8 ||
      newPassword.length > MAX_PASSWORD_LENGTH
    ) {
      return { ok: false, status: 400, error: '新密码长度需在 8–256 位之间（且不能全为空格）' };
    }

    const meta = this.getMeta();
    const nextUsername = typeof newUsername === 'string' && newUsername.trim() ? newUsername.trim() : meta.username;
    this.secrets.setSecret(PASSWORD_HASH_KEY, hashPassword(newPassword));
    this.saveMeta({
      username: nextUsername,
      mustChangePassword: false,
      tokenVersion: meta.tokenVersion + 1,
      updatedAt: new Date().toISOString(),
    });
    return {
      ok: true,
      token: this.issueSessionToken(),
      username: nextUsername,
    };
  }

  public resetPassword(opts: { username?: string; password?: string } = {}): InitialAdminCredentials {
    this.ensureSessionSecret();
    const meta = this.getMeta();
    const nextUsername = typeof opts.username === 'string' && opts.username.trim() ? opts.username.trim() : meta.username;
    const supplied = typeof opts.password === 'string' && opts.password.trim().length > 0;
    const nextPassword = supplied ? opts.password!.slice(0, MAX_PASSWORD_LENGTH) : generateReadablePassword(12);

    this.secrets.setSecret(PASSWORD_HASH_KEY, hashPassword(nextPassword));
    this.saveMeta({
      username: nextUsername,
      mustChangePassword: !supplied,
      tokenVersion: meta.tokenVersion + 1,
      updatedAt: new Date().toISOString(),
    });
    return { username: nextUsername, password: nextPassword };
  }
}
