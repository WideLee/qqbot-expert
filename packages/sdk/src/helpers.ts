import dns from 'node:dns';
import type { QQBotClient } from './client.js';
import { isRateLimitError, QQBotApiError } from './errors.js';
import { DEFAULT_USER_AGENT } from './version.js';
import {
  MediaFileType,
  InboundMessageType,
  type C2CMessageEventData,
  type C2CNudgeInfo,
  type ChatScope,
  type FetchLike,
  type GroupMessageEventData,
  type GroupNudgeInfo,
  type KeyboardPayload,
  type MediaUploadSource,
  type MessageCard,
  type QQBotEventType,
  type SendMessageResponse,
  type SuggestPrompt,
} from './types.js';

export interface ReplySessionOptions {
  scope: ChatScope;
  targetId: string;
  msgId?: string;
  eventId?: string;
  startSeq?: number;
}

/**
 * Passive reply helper that auto-increments `msg_seq` for each outbound message
 * anchored to the same inbound `msg_id` / `event_id`.
 */
export class ReplySession {
  private readonly client: QQBotClient;
  private readonly scope: ChatScope;
  private readonly targetId: string;
  private readonly msgId?: string;
  private readonly eventId?: string;
  private seq: number;

  constructor(client: QQBotClient, opts: ReplySessionOptions) {
    this.client = client;
    this.scope = opts.scope;
    this.targetId = opts.targetId;
    this.msgId = opts.msgId;
    this.eventId = opts.eventId;
    this.seq = opts.startSeq ?? 1;
  }

  public nextSeq(): number {
    const current = this.seq;
    this.seq += 1;
    return current;
  }

  public getCurrentSeq(): number {
    return this.seq;
  }

  private anchorFields(): { msg_id?: string; event_id?: string; msg_seq?: number } {
    if (this.msgId) return { msg_id: this.msgId, msg_seq: this.nextSeq() };
    if (this.eventId) return { event_id: this.eventId, msg_seq: this.nextSeq() };
    return {};
  }

  /**
   * Sends a text reply. When `opts.keyboard` is provided, automatically upgrades to
   * `msg_type: 2` (Markdown) because QQ clients silently hide inline keyboards on `msg_type: 0`.
   */
  public text(
    content: string,
    opts?: { keyboard?: KeyboardPayload; suggest_prompt?: SuggestPrompt[] },
  ): Promise<SendMessageResponse> {
    if (opts?.keyboard) {
      return this.markdown(content, opts);
    }
    const base = {
      msg_type: 0 as const,
      content,
      ...this.anchorFields(),
    };
    return this.scope === 'group'
      ? this.client.sendGroupMessage(this.targetId, base)
      : this.client.sendC2CMessage(this.targetId, { ...base, suggest_prompt: opts?.suggest_prompt });
  }

  public markdown(
    content: string,
    opts?: { keyboard?: KeyboardPayload; forceVerifyImageResource?: boolean; suggest_prompt?: SuggestPrompt[] },
  ): Promise<SendMessageResponse> {
    const base = {
      msg_type: 2 as const,
      markdown: {
        content,
        ...(opts?.forceVerifyImageResource !== undefined
          ? { force_verify_image_resource: opts.forceVerifyImageResource }
          : {}),
      },
      keyboard: opts?.keyboard,
      ...this.anchorFields(),
    };
    return this.scope === 'group'
      ? this.client.sendGroupMessage(this.targetId, base)
      : this.client.sendC2CMessage(this.targetId, { ...base, suggest_prompt: opts?.suggest_prompt });
  }

  public card(
    card: MessageCard,
    opts?: { keyboard?: KeyboardPayload; suggest_prompt?: SuggestPrompt[] },
  ): Promise<SendMessageResponse> {
    const base = {
      msg_type: 8 as const,
      card,
      keyboard: opts?.keyboard,
      ...this.anchorFields(),
    };
    return this.scope === 'group'
      ? this.client.sendGroupMessage(this.targetId, base)
      : this.client.sendC2CMessage(this.targetId, { ...base, suggest_prompt: opts?.suggest_prompt });
  }

