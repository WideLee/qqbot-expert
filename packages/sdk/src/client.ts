import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { QQBotApiError, diagnoseError, isRetryableError, isTokenInvalidError } from './errors.js';
import { ReplySession, StreamReplyController, type ReplySessionOptions, type StreamReplyOptions } from './helpers.js';
import { DEFAULT_USER_AGENT } from './version.js';
import {
  DEFAULT_API_BASE_URL,
  DEFAULT_TOKEN_URL,
  MediaFileType,
  type ApproveJoinRequestBody,
  type BotInfo,
  type ChatScope,
  type CreatePanelRequest,
  type FetchLike,
  type GroupAnnounceItem,
  type GroupBlacklistItem,
  type GroupBlacklistUpdateRequest,
  type GroupBotState,
  type GroupInfo,
  type GroupJoinRequestItem,
  type GroupMemberItem,
  type GroupMuteSetting,
  type GroupMuteUpdateRequest,
  type GuildInfo,
  type JoinApprovalStrategy,
  type KeyboardPayload,
  type ListPanelsResponse,
  type MarkdownImageCompleteResponse,
  type MarkdownImageContentType,
  type MarkdownImageListResponse,
  type MarkdownImagePrepareRequest,
  type MarkdownImagePrepareResponse,
  type MediaFileTypeValue,
  type MediaUploadSource,
  type MenuConfig,
  type OutboundSentMessage,
  type PanelContent,
  type PanelItem,
  type PanelRecord,
  type PanelScope,
  type PanelTargetUpdateRequest,
  type QQBotClientOptions,
  type SendC2CMessageRequest,
  type SendGroupMessageRequest,
  type SendMessageResponse,
  type SendStreamMessageRequest,
  type TokenResponse,
  type UploadMediaRequest,
  type UploadMediaResponse,
  type UploadPartFinishRequest,
  type UploadPrepareRequest,
  type UploadPrepareResponse,
  type UploadProgress,
  type UrlLinkResponse,
  type UserInfo,
} from './types.js';

export interface GracefulResult<T> {
  ok: boolean;
  data?: T;
  errCode?: number;
  message?: string;
  traceId?: string;
  diagnosis?: ReturnType<typeof diagnoseError>;
}

const TOKEN_OVERLAP_MS = 60_000;
const SMALL_UPLOAD_LIMIT_BYTES = 5 * 1024 * 1024;
const MD5_10M_SIZE = 10_002_432;
const MAX_CONCURRENT_PARTS = 10;

function scopeBasePath(scope: ChatScope, targetId: string): string {
  return scope === 'c2c'
    ? `/v2/users/${encodeURIComponent(targetId)}`
    : `/v2/groups/${encodeURIComponent(targetId)}`;
}

async function computeFileHashes(
  source: { kind: 'buffer'; buffer: Buffer } | { kind: 'localPath'; path: string; size: number },
): Promise<{ md5: string; sha1: string; md5_10m: string; size: number }> {
  if (source.kind === 'buffer') {
    const md5 = crypto.createHash('md5').update(source.buffer).digest('hex');
    const sha1 = crypto.createHash('sha1').update(source.buffer).digest('hex');
    const md5_10m =
      source.buffer.length > MD5_10M_SIZE
        ? crypto.createHash('md5').update(source.buffer.subarray(0, MD5_10M_SIZE)).digest('hex')
        : md5;
    return { md5, sha1, md5_10m, size: source.buffer.length };
  }

  return new Promise((resolve, reject) => {
    const md5 = crypto.createHash('md5');
    const sha1 = crypto.createHash('sha1');
    const md5_10m = crypto.createHash('md5');
    let consumed = 0;
    const needs10m = source.size > MD5_10M_SIZE;
    const stream = fs.createReadStream(source.path);
    stream.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      md5.update(buf);
      sha1.update(buf);
      if (needs10m) {
        const remaining = MD5_10M_SIZE - consumed;
        if (remaining > 0) {
          md5_10m.update(remaining >= buf.length ? buf : buf.subarray(0, remaining));
        }
      }
      consumed += buf.length;
    });
    stream.on('end', () => {
      const md5Hex = md5.digest('hex');
      resolve({
        md5: md5Hex,
        sha1: sha1.digest('hex'),
        md5_10m: needs10m ? md5_10m.digest('hex') : md5Hex,
        size: source.size,
      });
    });
    stream.on('error', reject);
  });
}

async function readChunk(
  source: { kind: 'buffer'; buffer: Buffer } | { kind: 'localPath'; path: string },
  offset: number,
  length: number,
): Promise<Buffer> {
  if (source.kind === 'buffer') {
    return source.buffer.subarray(offset, offset + length);
  }
  const handle = await fs.promises.open(source.path, 'r');
  try {
    const buf = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buf, 0, length, offset);
    return bytesRead < length ? buf.subarray(0, bytesRead) : buf;
  } finally {
    await handle.close();
  }
}

export class QQBotClient {
  private readonly appId: string;
  private readonly clientSecret: string;
  private readonly apiBaseUrl: string;
  private readonly tokenUrl: string;
  private readonly fetchImpl: FetchLike;
  private readonly userAgent: string;
  private readonly maxRetries: number;
  private readonly retryBaseDelayMs: number;
  private readonly now: () => number;
  private readonly onMessageSent?: (record: OutboundSentMessage) => void;

  private accessToken: string | null = null;
  private tokenExpiresAt = 0;
  private inflightTokenRefresh: Promise<string> | null = null;