  public image(
    source: MediaUploadSource,
    opts?: { content?: string; keyboard?: KeyboardPayload },
  ): Promise<SendMessageResponse> {
    return this.client.sendMedia(this.scope, this.targetId, {
      fileType: MediaFileType.IMAGE,
      source,
      content: opts?.content,
      keyboard: opts?.keyboard,
      ...this.anchorFields(),
    });
  }

  public file(
    source: MediaUploadSource,
    opts?: { content?: string; keyboard?: KeyboardPayload },
  ): Promise<SendMessageResponse> {
    return this.client.sendMedia(this.scope, this.targetId, {
      fileType: MediaFileType.FILE,
      source,
      content: opts?.content,
      keyboard: opts?.keyboard,
      ...this.anchorFields(),
    });
  }
}

export interface StreamReplyOptions {
  userOpenid: string;
  msgId?: string;
  eventId?: string;
  msgSeq?: number;
  contentType?: 'text' | 'markdown';
  throttleMs?: number;
  maxFlushRetries?: number;
  rateLimitBaseDelayMs?: number;
}

/**
 * Throttled C2C streaming controller managing `index`, `stream_msg_id`,
 * `input_state` (1 -> 10 / 20), and `suggest_prompt` (only at state=20).
 */
export class StreamReplyController {
  private readonly client: QQBotClient;
  private readonly userOpenid: string;
  private readonly msgId?: string;
  private readonly eventId?: string;
  private readonly msgSeq: number;
  private readonly contentType: 'text' | 'markdown';
  private readonly throttleMs: number;
  private readonly maxFlushRetries: number;
  private readonly rateLimitBaseDelayMs: number;

  private index = 0;
  private streamMsgId?: string;
  private pendingText = '';
  private lastSentText = '';
  private lastFlushAt = 0;
  private pendingTimer: NodeJS.Timeout | null = null;
  private inFlight: Promise<SendMessageResponse | undefined> | null = null;
  private completed = false;

  constructor(client: QQBotClient, opts: StreamReplyOptions) {
    this.client = client;
    this.userOpenid = opts.userOpenid;
    this.msgId = opts.msgId;
    this.eventId = opts.eventId;
    this.msgSeq = opts.msgSeq ?? 1;
    this.contentType = opts.contentType ?? 'markdown';
    this.throttleMs = Math.max(300, opts.throttleMs ?? 500);
    this.maxFlushRetries = opts.maxFlushRetries ?? 2;
    this.rateLimitBaseDelayMs = opts.rateLimitBaseDelayMs ?? 400;
  }

  public getStreamMsgId(): string | undefined {
    return this.streamMsgId;
  }

  public async update(fullText: string): Promise<SendMessageResponse | undefined> {
    if (this.completed) return undefined;
    this.pendingText = fullText;
    const elapsed = Date.now() - this.lastFlushAt;
    if (elapsed >= this.throttleMs && !this.inFlight) {
      return this.flush(1);
    }
    if (!this.pendingTimer) {
      const wait = Math.max(0, this.throttleMs - elapsed);
      this.pendingTimer = setTimeout(() => {
        this.pendingTimer = null;
        if (!this.completed) {
          void this.flush(1).catch(() => {});
        }
      }, wait);
      this.pendingTimer.unref?.();
    }
    return undefined;
  }

  public async complete(opts?: { suggestPrompt?: SuggestPrompt[]; finalText?: string }): Promise<SendMessageResponse | undefined> {
    if (this.completed) return undefined;
    this.completed = true;
    if (opts?.finalText !== undefined) {
      this.pendingText = opts.finalText;
    }
    if (this.pendingTimer) {
      clearTimeout(this.pendingTimer);
      this.pendingTimer = null;
    }
    if (this.inFlight) {
      await this.inFlight.catch(() => {});
    }
    const state: 10 | 20 = opts?.suggestPrompt && opts.suggestPrompt.length > 0 ? 20 : 10;
    return this.flush(state, opts?.suggestPrompt);
  }

  public cancel(): void {
    this.completed = true;
    if (this.pendingTimer) {
      clearTimeout(this.pendingTimer);
      this.pendingTimer = null;
    }
  }

  private async flush(
    state: 1 | 10 | 11 | 20,
    suggestPrompt?: SuggestPrompt[],
  ): Promise<SendMessageResponse | undefined> {
    if (this.inFlight) return undefined;
    if (state === 1 && this.pendingText === this.lastSentText) return undefined;

    const task = this.doFlush(state, suggestPrompt);
    this.inFlight = task;
    try {
      return await task;
    } finally {
      this.inFlight = null;
    }
  }

  private async doFlush(
    state: 1 | 10 | 11 | 20,
    suggestPrompt?: SuggestPrompt[],
  ): Promise<SendMessageResponse | undefined> {
    const text = this.pendingText;
    let attempt = 0;

    while (true) {
      const currentIndex = this.index;
      this.index += 1;
      try {
        const res = await this.client.sendStreamMessage(this.userOpenid, {
          input_mode: 'replace',
          input_state: state,
          index: currentIndex,
          content_type: this.contentType,
          content_raw: text,
          msg_id: this.msgId,
          event_id: this.eventId,
          msg_seq: this.msgSeq,
          stream_msg_id: this.streamMsgId,
          ...(state === 20 && suggestPrompt?.length ? { suggest_prompt: suggestPrompt } : {}),
        });
        if (!this.streamMsgId && (res.stream_msg_id || res.id)) {
          this.streamMsgId = res.stream_msg_id ?? res.id;
        }
        this.lastSentText = text;
        this.lastFlushAt = Date.now();
        return res;
      } catch (err) {
        const code = err instanceof QQBotApiError ? err.errCode : undefined;
        const message = err instanceof Error ? err.message : String(err);
        if (isRateLimitError(code, message) && attempt < this.maxFlushRetries) {
          const delay = this.rateLimitBaseDelayMs * Math.pow(2, attempt);
          attempt += 1;
          await new Promise((r) => setTimeout(r, delay));
          continue;
        }
        throw err;
      }
    }
  }
}

/**
 * Sliding-window TTL event/message deduplicator to prevent duplicate processing
 * across WebSocket resumes or Webhook retries.
 */
export class EventDeduplicator {
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;
  private readonly seen = new Map<string, number>();

  constructor(opts?: { ttlMs?: number; maxEntries?: number; now?: () => number }) {
    this.ttlMs = opts?.ttlMs ?? 5 * 60 * 1000;
    this.maxEntries = opts?.maxEntries ?? 5000;
    this.now = opts?.now ?? (() => Date.now());
  }

  private prune(current: number): void {
    for (const [k, exp] of this.seen.entries()) {
      if (exp <= current) this.seen.delete(k);
    }
    while (this.seen.size > this.maxEntries) {
      const first = this.seen.keys().next().value;
      if (!first) break;
      this.seen.delete(first);
    }
  }

  /** Returns true if key was already seen within TTL; otherwise marks it and returns false. */
  public hasOrMark(key: string): boolean {
    const current = this.now();
    this.prune(current);
    const exp = this.seen.get(key);
    if (exp !== undefined && exp > current) {
      return true;
    }
    this.seen.set(key, current + this.ttlMs);
    return false;
  }

  public clear(): void {
    this.seen.clear();
  }
}

/**
 * Per-key sliding-window rate limiter (e.g., 20 QPM per group/user proactive guard).
 */
export class SlidingWindowRateLimiter {
  private readonly limit: number;
  private readonly windowMs: number;
  private readonly now: () => number;
  private readonly buckets = new Map<string, number[]>();

  constructor(opts: { limit: number; windowMs?: number; now?: () => number }) {
    this.limit = Math.max(1, opts.limit);
    this.windowMs = opts.windowMs ?? 60_000;
    this.now = opts.now ?? (() => Date.now());
  }

  private trim(key: string, current: number): number[] {
    const arr = this.buckets.get(key) ?? [];
    const cutoff = current - this.windowMs;
    const kept = arr.filter((t) => t > cutoff);
    if (kept.length > 0) this.buckets.set(key, kept);
    else this.buckets.delete(key);
    return kept;
  }

  public tryAcquire(key: string): boolean {
    const current = this.now();
    const kept = this.trim(key, current);
    if (kept.length >= this.limit) return false;
    kept.push(current);
    this.buckets.set(key, kept);
    return true;
  }