  public readonly group: {
    getInfo: (groupOpenid: string) => Promise<GroupInfo>;
    getBotState: (groupOpenid: string) => Promise<GroupBotState>;
    getAnnounces: (groupOpenid: string, opts?: { cursor?: string; limit?: number }) => Promise<{ announces: GroupAnnounceItem[]; next_cursor?: string }>;
    getMembers: (groupOpenid: string, cursorOrLimit?: string | number, cursor?: string) => Promise<{ members: GroupMemberItem[]; next_cursor?: string }>;
    getMember: (groupOpenid: string, memberOpenid: string) => Promise<GroupMemberItem>;
    batchRemoveMembers: (groupOpenid: string, memberOpenids: string[]) => Promise<{ remove_members_result?: string }>;
    getBlacklist: (groupOpenid: string) => Promise<{ members?: GroupBlacklistItem[]; next_cursor?: string }>;
    updateBlacklist: (groupOpenid: string, body: GroupBlacklistUpdateRequest) => Promise<Record<string, unknown>>;
    getMuteSetting: (groupOpenid: string) => Promise<GroupMuteSetting>;
    updateMuteSetting: (groupOpenid: string, body: GroupMuteUpdateRequest) => Promise<Record<string, unknown>>;
    listJoinRequests: (groupOpenid: string, opts?: { cursor?: string; limit?: number }) => Promise<{ list?: GroupJoinRequestItem[]; join_requests?: GroupJoinRequestItem[]; next_cursor?: string }>;
    approveJoinRequest: (groupOpenid: string, memberOpenid: string, body: ApproveJoinRequestBody) => Promise<Record<string, unknown>>;
    listJoinStrategies: () => Promise<{ strategies?: JoinApprovalStrategy[] }>;
    createJoinStrategy: (body: JoinApprovalStrategy) => Promise<JoinApprovalStrategy>;
    updateJoinStrategy: (strategyId: string, body: Partial<JoinApprovalStrategy>) => Promise<JoinApprovalStrategy>;
    deleteJoinStrategy: (strategyId: string) => Promise<void>;
    sendMessage: (groupOpenid: string, payload: SendGroupMessageRequest) => Promise<SendMessageResponse>;
    recallMessage: (groupOpenid: string, messageId: string, hidetip?: boolean) => Promise<void>;
    sendFile: (groupOpenid: string, source: MediaUploadSource, opts?: { content?: string; msg_id?: string; event_id?: string; msg_seq?: number; keyboard?: KeyboardPayload }) => Promise<SendMessageResponse>;
    sendImage: (groupOpenid: string, source: MediaUploadSource, opts?: { content?: string; msg_id?: string; event_id?: string; msg_seq?: number; keyboard?: KeyboardPayload }) => Promise<SendMessageResponse>;
  };

  public readonly c2c: {
    getUserInfo: (userOpenid: string) => Promise<UserInfo>;
    sendMessage: (userOpenid: string, payload: SendC2CMessageRequest) => Promise<SendMessageResponse>;
    sendStreamMessage: (userOpenid: string, payload: SendStreamMessageRequest) => Promise<SendMessageResponse>;
    sendInputNotify: (userOpenid: string, opts?: { msgId?: string; inputSecond?: number }) => Promise<SendMessageResponse>;
    recallMessage: (userOpenid: string, messageId: string, hidetip?: boolean) => Promise<void>;
    createStreamReply: (opts: StreamReplyOptions) => StreamReplyController;
    sendFile: (userOpenid: string, source: MediaUploadSource, opts?: { content?: string; msg_id?: string; event_id?: string; msg_seq?: number; keyboard?: KeyboardPayload }) => Promise<SendMessageResponse>;
    sendImage: (userOpenid: string, source: MediaUploadSource, opts?: { content?: string; msg_id?: string; event_id?: string; msg_seq?: number; keyboard?: KeyboardPayload }) => Promise<SendMessageResponse>;
  };

  public readonly media: {
    uploadGroup: (groupOpenid: string, payload: UploadMediaRequest) => Promise<UploadMediaResponse>;
    uploadC2C: (userOpenid: string, payload: UploadMediaRequest) => Promise<UploadMediaResponse>;
    uploadPrepare: (scope: ChatScope, targetId: string, payload: UploadPrepareRequest) => Promise<UploadPrepareResponse>;
    uploadPartFinish: (scope: ChatScope, targetId: string, payload: UploadPartFinishRequest) => Promise<Record<string, unknown>>;
    uploadChunked: QQBotClient['uploadChunked'];
    uploadAuto: QQBotClient['uploadMediaAuto'];
    uploadMarkdownImage: QQBotClient['uploadMarkdownImage'];
    listMarkdownImages: (cursor?: string) => Promise<MarkdownImageListResponse>;
    deleteMarkdownImage: (imageId: string) => Promise<void>;
  };

  public readonly menu: {
    getMenu: () => Promise<MenuConfig>;
    putMenu: (menu: MenuConfig) => Promise<{ version?: number }>;
    listPanels: (scope: PanelScope, opts?: { cursor?: string; limit?: number }) => Promise<ListPanelsResponse>;
    getPanel: (panelId: string) => Promise<PanelRecord>;
    createPanel: (panel: CreatePanelRequest | PanelItem) => Promise<PanelRecord>;
    updatePanel: (panelId: string, panel: { panel: PanelContent } | Partial<PanelItem>) => Promise<PanelRecord>;
    deletePanel: (panelId: string) => Promise<void>;
    updatePanelTarget: (panelId: string, body: PanelTargetUpdateRequest) => Promise<void>;
  };

  public readonly guild: {
    list: () => Promise<GuildInfo[]>;
    sendChannelMessage: (channelId: string, body: Record<string, unknown>) => Promise<SendMessageResponse>;
    sendDmMessage: (guildId: string, body: Record<string, unknown>) => Promise<SendMessageResponse>;
  };