  public remaining(key: string): number {
    const kept = this.trim(key, this.now());
    return Math.max(0, this.limit - kept.length);
  }
}

const PRIVATE_IP_RANGES: Array<[number, number]> = [
  [0x0a000000, 8], // 10.0.0.0/8
  [0xac100000, 12], // 172.16.0.0/12
  [0xc0a80000, 16], // 192.168.0.0/16
  [0x7f000000, 8], // 127.0.0.0/8
  [0xa9fe0000, 16], // 169.254.0.0/16
];

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const val = ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
  return PRIVATE_IP_RANGES.some(([network, prefix]) => {
    const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
    return (val & mask) === (network >>> 0);
  });
}

/**
 * Safely downloads an inbound QQ attachment over HTTPS with SSRF protection and size cap.
 */
export async function downloadAttachment(
  url: string,
  opts?: { maxBytes?: number; timeoutMs?: number; fetchImpl?: FetchLike },
): Promise<{ data: Buffer; contentType: string }> {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:') {
    throw new Error(`Only HTTPS attachments are allowed (got ${parsed.protocol})`);
  }

  if (!opts?.fetchImpl) {
    const addresses = await dns.promises.resolve4(parsed.hostname);
    for (const addr of addresses) {
      if (isPrivateIpv4(addr)) {
        throw new Error(`SSRF blocked: ${parsed.hostname} resolves to private IP ${addr}`);
      }
    }
  }

  const maxBytes = opts?.maxBytes ?? 50 * 1024 * 1024;
  if (opts?.fetchImpl) {
    const res = await opts.fetchImpl(url, {
      method: 'GET',
      headers: { 'User-Agent': DEFAULT_USER_AGENT },
    });
    if (!res.ok) throw new Error(`Attachment download failed: HTTP ${res.status}`);
    const data = res.arrayBuffer
      ? Buffer.from(await res.arrayBuffer())
      : Buffer.from(await res.text(), 'utf8');
    if (data.length > maxBytes) throw new Error(`Attachment exceeds max size (${maxBytes} bytes)`);
    return {
      data,
      contentType: res.headers.get('content-type') ?? 'application/octet-stream',
    };
  }

  const res = await fetch(url, {
    headers: { 'User-Agent': DEFAULT_USER_AGENT },
    signal: AbortSignal.timeout(opts?.timeoutMs ?? 60_000),
  });
  if (!res.ok) throw new Error(`Attachment download failed: HTTP ${res.status}`);
  const data = Buffer.from(await res.arrayBuffer());
  if (data.length > maxBytes) throw new Error(`Attachment exceeds max size (${maxBytes} bytes)`);
  return {
    data,
    contentType: res.headers.get('content-type') ?? 'application/octet-stream',
  };
}

export interface ParsedNudgeParticipant {
  id: string;
  openid: string;
  name: string;
  username?: string;
  memberNickname?: string;
  unionOpenid?: string;
  bot?: boolean;
  isYou?: boolean;
}

export interface ParsedNudgeEvent {
  scene: ChatScope;
  msgId: string;
  groupOpenid?: string;
  unionGroupOpenid?: string;
  content: string;
  action: string;
  timestamp?: string;
  from: ParsedNudgeParticipant;
  to: ParsedNudgeParticipant;
  isTargetingBot: boolean;
  raw?: C2CNudgeInfo | GroupNudgeInfo;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function parseNudgeParticipant(raw: unknown): ParsedNudgeParticipant {
  const obj = isPlainObject(raw) ? raw : {};
  const memberOpenid = typeof obj.member_openid === 'string' ? obj.member_openid : '';
  const userOpenid = typeof obj.user_openid === 'string' ? obj.user_openid : '';
  const rawId = typeof obj.id === 'string' ? obj.id : '';
  const openid = memberOpenid || userOpenid || rawId || '';
  const id = rawId || openid;
  const username = typeof obj.username === 'string' && obj.username.length > 0 ? obj.username : undefined;
  const memberNickname =
    typeof obj.member_nickname === 'string' && obj.member_nickname.length > 0 ? obj.member_nickname : undefined;
  const nickname = typeof obj.nickname === 'string' && obj.nickname.length > 0 ? obj.nickname : undefined;
  const unionOpenid = typeof obj.union_openid === 'string' ? obj.union_openid : undefined;
  const bot = typeof obj.bot === 'boolean' ? obj.bot : undefined;
  const isYou = typeof obj.is_you === 'boolean' ? obj.is_you : undefined;
  const name = memberNickname || username || nickname || openid || id;
  return {
    id,
    openid,
    name,
    ...(username !== undefined ? { username } : {}),
    ...(memberNickname !== undefined ? { memberNickname } : {}),
    ...(unionOpenid !== undefined ? { unionOpenid } : {}),
    ...(bot !== undefined ? { bot } : {}),
    ...(isYou !== undefined ? { isYou } : {}),
  };
}

/**
 * Checks whether an inbound message event payload is a QQBot poke/nudge event (`message_type === 104`).
 */
export function isNudgeMessage(
  data: unknown,
): data is (C2CMessageEventData | GroupMessageEventData) & { message_type: 104 } {
  if (!isPlainObject(data)) return false;
  return data.message_type === InboundMessageType.NUDGE;
}

/**
 * Parses an inbound C2C or Group poke/nudge message (`message_type === 104`) into a normalized structure.
 * Returns `null` for non-nudge messages.
 */
export function parseNudgeEvent(data: unknown, eventType?: QQBotEventType): ParsedNudgeEvent | null {
  if (!isNudgeMessage(data)) return null;
  const d = data as unknown as Record<string, unknown>;
  const groupOpenid = typeof d.group_openid === 'string' && d.group_openid.length > 0 ? d.group_openid : undefined;
  const scene: ChatScope =
    groupOpenid || eventType === 'GROUP_AT_MESSAGE_CREATE' || eventType === 'GROUP_MESSAGE_CREATE' ? 'group' : 'c2c';
  const rawNudge = isPlainObject(d.nudge) ? d.nudge : undefined;
  const authorObj = isPlainObject(d.author) ? d.author : undefined;
  const nudgeFromObj = isPlainObject(rawNudge?.from) ? rawNudge.from : undefined;
  let fromSource: unknown = authorObj;
  if (nudgeFromObj && authorObj) {
    const merged: Record<string, unknown> = { ...authorObj };
    for (const [k, v] of Object.entries(nudgeFromObj)) {
      if (v !== undefined && v !== null && v !== '') {
        merged[k] = v;
      }
    }
    fromSource = merged;
  } else if (nudgeFromObj) {
    fromSource = nudgeFromObj;
  }
  const from = parseNudgeParticipant(fromSource);
  const to = parseNudgeParticipant(rawNudge?.to);

  let isTargetingBot: boolean;
  if (typeof to.isYou === 'boolean') {
    isTargetingBot = to.isYou;
  } else if (scene === 'group') {
    isTargetingBot = eventType === 'GROUP_AT_MESSAGE_CREATE' ? true : typeof to.bot === 'boolean' ? to.bot : false;
  } else if (typeof to.bot === 'boolean') {
    isTargetingBot = to.bot;
  } else if (to.openid && from.openid) {
    isTargetingBot = to.openid !== from.openid;
  } else {
    isTargetingBot = true;
  }

  const rawAction = typeof rawNudge?.action === 'string' ? rawNudge.action.trim() : '';
  const action = rawAction || '戳一戳';
  const content = typeof d.content === 'string' ? d.content : '';
  const msgId = typeof d.id === 'string' ? d.id : '';
  const unionGroupOpenid = typeof d.union_group_openid === 'string' ? d.union_group_openid : undefined;
  const timestamp = typeof d.timestamp === 'string' ? d.timestamp : undefined;

  return {
    scene,
    msgId,
    ...(groupOpenid ? { groupOpenid } : {}),
    ...(unionGroupOpenid ? { unionGroupOpenid } : {}),
    content,
    action,
    ...(timestamp ? { timestamp } : {}),
    from,
    to,
    isTargetingBot,
    ...(rawNudge ? { raw: rawNudge as unknown as C2CNudgeInfo | GroupNudgeInfo } : {}),
  };
}