  constructor(options: QQBotClientOptions) {
    this.appId = options.appId;
    this.clientSecret = options.clientSecret;
    this.apiBaseUrl = (options.apiBaseUrl ?? DEFAULT_API_BASE_URL).replace(/\/+$/, '');
    this.tokenUrl = options.tokenUrl ?? DEFAULT_TOKEN_URL;
    this.fetchImpl = options.fetchImpl ?? (globalThis.fetch.bind(globalThis) as unknown as FetchLike);
    this.userAgent = options.userAgent?.trim() || DEFAULT_USER_AGENT;
    this.maxRetries = options.maxRetries ?? 2;
    this.retryBaseDelayMs = options.retryBaseDelayMs ?? 1000;
    this.now = options.now ?? (() => Date.now());
    this.onMessageSent = options.onMessageSent;

    this.group = {
      getInfo: (g) => this.getGroupInfo(g),
      getBotState: (g) => this.getGroupBotState(g),
      getAnnounces: (g, o) => this.getGroupAnnounces(g, o),
      getMembers: (g, cursorOrLimit, cursor) => this.getGroupMembers(g, cursorOrLimit, cursor),
      getMember: (g, m) => this.getGroupMember(g, m),
      batchRemoveMembers: (g, ids) => this.batchRemoveGroupMembers(g, ids),
      getBlacklist: (g) => this.getGroupBlacklist(g),
      updateBlacklist: (g, b) => this.updateGroupBlacklist(g, b),
      getMuteSetting: (g) => this.getGroupMuteSetting(g),
      updateMuteSetting: (g, b) => this.updateGroupMuteSetting(g, b),
      listJoinRequests: (g, o) => this.listGroupJoinRequests(g, o),
      approveJoinRequest: (g, m, b) => this.approveGroupJoinRequest(g, m, b),
      listJoinStrategies: () => this.listJoinApprovalStrategies(),
      createJoinStrategy: (b) => this.createJoinApprovalStrategy(b),
      updateJoinStrategy: (id, b) => this.updateJoinApprovalStrategy(id, b),
      deleteJoinStrategy: (id) => this.deleteJoinApprovalStrategy(id),
      sendMessage: (g, p) => this.sendGroupMessage(g, p),
      recallMessage: (g, id, h) => this.recallGroupMessage(g, id, h),
      sendFile: (g, s, o) => this.sendFile('group', g, s, o),
      sendImage: (g, s, o) => this.sendImage('group', g, s, o),
    };

    this.c2c = {
      getUserInfo: (u) => this.getUserInfo(u),
      sendMessage: (u, p) => this.sendC2CMessage(u, p),
      sendStreamMessage: (u, p) => this.sendStreamMessage(u, p),
      sendInputNotify: (u, o) => this.sendInputNotify(u, o),
      recallMessage: (u, id, h) => this.recallC2CMessage(u, id, h),
      createStreamReply: (o) => this.createStreamReply(o),
      sendFile: (u, s, o) => this.sendFile('c2c', u, s, o),
      sendImage: (u, s, o) => this.sendImage('c2c', u, s, o),
    };

    this.media = {
      uploadGroup: (g, p) => this.uploadGroupMedia(g, p),
      uploadC2C: (u, p) => this.uploadC2CMedia(u, p),
      uploadPrepare: (s, t, p) => this.uploadPrepare(s, t, p),
      uploadPartFinish: (s, t, p) => this.uploadPartFinish(s, t, p),
      uploadChunked: (s, t, o) => this.uploadChunked(s, t, o),
      uploadAuto: (s, t, o) => this.uploadMediaAuto(s, t, o),
      uploadMarkdownImage: (o) => this.uploadMarkdownImage(o),
      listMarkdownImages: (c) => this.listMarkdownImages(c),
      deleteMarkdownImage: (id) => this.deleteMarkdownImage(id),
    };

    this.menu = {
      getMenu: () => this.getMenu(),
      putMenu: (m) => this.putMenu(m),
      listPanels: (scope, opts) => this.listPanels(scope, opts),
      getPanel: (id) => this.getPanel(id),
      createPanel: (p) => this.createPanel(p),
      updatePanel: (id, p) => this.updatePanel(id, p),
      deletePanel: (id) => this.deletePanel(id),
      updatePanelTarget: (id, b) => this.updatePanelTarget(id, b),
    };

    this.guild = {
      list: () => this.getUserGuilds(),
      sendChannelMessage: (c, b) => this.sendChannelMessage(c, b),
      sendDmMessage: (g, b) => this.sendDmMessage(g, b),
    };
  }

  public createReplySession(opts: ReplySessionOptions): ReplySession {
    return new ReplySession(this, opts);
  }

  public createStreamReply(opts: StreamReplyOptions): StreamReplyController {
    return new StreamReplyController(this, opts);
  }

  private extractButtons(keyboard?: KeyboardPayload): string[] | undefined {
    const labels = keyboard?.content?.rows?.flatMap((r) => r.buttons.map((b) => b.render_data.label)).filter(Boolean);
    return labels && labels.length > 0 ? labels : undefined;
  }

  private emitSentMessage(record: OutboundSentMessage): void {
    if (!this.onMessageSent) return;
    try {
      this.onMessageSent(record);
    } catch {
      // Never break outbound send because of observer hook error
    }
  }

  public getCachedTokenState(): { hasToken: boolean; expiresAt: number } {
    return {
      hasToken: Boolean(this.accessToken),
      expiresAt: this.tokenExpiresAt,
    };
  }

  public invalidateToken(): void {
    this.accessToken = null;
    this.tokenExpiresAt = 0;
  }

  public async getAccessToken(forceRefresh = false): Promise<string> {
    const current = this.now();
    if (!forceRefresh && this.accessToken && current < this.tokenExpiresAt - TOKEN_OVERLAP_MS) {
      return this.accessToken;
    }

    if (this.inflightTokenRefresh) {
      return this.inflightTokenRefresh;
    }

    this.inflightTokenRefresh = (async () => {
      const response = await this.fetchImpl(this.tokenUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'User-Agent': this.userAgent,
        },
        body: JSON.stringify({
          appId: this.appId,
          clientSecret: this.clientSecret,
        }),
      });

      const traceId = response.headers.get('X-Tps-trace-ID') ?? response.headers.get('x-tps-trace-id') ?? undefined;
      const rawText = await response.text();
      let parsed: Partial<TokenResponse> & { err_code?: number; message?: string; trace_id?: string } = {};
      try {
        parsed = rawText ? JSON.parse(rawText) : {};
      } catch {
        // leave empty
      }

      if (!response.ok || !parsed.access_token) {
        throw new QQBotApiError({
          httpStatus: response.status,
          errCode: parsed.err_code ?? response.status,
          message: parsed.message ?? '获取 AccessToken 失败，请检查 AppID 和 AppSecret',
          traceId: parsed.trace_id ?? traceId,
          rawBody: parsed,
        });
      }

      const expiresInSec = Number(parsed.expires_in ?? 7200) || 7200;
      this.accessToken = parsed.access_token;
      this.tokenExpiresAt = this.now() + expiresInSec * 1000;
      return this.accessToken;
    })();

    try {
      return await this.inflightTokenRefresh;
    } finally {
      this.inflightTokenRefresh = null;
    }
  }

  public async request<T>(method: string, reqPath: string, body?: unknown): Promise<T> {
    let attempt = 0;
    let tokenRefreshed = false;

    while (true) {
      const token = await this.getAccessToken(false);
      const url = `${this.apiBaseUrl}${reqPath.startsWith('/') ? reqPath : `/${reqPath}`}`;
      const response = await this.fetchImpl(url, {
        method,
        headers: {
          Authorization: `QQBot ${token}`,
          'Content-Type': 'application/json; charset=utf-8',
          'User-Agent': this.userAgent,
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });

      const headerTraceId = response.headers.get('X-Tps-trace-ID') ?? response.headers.get('x-tps-trace-id') ?? undefined;
      const rawText = await response.text();
      let parsed: unknown = {};
      if (rawText) {
        try {
          parsed = JSON.parse(rawText);
        } catch {
          parsed = { raw: rawText };
        }
      }

      const obj = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
      const errCode = typeof obj.err_code === 'number' ? obj.err_code : undefined;
      const traceId = (typeof obj.trace_id === 'string' ? obj.trace_id : undefined) ?? headerTraceId;

      if (response.ok && (!errCode || errCode === 0)) {
        if (traceId && parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return { ...obj, trace_id: traceId } as T;
        }
        return parsed as T;
      }

      const apiErr = new QQBotApiError({
        httpStatus: response.status,
        errCode: errCode ?? response.status,
        message: typeof obj.message === 'string' ? obj.message : `HTTP ${response.status}`,
        traceId,
        rawBody: parsed,
      });

      if (isTokenInvalidError(apiErr.errCode) && !tokenRefreshed) {
        tokenRefreshed = true;
        this.invalidateToken();
        await this.getAccessToken(true);
        continue;
      }

      if (isRetryableError(apiErr.errCode) && !isTokenInvalidError(apiErr.errCode) && attempt < this.maxRetries) {
        const delay = this.retryBaseDelayMs * Math.pow(2, attempt) + Math.floor(Math.random() * 120);
        attempt += 1;
        await new Promise((resolve) => setTimeout(resolve, delay));
        continue;
      }

      throw apiErr;
    }
  }

  public async callGracefully<T>(fn: () => Promise<T>): Promise<GracefulResult<T>> {
    try {
      const data = await fn();
      return { ok: true, data };
    } catch (err) {
      if (err instanceof QQBotApiError) {
        return {
          ok: false,
          errCode: err.errCode,
          message: err.message,
          traceId: err.traceId,
          diagnosis: diagnoseError(err.errCode, err.message),
        };
      }
      const message = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        message,
        diagnosis: diagnoseError(undefined, message),
      };
    }
  }

  // ── Core Bot & Discovery APIs ──

  public getBotInfo(): Promise<BotInfo> {
    return this.request<BotInfo>('GET', '/users/@me');
  }

  public getUserGuilds(): Promise<GuildInfo[]> {
    return this.request<GuildInfo[]>('GET', '/users/@me/guilds');
  }

  public generateUrlLink(callbackData?: string): Promise<UrlLinkResponse> {
    return this.request<UrlLinkResponse>(
      'POST',
      '/v2/generate_url_link',
      callbackData ? { callback_data: callbackData } : {},
    );
  }

  public getUserAgent(): string {
    return this.userAgent;
  }

  public getGatewayUrl(): Promise<{ url: string }> {
    return this.request<{ url: string }>('GET', '/gateway');
  }

  // ── Messaging ──

  public async sendGroupMessage(groupOpenid: string, payload: SendGroupMessageRequest): Promise<SendMessageResponse> {
    const res = await this.request<SendMessageResponse>(
      'POST',
      `/v2/groups/${encodeURIComponent(groupOpenid)}/messages`,
      payload,
    );
    this.emitSentMessage({
      sceneType: 'group',
      sceneId: groupOpenid,
      msgType: payload.msg_type,
      content: payload.content,
      markdown: payload.markdown?.content,
      mediaFileInfo: payload.media?.file_info,
      buttons: this.extractButtons(payload.keyboard),
      msgId: res.id,
      timestamp: new Date(this.now()).toISOString(),
    });
    return res;
  }

  public async sendC2CMessage(userOpenid: string, payload: SendC2CMessageRequest): Promise<SendMessageResponse> {
    const res = await this.request<SendMessageResponse>(
      'POST',
      `/v2/users/${encodeURIComponent(userOpenid)}/messages`,
      payload,
    );
    this.emitSentMessage({
      sceneType: 'c2c',
      sceneId: userOpenid,
      msgType: payload.msg_type,
      content: payload.content,
      markdown: payload.markdown?.content,
      mediaFileInfo: payload.media?.file_info,
      buttons: this.extractButtons(payload.keyboard),
      msgId: res.id,
      timestamp: new Date(this.now()).toISOString(),
    });
    return res;
  }

  public sendInputNotify(
    userOpenid: string,
    opts?: { msgId?: string; inputSecond?: number; msgSeq?: number },
  ): Promise<SendMessageResponse> {
    return this.request<SendMessageResponse>('POST', `/v2/users/${encodeURIComponent(userOpenid)}/messages`, {
      msg_type: 6,
      input_notify: { input_type: 1, input_second: opts?.inputSecond ?? 60 },
      msg_seq: opts?.msgSeq ?? 1,
      ...(opts?.msgId ? { msg_id: opts.msgId } : {}),
    });
  }

  public async sendStreamMessage(userOpenid: string, payload: SendStreamMessageRequest): Promise<SendMessageResponse> {
    const res = await this.request<SendMessageResponse>(
      'POST',
      `/v2/users/${encodeURIComponent(userOpenid)}/stream_messages`,
      payload,
    );
    if (payload.input_state === 10 || payload.input_state === 20) {
      this.emitSentMessage({
        sceneType: 'c2c',
        sceneId: userOpenid,
        msgType: payload.content_type === 'markdown' ? 2 : 0,
        content: payload.content_type === 'text' ? payload.content_raw : undefined,
        markdown: payload.content_type === 'markdown' ? payload.content_raw : undefined,
        msgId: res.id,
        timestamp: new Date(this.now()).toISOString(),
      });
    }
    return res;
  }

  public sendChannelMessage(channelId: string, body: Record<string, unknown>): Promise<SendMessageResponse> {
    return this.request<SendMessageResponse>('POST', `/channels/${encodeURIComponent(channelId)}/messages`, body);
  }

  public sendDmMessage(guildId: string, body: Record<string, unknown>): Promise<SendMessageResponse> {
    return this.request<SendMessageResponse>('POST', `/dms/${encodeURIComponent(guildId)}/messages`, body);
  }

  public recallGroupMessage(groupOpenid: string, messageId: string, hidetip = false): Promise<void> {
    const query = hidetip ? '?hidetip=true' : '';
    return this.request<void>(
      'DELETE',
      `/v2/groups/${encodeURIComponent(groupOpenid)}/messages/${encodeURIComponent(messageId)}${query}`,
    );
  }

  public recallC2CMessage(userOpenid: string, messageId: string, hidetip = false): Promise<void> {
    const query = hidetip ? '?hidetip=true' : '';
    return this.request<void>(
      'DELETE',
      `/v2/users/${encodeURIComponent(userOpenid)}/messages/${encodeURIComponent(messageId)}${query}`,
    );
  }

  public replyInteraction(interactionId: string, code: number): Promise<void> {
    return this.request<void>('PUT', `/interactions/${encodeURIComponent(interactionId)}`, { code });
  }

  // ── Media & Chunked File Upload ──

  public uploadGroupMedia(groupOpenid: string, payload: UploadMediaRequest): Promise<UploadMediaResponse> {
    const body = { ...payload };
    if (body.filename && !body.file_name) body.file_name = body.filename;
    return this.request<UploadMediaResponse>('POST', `/v2/groups/${encodeURIComponent(groupOpenid)}/files`, body);
  }

  public uploadC2CMedia(userOpenid: string, payload: UploadMediaRequest): Promise<UploadMediaResponse> {
    const body = { ...payload };
    if (body.filename && !body.file_name) body.file_name = body.filename;
    return this.request<UploadMediaResponse>('POST', `/v2/users/${encodeURIComponent(userOpenid)}/files`, body);
  }

  public uploadPrepare(
    scope: ChatScope,
    targetId: string,
    payload: UploadPrepareRequest,
  ): Promise<UploadPrepareResponse> {
    return this.request<UploadPrepareResponse>('POST', `${scopeBasePath(scope, targetId)}/upload_prepare`, payload);
  }

  public uploadPartFinish(
    scope: ChatScope,
    targetId: string,
    payload: UploadPartFinishRequest,
  ): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>(
      'POST',
      `${scopeBasePath(scope, targetId)}/upload_part_finish`,
      payload,
    );
  }

  private async putBinary(url: string, data: Buffer, contentType?: string): Promise<{ etag: string }> {
    const headers: Record<string, string> = {
      'Content-Length': String(data.length),
      'User-Agent': this.userAgent,
    };
    if (contentType) headers['Content-Type'] = contentType;
    const res = await this.fetchImpl(url, {
      method: 'PUT',
      headers,
      body: data,
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Presigned PUT failed: HTTP ${res.status} ${errText.slice(0, 120)}`);
    }
    const rawEtag = res.headers.get('etag') ?? res.headers.get('ETag') ?? '';
    return { etag: rawEtag.replace(/"/g, '') };
  }

  public async uploadChunked(
    scope: ChatScope,
    targetId: string,
    opts: {
      fileType: MediaFileTypeValue;
      source: { kind: 'buffer'; buffer: Buffer; fileName?: string } | { kind: 'localPath'; path: string; fileName?: string };
      fileName?: string;
      onProgress?: (p: UploadProgress) => void;
    },
  ): Promise<UploadMediaResponse> {
    let resolvedSource: { kind: 'buffer'; buffer: Buffer } | { kind: 'localPath'; path: string; size: number };
    let fileName: string;
    if (opts.source.kind === 'buffer') {
      resolvedSource = { kind: 'buffer', buffer: opts.source.buffer };
      fileName = opts.fileName ?? opts.source.fileName ?? 'file';
    } else {
      const stat = await fs.promises.stat(opts.source.path);
      resolvedSource = { kind: 'localPath', path: opts.source.path, size: stat.size };
      fileName = opts.fileName ?? opts.source.fileName ?? (path.basename(opts.source.path) || 'file');
    }

    const hashes = await computeFileHashes(resolvedSource);
    const prepareResp = await this.uploadPrepare(scope, targetId, {
      file_type: opts.fileType,
      file_name: fileName,
      file_size: String(hashes.size),
      md5: hashes.md5,
      sha1: hashes.sha1,
      md5_10m: hashes.md5_10m,
    });

    const { upload_id, parts } = prepareResp;
    const blockSize = Number(prepareResp.block_size);
    const concurrency = Math.max(
      1,
      Math.min(prepareResp.upload_config?.concurrency ?? prepareResp.concurrency ?? 1, MAX_CONCURRENT_PARTS),
    );
    // Official QQBot 2026 spec uses 0-based part indexes (0..N-1). Fall back safely if 1-based.
    const isZeroBased = parts.some((p) => p.index === 0);
    let completedParts = 0;
    let uploadedBytes = 0;

    const uploadOne = async (part: { index: number; presigned_url: string }) => {
      const offset = (isZeroBased ? part.index : part.index - 1) * blockSize;
      const length = Math.min(blockSize, hashes.size - offset);
      const chunk = await readChunk(resolvedSource, offset, length);
      const partMd5 = crypto.createHash('md5').update(chunk).digest('hex');
      await this.putBinary(part.presigned_url, chunk);
      await this.uploadPartFinish(scope, targetId, {
        upload_id,
        part_index: part.index,
        block_size: String(length),
        md5: partMd5,
      });
      completedParts += 1;
      uploadedBytes += length;
      opts.onProgress?.({
        completedParts,
        totalParts: parts.length,
        uploadedBytes,
        totalBytes: hashes.size,
      });
    };

    for (let i = 0; i < parts.length; i += concurrency) {
      const batch = parts.slice(i, i + concurrency);
      await Promise.all(batch.map((p) => uploadOne(p)));
    }

    return this.request<UploadMediaResponse>('POST', `${scopeBasePath(scope, targetId)}/files`, { upload_id });
  }

  public async uploadMediaAuto(
    scope: ChatScope,
    targetId: string,
    opts: {
      fileType: MediaFileTypeValue;
      source: MediaUploadSource;
      srvSendMsg?: boolean;
      forceChunked?: boolean;
      onProgress?: (p: UploadProgress) => void;
    },
  ): Promise<UploadMediaResponse> {
    if (opts.source.kind === 'url') {
      const req: UploadMediaRequest = {
        file_type: opts.fileType,
        url: opts.source.url,
        srv_send_msg: opts.srvSendMsg ?? false,
        ...(opts.source.fileName ? { file_name: opts.source.fileName, filename: opts.source.fileName } : {}),
      };
      return scope === 'c2c' ? this.uploadC2CMedia(targetId, req) : this.uploadGroupMedia(targetId, req);
    }

    const size =
      opts.source.kind === 'buffer' ? opts.source.buffer.length : (await fs.promises.stat(opts.source.path)).size;

    if (opts.forceChunked || size > SMALL_UPLOAD_LIMIT_BYTES) {
      return this.uploadChunked(scope, targetId, {
        fileType: opts.fileType,
        source: opts.source,
        fileName: opts.source.fileName,
        onProgress: opts.onProgress,
      });
    }

    const buf =
      opts.source.kind === 'buffer' ? opts.source.buffer : await fs.promises.readFile(opts.source.path);
    const fileName =
      opts.source.fileName ?? (opts.source.kind === 'localPath' ? path.basename(opts.source.path) : undefined);
    const req: UploadMediaRequest = {
      file_type: opts.fileType,
      file_data: buf.toString('base64'),
      srv_send_msg: opts.srvSendMsg ?? false,
      ...(fileName ? { file_name: fileName, filename: fileName } : {}),
    };
    return scope === 'c2c' ? this.uploadC2CMedia(targetId, req) : this.uploadGroupMedia(targetId, req);
  }

  public async sendMedia(
    scope: ChatScope,
    targetId: string,
    opts: {
      fileType: MediaFileTypeValue;
      source: MediaUploadSource;
      content?: string;
      msg_id?: string;
      event_id?: string;
      msg_seq?: number;
      keyboard?: KeyboardPayload;
      forceChunked?: boolean;
      onProgress?: (p: UploadProgress) => void;
    },
  ): Promise<SendMessageResponse> {
    const uploaded = await this.uploadMediaAuto(scope, targetId, {
      fileType: opts.fileType,
      source: opts.source,
      forceChunked: opts.forceChunked,
      onProgress: opts.onProgress,
    });
    const payload = {
      msg_type: 7 as const,
      media: { file_info: uploaded.file_info },
      ...(opts.content ? { content: opts.content } : {}),
      ...(opts.keyboard ? { keyboard: opts.keyboard } : {}),
      ...(opts.msg_id ? { msg_id: opts.msg_id } : {}),
      ...(opts.event_id ? { event_id: opts.event_id } : {}),
      ...(opts.msg_seq !== undefined ? { msg_seq: opts.msg_seq } : {}),
    };
    return scope === 'c2c' ? this.sendC2CMessage(targetId, payload) : this.sendGroupMessage(targetId, payload);
  }

  public sendFile(
    scope: ChatScope,
    targetId: string,
    source: MediaUploadSource,
    opts?: {
      content?: string;
      msg_id?: string;
      event_id?: string;
      msg_seq?: number;
      keyboard?: KeyboardPayload;
      forceChunked?: boolean;
      onProgress?: (p: UploadProgress) => void;
    },
  ): Promise<SendMessageResponse> {
    return this.sendMedia(scope, targetId, { fileType: MediaFileType.FILE, source, ...opts });
  }

  public sendImage(
    scope: ChatScope,
    targetId: string,
    source: MediaUploadSource,
    opts?: {
      content?: string;
      msg_id?: string;
      event_id?: string;
      msg_seq?: number;
      keyboard?: KeyboardPayload;
      forceChunked?: boolean;
      onProgress?: (p: UploadProgress) => void;
    },
  ): Promise<SendMessageResponse> {
    return this.sendMedia(scope, targetId, { fileType: MediaFileType.IMAGE, source, ...opts });
  }

  public sendVideo(
    scope: ChatScope,
    targetId: string,
    source: MediaUploadSource,
    opts?: {
      content?: string;
      msg_id?: string;
      event_id?: string;
      msg_seq?: number;
      keyboard?: KeyboardPayload;
      forceChunked?: boolean;
      onProgress?: (p: UploadProgress) => void;
    },
  ): Promise<SendMessageResponse> {
    return this.sendMedia(scope, targetId, { fileType: MediaFileType.VIDEO, source, ...opts });
  }

  public sendVoice(
    scope: ChatScope,
    targetId: string,
    source: MediaUploadSource,
    opts?: {
      content?: string;
      msg_id?: string;
      event_id?: string;
      msg_seq?: number;
      keyboard?: KeyboardPayload;
      forceChunked?: boolean;
      onProgress?: (p: UploadProgress) => void;
    },
  ): Promise<SendMessageResponse> {
    return this.sendMedia(scope, targetId, { fileType: MediaFileType.VOICE, source, ...opts });
  }

  // ── Official Markdown Material Management (qqbot-media://) ──

  public prepareMarkdownImage(payload: MarkdownImagePrepareRequest): Promise<MarkdownImagePrepareResponse> {
    return this.request<MarkdownImagePrepareResponse>('POST', '/v2/media-images/prepare', payload);
  }

  public completeMarkdownImage(payload: { upload_id: string; md5: string }): Promise<MarkdownImageCompleteResponse> {
    return this.request<MarkdownImageCompleteResponse>('POST', '/v2/media-images/complete', payload);
  }

  public async uploadMarkdownImage(opts: {
    buffer: Buffer;
    fileName: string;
    contentType: MarkdownImageContentType;
  }): Promise<MarkdownImageCompleteResponse> {
    const md5 = crypto.createHash('md5').update(opts.buffer).digest('hex');
    const sha1 = crypto.createHash('sha1').update(opts.buffer).digest('hex');
    const prepared = await this.prepareMarkdownImage({
      file_name: opts.fileName,
      file_size: opts.buffer.length,
      content_type: opts.contentType,
      md5,
      sha1,
    });
    const { etag } = await this.putBinary(prepared.presigned_url, opts.buffer, opts.contentType);
    return this.completeMarkdownImage({
      upload_id: prepared.upload_id,
      md5: etag || md5,
    });
  }

  public listMarkdownImages(cursor?: string): Promise<MarkdownImageListResponse> {
    const qs = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
    return this.request<MarkdownImageListResponse>('GET', `/v2/media-images${qs}`);
  }

  public deleteMarkdownImage(imageId: string): Promise<void> {
    return this.request<void>('DELETE', `/v2/media-images/${encodeURIComponent(imageId)}/delete`);
  }

  /** @deprecated Prefer `uploadMarkdownImage` (official 3-step prepare -> PUT -> complete). */
  public prepareMarkdownMedia(payload: { file_data?: string; url?: string; filename?: string }): Promise<{ media_uri: string }> {
    return this.request<{ media_uri: string }>('POST', '/v2/media-images/prepare', payload);
  }

  // ── User & Group Management ──

  public getUserInfo(userOpenid: string): Promise<UserInfo> {
    return this.request<UserInfo>('GET', `/v2/users/${encodeURIComponent(userOpenid)}/info`);
  }

  public getGroupInfo(groupOpenid: string): Promise<GroupInfo> {
    return this.request<GroupInfo>('GET', `/v2/groups/${encodeURIComponent(groupOpenid)}/info`);
  }

  public getGroupBotState(groupOpenid: string): Promise<GroupBotState> {
    return this.request<GroupBotState>('GET', `/v2/groups/${encodeURIComponent(groupOpenid)}/bot_state`);
  }

  public getGroupAnnounces(
    groupOpenid: string,
    opts?: { cursor?: string; limit?: number },
  ): Promise<{ announces: GroupAnnounceItem[]; next_cursor?: string }> {
    const qs = new URLSearchParams();
    if (opts?.cursor) qs.set('cursor', opts.cursor);
    if (opts?.limit) qs.set('limit', String(opts.limit));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return this.request<{ announces: GroupAnnounceItem[]; next_cursor?: string }>(
      'GET',
      `/v2/groups/${encodeURIComponent(groupOpenid)}/announces${suffix}`,
    );
  }

  public getGroupMembers(
    groupOpenid: string,
    cursorOrLimit?: string | number,
    legacyCursor?: string,
  ): Promise<{ members: GroupMemberItem[]; next_cursor?: string }> {
    const cursor = typeof cursorOrLimit === 'string' ? cursorOrLimit : legacyCursor;
    const qs = new URLSearchParams();
    if (cursor) qs.set('cursor', cursor);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return this.request<{ members: GroupMemberItem[]; next_cursor?: string }>(
      'GET',
      `/v2/groups/${encodeURIComponent(groupOpenid)}/members${suffix}`,
    );
  }

  public getGroupMember(groupOpenid: string, memberOpenid: string): Promise<GroupMemberItem> {
    return this.request<GroupMemberItem>(
      'GET',
      `/v2/groups/${encodeURIComponent(groupOpenid)}/members/${encodeURIComponent(memberOpenid)}`,
    );
  }

  public batchRemoveGroupMembers(
    groupOpenid: string,
    memberOpenids: string[],
  ): Promise<{ remove_members_result?: string }> {
    return this.request<{ remove_members_result?: string }>(
      'POST',
      `/v2/groups/${encodeURIComponent(groupOpenid)}/batch_remove_members`,
      { member_openids: memberOpenids },
    );
  }

  public getGroupBlacklist(
    groupOpenid: string,
  ): Promise<{ members?: GroupBlacklistItem[]; next_cursor?: string }> {
    return this.request<{ members?: GroupBlacklistItem[]; next_cursor?: string }>(
      'GET',
      `/v2/groups/${encodeURIComponent(groupOpenid)}/member_blacklist`,
    );
  }

  public updateGroupBlacklist(
    groupOpenid: string,
    body: GroupBlacklistUpdateRequest,
  ): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>(
      'POST',
      `/v2/groups/${encodeURIComponent(groupOpenid)}/member_blacklist`,
      body,
    );
  }

  public getGroupMuteSetting(groupOpenid: string): Promise<GroupMuteSetting> {
    return this.request<GroupMuteSetting>(
      'GET',
      `/v2/groups/${encodeURIComponent(groupOpenid)}/restrict_chat_setting`,
    );
  }

  public updateGroupMuteSetting(
    groupOpenid: string,
    body: GroupMuteUpdateRequest,
  ): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>(
      'POST',
      `/v2/groups/${encodeURIComponent(groupOpenid)}/restrict_chat_setting`,
      body,
    );
  }

  public listGroupJoinRequests(
    groupOpenid: string,
    opts?: { cursor?: string; limit?: number },
  ): Promise<{ list?: GroupJoinRequestItem[]; join_requests?: GroupJoinRequestItem[]; next_cursor?: string }> {
    const qs = new URLSearchParams();
    if (opts?.cursor) qs.set('cursor', opts.cursor);
    if (opts?.limit) qs.set('limit', String(opts.limit));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return this.request<{ list?: GroupJoinRequestItem[]; join_requests?: GroupJoinRequestItem[]; next_cursor?: string }>(
      'GET',
      `/v2/groups/${encodeURIComponent(groupOpenid)}/join_request_list${suffix}`,
    );
  }

  public approveGroupJoinRequest(
    groupOpenid: string,
    memberOpenid: string,
    body: ApproveJoinRequestBody,
  ): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>(
      'POST',
      `/v2/groups/${encodeURIComponent(groupOpenid)}/approval_join_request/${encodeURIComponent(memberOpenid)}`,
      body,
    );
  }

  public listJoinApprovalStrategies(): Promise<{ strategies?: JoinApprovalStrategy[] }> {
    return this.request<{ strategies?: JoinApprovalStrategy[] }>('GET', '/v2/groups/join_approval_strategy');
  }

  public createJoinApprovalStrategy(body: JoinApprovalStrategy): Promise<JoinApprovalStrategy> {
    return this.request<JoinApprovalStrategy>('POST', '/v2/groups/join_approval_strategy', body);
  }

  public updateJoinApprovalStrategy(
    strategyId: string,
    body: Partial<JoinApprovalStrategy>,
  ): Promise<JoinApprovalStrategy> {
    return this.request<JoinApprovalStrategy>(
      'PATCH',
      `/v2/groups/join_approval_strategy/${encodeURIComponent(strategyId)}`,
      body,
    );
  }

  public deleteJoinApprovalStrategy(strategyId: string): Promise<void> {
    return this.request<void>('DELETE', `/v2/groups/join_approval_strategy/${encodeURIComponent(strategyId)}`);
  }

  // ── Menu & Panels ──

  public getMenu(): Promise<MenuConfig> {
    return this.request<MenuConfig>('GET', '/v2/menu');
  }

  public putMenu(menu: MenuConfig): Promise<{ version?: number }> {
    const payload = menu.menu ? { menu: menu.menu } : { menu: { items: menu.items ?? [] } };
    return this.request<{ version?: number }>('PUT', '/v2/menu', payload);
  }

  public listPanels(
    scope: PanelScope,
    opts?: { cursor?: string; limit?: number },
  ): Promise<ListPanelsResponse> {
    const qs = new URLSearchParams({ scope });
    if (opts?.cursor) qs.set('cursor', opts.cursor);
    if (opts?.limit) qs.set('limit', String(opts.limit));
    return this.request<ListPanelsResponse>('GET', `/v2/panels?${qs.toString()}`);
  }

  public getPanel(panelId: string): Promise<PanelRecord> {
    return this.request<PanelRecord>('GET', `/v2/panels/${encodeURIComponent(panelId)}`);
  }

  public createPanel(panel: CreatePanelRequest | PanelItem): Promise<PanelRecord> {
    return this.request<PanelRecord>('POST', '/v2/panels', panel);
  }

  public updatePanel(panelId: string, panel: { panel: PanelContent } | Partial<PanelItem>): Promise<PanelRecord> {
    return this.request<PanelRecord>('PUT', `/v2/panels/${encodeURIComponent(panelId)}`, panel);
  }

  public deletePanel(panelId: string): Promise<void> {
    return this.request<void>('DELETE', `/v2/panels/${encodeURIComponent(panelId)}`);
  }

  public updatePanelTarget(panelId: string, body: PanelTargetUpdateRequest): Promise<void> {
    return this.request<void>('PUT', `/v2/panels/${encodeURIComponent(panelId)}/target`, body);
  }
}
