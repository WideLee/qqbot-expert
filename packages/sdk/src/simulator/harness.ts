import crypto, { randomUUID } from 'node:crypto';
import { MockTransport } from '../transports/mock.js';
import {
  GatewayOpCode,
  InboundMessageType,
  type C2CMessageEventData,
  type C2CNudgeInfo,
  type FetchLike,
  type FetchLikeResponse,
  type GatewayPayload,
  type GroupLifecycleEventData,
  type GroupMemberItem,
  type GroupMessageEventData,
  type GroupNudgeInfo,
  type InteractionEventData,
  type JoinApprovalStrategy,
  type MarkdownImageItem,
  type MenuConfig,
  type MessageScene,
  type PanelContent,
  type PanelRecord,
  type PanelScope,
  type SendC2CMessageRequest,
  type SendGroupMessageRequest,
  type SendStreamMessageRequest,
  type UploadMediaRequest,
  type UploadPartFinishRequest,
  type UploadPrepareRequest,
  type UserInfo,
} from '../types.js';
import { ContractValidator, createVirtualClock, type VirtualClock } from './contract-validator.js';

export interface OutboundCallRecord {
  method: string;
  path: string;
  body: unknown;
  status: number;
  response: unknown;
  traceId: string;
  timestampMs: number;
}

export interface UploadedMediaRecord {
  fileInfo: string;
  fileUuid: string;
  targetType: 'group' | 'c2c';
  targetId: string;
  fileType: number;
  bytes?: Buffer;
  url?: string;
  filename?: string;
}

export interface FaultRule {
  matcher: (method: string, path: string, body: unknown) => boolean;
  errCode: number;
  message: string;
  httpStatus?: number;
  remaining?: number;
}

interface PendingChunkedUpload {
  uploadId: string;
  targetType: 'group' | 'c2c';
  targetId: string;
  fileType: number;
  fileName: string;
  fileSize: number;
  blockSize: number;
  totalParts: number;
  parts: Map<number, { data: Buffer; md5: string; finished: boolean }>;
}

interface PendingMarkdownImage {
  uploadId: string;
  fileName: string;
  contentType: string;
  expectedMd5: string;
  data?: Buffer;
  actualEtag?: string;
}

export class HeadlessSimulator {
  public readonly clock: VirtualClock;
  public readonly validator: ContractValidator;
  public readonly transport: MockTransport;

  private seq = 1;
  private outboundCalls: OutboundCallRecord[] = [];
  private uploadedMedia: UploadedMediaRecord[] = [];
  private faults: FaultRule[] = [];
  private groupNames = new Map<string, string>();
  private groupProactive = new Map<string, boolean>();
  private groupRecvScope = new Map<string, 'all' | 'at_only'>();
  private userProfiles = new Map<string, UserInfo>();
  private groupMembers = new Map<string, GroupMemberItem[]>();
  private pendingChunkedUploads = new Map<string, PendingChunkedUpload>();
  private pendingMarkdownImages = new Map<string, PendingMarkdownImage>();
  private markdownImages = new Map<string, MarkdownImageItem>();
  private menuConfig: { version: number; menu: { items: unknown[] } } = { version: 0, menu: { items: [] } };
  private panels = new Map<string, PanelRecord>();
  private panelTargets = new Map<string, { users: Set<string>; groups: Set<string> }>();
  private joinStrategies = new Map<string, JoinApprovalStrategy>();

  constructor(initialClockMs?: number) {
    this.clock = createVirtualClock(initialClockMs);
    this.validator = new ContractValidator(this.clock);
    this.transport = new MockTransport();
  }

  public reset(): void {
    this.seq = 1;
    this.outboundCalls = [];
    this.uploadedMedia = [];
    this.faults = [];
    this.groupNames.clear();
    this.groupProactive.clear();
    this.groupRecvScope.clear();
    this.userProfiles.clear();
    this.groupMembers.clear();
    this.pendingChunkedUploads.clear();
    this.pendingMarkdownImages.clear();
    this.markdownImages.clear();
    this.menuConfig = { version: 0, menu: { items: [] } };
    this.panels.clear();
    this.panelTargets.clear();
    this.joinStrategies.clear();
    this.validator.reset();
  }

  public setUserProfile(profile: UserInfo): void {
    if (!profile.user_openid) return;
    this.userProfiles.set(profile.user_openid, profile);
  }

  public setGroupMembers(groupOpenid: string, members: GroupMemberItem[]): void {
    this.groupMembers.set(groupOpenid, members);
  }

  public getOutboundCalls(): OutboundCallRecord[] {
    return [...this.outboundCalls];
  }

  public getUploadedMedia(): UploadedMediaRecord[] {
    return [...this.uploadedMedia];
  }

  public injectFault(rule: FaultRule): void {
    this.faults.push(rule);
  }

  public clearFaults(): void {
    this.faults = [];
  }

  public setGroupState(groupOpenid: string, state: { name?: string; proactiveEnabled?: boolean; recvScope?: 'all' | 'at_only' }): void {
    if (state.name !== undefined) this.groupNames.set(groupOpenid, state.name);
    if (state.proactiveEnabled !== undefined) this.groupProactive.set(groupOpenid, state.proactiveEnabled);
    if (state.recvScope !== undefined) this.groupRecvScope.set(groupOpenid, state.recvScope);
  }

  private makeResponse(
    status: number,
    body: unknown,
    traceId: string,
    extraHeaders?: Record<string, string>,
  ): FetchLikeResponse {
    const text = typeof body === 'string' ? body : JSON.stringify(body);
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: {
        get: (name: string) => {
          const lower = name.toLowerCase();
          if (lower === 'x-tps-trace-id') return traceId;
          if (extraHeaders) {
            for (const [k, v] of Object.entries(extraHeaders)) {
              if (k.toLowerCase() === lower) return v;
            }
          }
          return null;
        },
      },
      text: async () => text,
    };
  }

  public createFetchImpl(): FetchLike {
    return async (urlStr, init) => {
      const url = new URL(urlStr);
      const path = url.pathname;
      const method = init.method.toUpperCase();
      const isBinary = Buffer.isBuffer(init.body) || init.body instanceof Uint8Array;
      const body = !isBinary && typeof init.body === 'string' && init.body ? JSON.parse(init.body) : undefined;
      const traceId = `sim_${randomUUID().replace(/-/g, '').slice(0, 24)}`;

      // Simulated COS presigned PUT endpoints
      if (url.hostname === 'sim-cos.local' && method === 'PUT') {
        const rawBuf = Buffer.isBuffer(init.body)
          ? init.body
          : init.body instanceof Uint8Array
            ? Buffer.from(init.body)
            : Buffer.from(String(init.body ?? ''), 'utf8');
        const etag = crypto.createHash('md5').update(rawBuf).digest('hex');

        const partMatch = path.match(/^\/part\/([^/]+)\/(\d+)$/);
        if (partMatch) {
          const pending = this.pendingChunkedUploads.get(partMatch[1]);
          if (!pending) return this.makeResponse(404, { message: 'upload_id not found' }, traceId);
          pending.parts.set(Number(partMatch[2]), { data: rawBuf, md5: etag, finished: false });
          return this.makeResponse(200, '', traceId, { ETag: `"${etag}"` });
        }

        const imgMatch = path.match(/^\/media-image\/([^/]+)$/);
        if (imgMatch) {
          const pending = this.pendingMarkdownImages.get(imgMatch[1]);
          if (!pending) return this.makeResponse(404, { message: 'upload_id not found' }, traceId);
          const sentCt = init.headers['Content-Type'] ?? init.headers['content-type'];
          if (sentCt && sentCt !== pending.contentType) {
            return this.makeResponse(403, 'Content-Type mismatch', traceId);
          }
          pending.data = rawBuf;
          pending.actualEtag = etag;
          return this.makeResponse(200, '', traceId, { ETag: `"${etag}"` });
        }

        return this.makeResponse(404, { message: 'unknown cos path' }, traceId);
      }

      // Token endpoint
      if (path.endsWith('/app/getAppAccessToken')) {
        const resBody = { access_token: `sim_tok_${this.clock.now()}`, expires_in: 7200 };
        this.outboundCalls.push({ method, path, body, status: 200, response: resBody, traceId, timestampMs: this.clock.now() });
        return this.makeResponse(200, resBody, traceId);
      }

      // Check injected faults first
      for (let i = 0; i < this.faults.length; i += 1) {
        const fault = this.faults[i];
        if (fault.matcher(method, path, body)) {
          if (fault.remaining !== undefined) {
            fault.remaining -= 1;
            if (fault.remaining <= 0) {
              this.faults.splice(i, 1);
            }
          }
          const httpStatus = fault.httpStatus ?? (fault.errCode >= 50000000 ? 500 : 400);
          const errBody = { err_code: fault.errCode, message: fault.message, trace_id: traceId };
          this.outboundCalls.push({ method, path, body, status: httpStatus, response: errBody, traceId, timestampMs: this.clock.now() });
          return this.makeResponse(httpStatus, errBody, traceId);
        }
      }

      // Auth header validation
      if (!init.headers.Authorization?.startsWith('QQBot ')) {
        const errBody = { err_code: 40011027, message: 'Authorization header must use QQBot <token>', trace_id: traceId };
        return this.makeResponse(401, errBody, traceId);
      }

      // Bot profile & URL link
      if (method === 'GET' && path === '/users/@me') {
        const resBody = {
          id: 'SIM_BOT_102083127',
          username: 'QQBot 演练助手',
          avatar: 'https://thirdqq.qlogo.cn/g?b=oidb&k=sim',
          bot: true,
          share_url: 'https://qun.qq.com/qunpro/robot/qunshare?robot_appid=102083127',
        };
        this.outboundCalls.push({ method, path, body, status: 200, response: resBody, traceId, timestampMs: this.clock.now() });
        return this.makeResponse(200, resBody, traceId);
      }

      if (method === 'POST' && path === '/v2/generate_url_link') {
        const cb = (body as { callback_data?: string } | undefined)?.callback_data ?? '';
        const resBody = {
          data: {
            url: `https://qun.qq.com/qunpro/robot/qunshare?robot_appid=102083127&data=${encodeURIComponent(cb)}`,
          },
        };
        this.outboundCalls.push({ method, path, body, status: 200, response: resBody, traceId, timestampMs: this.clock.now() });
        return this.makeResponse(200, resBody, traceId);
      }

      // Markdown material management (qqbot-media://)
      if (method === 'POST' && path === '/v2/media-images/prepare') {
        const req = (body ?? {}) as { file_name?: string; content_type?: string; md5?: string };
        const uploadId = `img_up_${randomUUID().slice(0, 12)}`;
        this.pendingMarkdownImages.set(uploadId, {
          uploadId,
          fileName: req.file_name ?? 'image.png',
          contentType: req.content_type ?? 'image/png',
          expectedMd5: req.md5 ?? '',
        });
        const resBody = {
          upload_id: uploadId,
          presigned_url: `https://sim-cos.local/media-image/${uploadId}`,
          expires_in: 3600,
        };
        this.outboundCalls.push({ method, path, body, status: 200, response: resBody, traceId, timestampMs: this.clock.now() });
        return this.makeResponse(200, resBody, traceId);
      }

      if (method === 'POST' && path === '/v2/media-images/complete') {
        const req = (body ?? {}) as { upload_id: string; md5: string };
        const pending = this.pendingMarkdownImages.get(req.upload_id);
        if (!pending || !pending.data) {
          const errBody = { err_code: 40035001, message: 'upload_id not found or data not uploaded', trace_id: traceId };
          return this.makeResponse(400, errBody, traceId);
        }
        if (pending.actualEtag && pending.actualEtag !== req.md5) {
          const errBody = { err_code: 40035003, message: 'ETag/MD5 mismatch', trace_id: traceId };
          return this.makeResponse(400, errBody, traceId);
        }
        const imageId = `sim_img_${randomUUID().slice(0, 12)}`;
        const mediaUrl = `qqbot-media://image/v1/${randomUUID().replace(/-/g, '')}`;
        const nowSec = Math.floor(this.clock.now() / 1000);
        this.markdownImages.set(imageId, {
          image_id: imageId,
          url: mediaUrl,
          file_name: pending.fileName,
          preview_url: `https://sim-cos.local/preview/${imageId}`,
          created_at: nowSec,
          expires_at: nowSec + 7_776_000,
        });
        this.pendingMarkdownImages.delete(req.upload_id);
        const resBody = {
          image_id: imageId,
          url: mediaUrl,
          ttl: 7_776_000,
          preview_url: `https://sim-cos.local/preview/${imageId}`,
        };
        this.outboundCalls.push({ method, path, body, status: 200, response: resBody, traceId, timestampMs: this.clock.now() });
        return this.makeResponse(200, resBody, traceId);
      }

      if (method === 'GET' && path === '/v2/media-images') {
        const images = Array.from(this.markdownImages.values());
        const resBody = { images, next_cursor: '', total: images.length };
        this.outboundCalls.push({ method, path, body, status: 200, response: resBody, traceId, timestampMs: this.clock.now() });
        return this.makeResponse(200, resBody, traceId);
      }

      const delImgMatch = path.match(/^\/v2\/media-images\/([^/]+)\/delete$/);
      if (method === 'DELETE' && delImgMatch) {
        this.markdownImages.delete(decodeURIComponent(delImgMatch[1]));
        const resBody = {};
        this.outboundCalls.push({ method, path, body, status: 200, response: resBody, traceId, timestampMs: this.clock.now() });
        return this.makeResponse(200, resBody, traceId);
      }

      // Chunked rich-media upload (strictly mirrors official 2026 0-based + string contract)
      const grpPrepMatch = path.match(/^\/v2\/groups\/([^/]+)\/upload_prepare$/);
      const c2cPrepMatch = path.match(/^\/v2\/users\/([^/]+)\/upload_prepare$/);
      if (method === 'POST' && (grpPrepMatch || c2cPrepMatch)) {
        const req = body as UploadPrepareRequest;
        if (typeof req.file_size !== 'string') {
          return this.makeResponse(400, { err_code: 40034039, message: 'upload_prepare.file_size must be string', trace_id: traceId }, traceId);
        }
        const fileSizeNum = Number(req.file_size);
        const blockSize = 4096;
        const totalParts = Math.max(1, Math.ceil(fileSizeNum / blockSize));
        const uploadId = `chk_${randomUUID().slice(0, 12)}`;
        const targetId = decodeURIComponent((grpPrepMatch ?? c2cPrepMatch)![1]);
        this.pendingChunkedUploads.set(uploadId, {
          uploadId,
          targetType: grpPrepMatch ? 'group' : 'c2c',
          targetId,
          fileType: req.file_type,
          fileName: req.file_name,
          fileSize: fileSizeNum,
          blockSize,
          totalParts,
          parts: new Map(),
        });
        const parts = Array.from({ length: totalParts }, (_, i) => ({
          index: i, // 0-based per official spec
          presigned_url: `https://sim-cos.local/part/${uploadId}/${i}`,
        }));
        const resBody = {
          upload_id: uploadId,
          block_size: String(blockSize),
          parts,
          upload_config: { concurrency: 2 },
        };
        this.outboundCalls.push({ method, path, body, status: 200, response: resBody, traceId, timestampMs: this.clock.now() });
        return this.makeResponse(200, resBody, traceId);
      }

      const grpFinMatch = path.match(/^\/v2\/groups\/([^/]+)\/upload_part_finish$/);
      const c2cFinMatch = path.match(/^\/v2\/users\/([^/]+)\/upload_part_finish$/);
      if (method === 'POST' && (grpFinMatch || c2cFinMatch)) {
        const req = body as UploadPartFinishRequest;
        if (typeof req.block_size !== 'string') {
          return this.makeResponse(400, { err_code: 40034039, message: 'upload_part_finish.block_size must be string', trace_id: traceId }, traceId);
        }
        const pending = this.pendingChunkedUploads.get(req.upload_id);
        const part = pending?.parts.get(req.part_index);
        if (!pending || !part) {
          return this.makeResponse(400, { err_code: 40034040, message: 'part not found', trace_id: traceId }, traceId);
        }
        if (part.md5 !== req.md5) {
          return this.makeResponse(400, { err_code: 40035003, message: 'part md5 mismatch', trace_id: traceId }, traceId);
        }
        part.finished = true;
        const resBody = { ok: true };
        this.outboundCalls.push({ method, path, body, status: 200, response: resBody, traceId, timestampMs: this.clock.now() });
        return this.makeResponse(200, resBody, traceId);
      }

      // Messaging simulation
      const groupMsgMatch = path.match(/^\/v2\/groups\/([^/]+)\/messages$/);
      if (method === 'POST' && groupMsgMatch) {
        const payload = body as SendGroupMessageRequest;
        const failure = this.validator.validateGroupMessage(payload);
        if (failure) {
          const errBody = { err_code: failure.errCode, message: failure.message, trace_id: traceId };
          this.outboundCalls.push({ method, path, body, status: 400, response: errBody, traceId, timestampMs: this.clock.now() });
          return this.makeResponse(400, errBody, traceId);
        }
        const resBody = {
          id: `ROBOT1.0_GRP_${randomUUID().slice(0, 16)}`,
          timestamp: new Date(this.clock.now()).toISOString(),
        };
        this.outboundCalls.push({ method, path, body, status: 200, response: resBody, traceId, timestampMs: this.clock.now() });
        return this.makeResponse(200, resBody, traceId);
      }

      const c2cMsgMatch = path.match(/^\/v2\/users\/([^/]+)\/messages$/);
      if (method === 'POST' && c2cMsgMatch) {
        const payload = body as SendC2CMessageRequest;
        const failure = this.validator.validateC2CMessage(payload);
        if (failure) {
          const errBody = { err_code: failure.errCode, message: failure.message, trace_id: traceId };
          this.outboundCalls.push({ method, path, body, status: 400, response: errBody, traceId, timestampMs: this.clock.now() });
          return this.makeResponse(400, errBody, traceId);
        }
        const resBody = {
          id: `ROBOT1.0_C2C_${randomUUID().slice(0, 16)}`,
          timestamp: new Date(this.clock.now()).toISOString(),
        };
        this.outboundCalls.push({ method, path, body, status: 200, response: resBody, traceId, timestampMs: this.clock.now() });
        return this.makeResponse(200, resBody, traceId);
      }

      const streamMatch = path.match(/^\/v2\/users\/([^/]+)\/stream_messages$/);
      if (method === 'POST' && streamMatch) {
        const payload = body as SendStreamMessageRequest;
        const failure = this.validator.validateStreamMessage(payload);
        if (failure) {
          const errBody = { err_code: failure.errCode, message: failure.message, trace_id: traceId };
          this.outboundCalls.push({ method, path, body, status: 400, response: errBody, traceId, timestampMs: this.clock.now() });
          return this.makeResponse(400, errBody, traceId);
        }
        const resBody = {
          id: `ROBOT1.0_STR_${randomUUID().slice(0, 16)}`,
          stream_msg_id: payload.stream_msg_id ?? `stream_${randomUUID().slice(0, 12)}`,
          timestamp: new Date(this.clock.now()).toISOString(),
        };
        this.outboundCalls.push({ method, path, body, status: 200, response: resBody, traceId, timestampMs: this.clock.now() });
        return this.makeResponse(200, resBody, traceId);
      }

      // Small-file upload OR finalize chunked upload
      const groupFileMatch = path.match(/^\/v2\/groups\/([^/]+)\/files$/);
      const c2cFileMatch = path.match(/^\/v2\/users\/([^/]+)\/files$/);
      if (method === 'POST' && (groupFileMatch || c2cFileMatch)) {
        const payload = body as UploadMediaRequest;
        if (payload.upload_id) {
          const pending = this.pendingChunkedUploads.get(payload.upload_id);
          if (!pending) {
            return this.makeResponse(400, { err_code: 40034041, message: 'upload_id not found', trace_id: traceId }, traceId);
          }
          const ordered: Buffer[] = [];
          for (let idx = 0; idx < pending.totalParts; idx += 1) {
            const part = pending.parts.get(idx);
            if (!part || !part.finished) {
              return this.makeResponse(400, { err_code: 40034042, message: `part ${idx} not finished`, trace_id: traceId }, traceId);
            }
            ordered.push(part.data);
          }
          const fileUuid = `uuid_${randomUUID().slice(0, 12)}`;
          const fileInfo = `file_info_${randomUUID().slice(0, 16)}`;
          this.uploadedMedia.push({
            fileInfo,
            fileUuid,
            targetType: pending.targetType,
            targetId: pending.targetId,
            fileType: pending.fileType,
            bytes: Buffer.concat(ordered),
            filename: pending.fileName,
          });
          this.pendingChunkedUploads.delete(payload.upload_id);
          const resBody = { file_uuid: fileUuid, file_info: fileInfo, ttl: 86400 };
          this.outboundCalls.push({ method, path, body, status: 200, response: resBody, traceId, timestampMs: this.clock.now() });
          return this.makeResponse(200, resBody, traceId);
        }

        const failure = this.validator.validateUploadMedia(payload);
        if (failure) {
          const errBody = { err_code: failure.errCode, message: failure.message, trace_id: traceId };
          this.outboundCalls.push({ method, path, body, status: 400, response: errBody, traceId, timestampMs: this.clock.now() });
          return this.makeResponse(400, errBody, traceId);
        }
        const fileUuid = `uuid_${randomUUID().slice(0, 12)}`;
        const fileInfo = `file_info_${randomUUID().slice(0, 16)}`;
        const targetId = decodeURIComponent((groupFileMatch ?? c2cFileMatch)![1]);
        this.uploadedMedia.push({
          fileInfo,
          fileUuid,
          targetType: groupFileMatch ? 'group' : 'c2c',
          targetId,
          fileType: payload.file_type!,
          bytes: payload.file_data ? Buffer.from(payload.file_data, 'base64') : undefined,
          url: payload.url,
          filename: payload.file_name ?? payload.filename,
        });
        const resBody = { file_uuid: fileUuid, file_info: fileInfo, ttl: 86400 };
        this.outboundCalls.push({ method, path, body, status: 200, response: resBody, traceId, timestampMs: this.clock.now() });
        return this.makeResponse(200, resBody, traceId);
      }

      const userInfoMatch = path.match(/^\/v2\/users\/([^/]+)\/info$/);
      if (method === 'GET' && userInfoMatch) {
        const uid = decodeURIComponent(userInfoMatch[1]);
        const stored = this.userProfiles.get(uid);
        const resBody = stored
          ? {
              username: stored.username ?? stored.nickname ?? `QQ用户 ${uid.slice(-4)}`,
              avatar: stored.avatar,
              allow_proactive_msg: stored.allow_proactive_msg ?? true,
              union_openid: stored.union_openid,
            }
          : {
              username: `QQ用户 ${uid.slice(-4)}`,
              allow_proactive_msg: true,
            };
        this.outboundCalls.push({ method, path, body, status: 200, response: resBody, traceId, timestampMs: this.clock.now() });
        return this.makeResponse(200, resBody, traceId);
      }

      const groupMemberMatch = path.match(/^\/v2\/groups\/([^/]+)\/members\/([^/]+)$/);
      if (method === 'GET' && groupMemberMatch) {
        const gid = decodeURIComponent(groupMemberMatch[1]);
        const mid = decodeURIComponent(groupMemberMatch[2]);
        const found = (this.groupMembers.get(gid) ?? []).find((m) => m.member_openid === mid) ?? {
          member_openid: mid,
          username: `成员 ${mid.slice(-4)}`,
          member_role: 'member',
          bot: false,
        };
        this.outboundCalls.push({ method, path, body, status: 200, response: found, traceId, timestampMs: this.clock.now() });
        return this.makeResponse(200, found, traceId);
      }

      const groupMembersMatch = path.match(/^\/v2\/groups\/([^/]+)\/members$/);
      if (method === 'GET' && groupMembersMatch) {
        const gid = decodeURIComponent(groupMembersMatch[1]);
        const resBody = { members: this.groupMembers.get(gid) ?? [], next_cursor: '' };
        this.outboundCalls.push({ method, path, body, status: 200, response: resBody, traceId, timestampMs: this.clock.now() });
        return this.makeResponse(200, resBody, traceId);
      }

      if (method === 'POST' && /^\/v2\/groups\/[^/]+\/batch_remove_members$/.test(path)) {
        const resBody = { remove_members_result: 'success' };
        this.outboundCalls.push({ method, path, body, status: 200, response: resBody, traceId, timestampMs: this.clock.now() });
        return this.makeResponse(200, resBody, traceId);
      }

      if (/^\/v2\/groups\/[^/]+\/(member_blacklist|restrict_chat_setting|join_request_list|approval_join_request\/[^/]+)$/.test(path)) {
        const resBody = path.endsWith('/join_request_list')
          ? { list: [], next_cursor: '' }
          : path.endsWith('/restrict_chat_setting') && method === 'GET'
            ? { global_rule: { mode: 'none', schedule_rules: [], recurring_rules: [] }, members: [] }
            : path.endsWith('/member_blacklist') && method === 'GET'
              ? { members: [] }
              : {};
        this.outboundCalls.push({ method, path, body, status: 200, response: resBody, traceId, timestampMs: this.clock.now() });
        return this.makeResponse(200, resBody, traceId);
      }

      if (method === 'GET' && path === '/users/@me/guilds') {
        const resBody = [{ id: 'guild_sim_1', name: '测试频道', owner: true, member_count: 12 }];
        this.outboundCalls.push({ method, path, body, status: 200, response: resBody, traceId, timestampMs: this.clock.now() });
        return this.makeResponse(200, resBody, traceId);
      }

      if (method === 'POST' && (/^\/channels\/[^/]+\/messages$/.test(path) || /^\/dms\/[^/]+\/messages$/.test(path))) {
        const resBody = { id: `ch_msg_${randomUUID().slice(0, 8)}`, timestamp: new Date(this.clock.now()).toISOString() };
        this.outboundCalls.push({ method, path, body, status: 200, response: resBody, traceId, timestampMs: this.clock.now() });
        return this.makeResponse(200, resBody, traceId);
      }

      if (method === 'DELETE' && /^\/v2\/(groups|users)\/[^/]+\/messages\/[^/]+$/.test(path)) {
        this.outboundCalls.push({ method, path, body, status: 200, response: {}, traceId, timestampMs: this.clock.now() });
        return this.makeResponse(200, {}, traceId);
      }

      if (method === 'GET' && /^\/v2\/groups\/[^/]+\/announces$/.test(path)) {
        const resBody = { announces: [], next_cursor: '' };
        this.outboundCalls.push({ method, path, body, status: 200, response: resBody, traceId, timestampMs: this.clock.now() });
        return this.makeResponse(200, resBody, traceId);
      }

      if (path === '/v2/groups/join_approval_strategy') {
        if (method === 'GET') {
          const resBody = { strategies: Array.from(this.joinStrategies.values()) };
          this.outboundCalls.push({ method, path, body, status: 200, response: resBody, traceId, timestampMs: this.clock.now() });
          return this.makeResponse(200, resBody, traceId);
        }
        if (method === 'POST') {
          const payload = (body as JoinApprovalStrategy) ?? {};
          const strategyId = payload.strategy_id ?? `strat_${randomUUID().slice(0, 8)}`;
          const record: JoinApprovalStrategy = { ...payload, strategy_id: strategyId };
          this.joinStrategies.set(strategyId, record);
          this.outboundCalls.push({ method, path, body, status: 200, response: record, traceId, timestampMs: this.clock.now() });
          return this.makeResponse(200, record, traceId);
        }
      }

      const joinStratMatch = path.match(/^\/v2\/groups\/join_approval_strategy\/([^/]+)$/);
      if (joinStratMatch) {
        const strategyId = decodeURIComponent(joinStratMatch[1]);
        if (method === 'PATCH') {
          const existing = this.joinStrategies.get(strategyId);
          if (!existing) {
            return this.makeResponse(404, { err_code: 40030044, message: 'strategy not found', trace_id: traceId }, traceId);
          }
          const updated: JoinApprovalStrategy = { ...existing, ...(body as Record<string, unknown>), strategy_id: strategyId };
          this.joinStrategies.set(strategyId, updated);
          this.outboundCalls.push({ method, path, body, status: 200, response: updated, traceId, timestampMs: this.clock.now() });
          return this.makeResponse(200, updated, traceId);
        }
        if (method === 'DELETE') {
          this.joinStrategies.delete(strategyId);
          this.outboundCalls.push({ method, path, body, status: 200, response: {}, traceId, timestampMs: this.clock.now() });
          return this.makeResponse(200, {}, traceId);
        }
      }

      if (method === 'GET' && path === '/v2/panels') {
        const scope = url.searchParams.get('scope');
        if (!scope || !['c2c', 'group', 'channel', 'dm'].includes(scope)) {
          return this.makeResponse(400, { err_code: 40030001, message: 'scope is required (c2c|group|channel|dm)', trace_id: traceId }, traceId);
        }
        const records = Array.from(this.panels.values()).filter((p) => p.scope === scope);
        const resBody = { records, next_cursor: '', is_end: true };
        this.outboundCalls.push({ method, path, body, status: 200, response: resBody, traceId, timestampMs: this.clock.now() });
        return this.makeResponse(200, resBody, traceId);
      }

      if (method === 'POST' && path === '/v2/panels') {
        const payload = (body ?? {}) as {
          scope?: PanelScope;
          target_type?: 'all' | 'specific';
          user_openids?: string[];
          group_openids?: string[];
          panel?: PanelContent;
        };
        if (!payload.scope || !['c2c', 'group', 'channel', 'dm'].includes(payload.scope)) {
          return this.makeResponse(400, { err_code: 40030001, message: 'scope is required', trace_id: traceId }, traceId);
        }
        const items = payload.panel?.items ?? [];
        if (items.length > 20) {
          return this.makeResponse(400, { err_code: 40030017, message: 'panel.items max 20', trace_id: traceId }, traceId);
        }
        const panelId = `panel_${randomUUID().slice(0, 8)}`;
        const nowIso = new Date(this.clock.now()).toISOString();
        const record: PanelRecord = {
          panel_id: panelId,
          scope: payload.scope,
          target_type: payload.target_type ?? 'all',
          panel: { items, remark: payload.panel?.remark, version: 1 },
          created_at: nowIso,
          updated_at: nowIso,
          version: 1,
        };
        this.panels.set(panelId, record);
        this.panelTargets.set(panelId, {
          users: new Set(payload.user_openids ?? []),
          groups: new Set(payload.group_openids ?? []),
        });
        this.outboundCalls.push({ method, path, body, status: 200, response: record, traceId, timestampMs: this.clock.now() });
        return this.makeResponse(200, record, traceId);
      }

      const panelTargetMatch = path.match(/^\/v2\/panels\/([^/]+)\/target$/);
      if (method === 'PUT' && panelTargetMatch) {
        const panelId = decodeURIComponent(panelTargetMatch[1]);
        if (!this.panels.has(panelId)) {
          return this.makeResponse(404, { err_code: 40030018, message: 'panel not found', trace_id: traceId }, traceId);
        }
        const payload = (body ?? {}) as { op?: 'add' | 'del'; user_openids?: string[]; group_openids?: string[] };
        const t = this.panelTargets.get(panelId) ?? { users: new Set<string>(), groups: new Set<string>() };
        for (const u of payload.user_openids ?? []) {
          if (payload.op === 'del') t.users.delete(u);
          else t.users.add(u);
        }
        for (const g of payload.group_openids ?? []) {
          if (payload.op === 'del') t.groups.delete(g);
          else t.groups.add(g);
        }
        this.panelTargets.set(panelId, t);
        this.outboundCalls.push({ method, path, body, status: 200, response: {}, traceId, timestampMs: this.clock.now() });
        return this.makeResponse(200, {}, traceId);
      }

      const panelItemMatch = path.match(/^\/v2\/panels\/([^/]+)$/);
      if (panelItemMatch) {
        const panelId = decodeURIComponent(panelItemMatch[1]);
        const existing = this.panels.get(panelId);
        if (method === 'GET') {
          if (!existing) {
            return this.makeResponse(404, { err_code: 40030018, message: 'panel not found', trace_id: traceId }, traceId);
          }
          this.outboundCalls.push({ method, path, body, status: 200, response: existing, traceId, timestampMs: this.clock.now() });
          return this.makeResponse(200, existing, traceId);
        }
        if (method === 'PUT' || method === 'PATCH') {
          if (!existing) {
            return this.makeResponse(404, { err_code: 40030018, message: 'panel not found', trace_id: traceId }, traceId);
          }
          const payload = (body ?? {}) as { panel?: PanelContent };
          const nextVer = (existing.version ?? 1) + 1;
          const updated: PanelRecord = {
            ...existing,
            panel: payload.panel ? { ...payload.panel, version: nextVer } : existing.panel,
            version: nextVer,
            updated_at: new Date(this.clock.now()).toISOString(),
          };
          this.panels.set(panelId, updated);
          this.outboundCalls.push({ method, path, body, status: 200, response: updated, traceId, timestampMs: this.clock.now() });
          return this.makeResponse(200, updated, traceId);
        }
        if (method === 'DELETE') {
          this.panels.delete(panelId);
          this.panelTargets.delete(panelId);
          this.outboundCalls.push({ method, path, body, status: 200, response: {}, traceId, timestampMs: this.clock.now() });
          return this.makeResponse(200, {}, traceId);
        }
      }

      if (method === 'GET' && path === '/v2/menu') {
        const resBody: MenuConfig = {
          version: this.menuConfig.version,
          menu: this.menuConfig.menu as { items: MenuConfig['items'] extends Array<infer T> ? T[] : never },
        };
        this.outboundCalls.push({ method, path, body, status: 200, response: resBody, traceId, timestampMs: this.clock.now() });
        return this.makeResponse(200, resBody, traceId);
      }

      if (method === 'PUT' && path === '/v2/menu') {
        const menuObj = (body as { menu?: { items?: unknown[] } } | undefined)?.menu;
        if (!menuObj || !Array.isArray(menuObj.items)) {
          return this.makeResponse(400, { err_code: 40030014, message: 'body.menu.items is required', trace_id: traceId }, traceId);
        }
        if (menuObj.items.length > 10) {
          return this.makeResponse(400, { err_code: 40030015, message: 'menu.items max 10', trace_id: traceId }, traceId);
        }
        this.menuConfig = { version: this.menuConfig.version + 1, menu: { items: menuObj.items } };
        const resBody = { version: this.menuConfig.version };
        this.outboundCalls.push({ method, path, body, status: 200, response: resBody, traceId, timestampMs: this.clock.now() });
        return this.makeResponse(200, resBody, traceId);
      }

      const groupInfoMatch = path.match(/^\/v2\/groups\/([^/]+)\/info$/);
      if (method === 'GET' && groupInfoMatch) {
        const gid = decodeURIComponent(groupInfoMatch[1]);
        const resBody = {
          group_openid: gid,
          group_name: this.groupNames.get(gid) ?? `测试群 ${gid.slice(0, 6)}`,
          owner_openid: 'OWNER_SIM_01',
          group_member_num: 18,
        };
        this.outboundCalls.push({ method, path, body, status: 200, response: resBody, traceId, timestampMs: this.clock.now() });
        return this.makeResponse(200, resBody, traceId);
      }

      const botStateMatch = path.match(/^\/v2\/groups\/([^/]+)\/bot_state$/);
      if (method === 'GET' && botStateMatch) {
        const gid = decodeURIComponent(botStateMatch[1]);
        const recv = this.groupRecvScope.get(gid) ?? 'all';
        const resBody = {
          member_openid: 'BOT_SIM_01',
          allow_proactive_msg: this.groupProactive.get(gid) ?? true,
          recv_msg_setting: recv === 'all' ? 'all' : 'only_mention',
          member_role: 'admin',
          admin_permissions: [
            { permission: 'remove_member', group_authorized: false },
            { permission: 'recall_others_message', group_authorized: true },
            { permission: 'at_all_members', group_authorized: true },
          ],
        };
        this.outboundCalls.push({ method, path, body, status: 200, response: resBody, traceId, timestampMs: this.clock.now() });
        return this.makeResponse(200, resBody, traceId);
      }

      if (path.startsWith('/interactions/') && method === 'PUT') {
        const resBody = {};
        this.outboundCalls.push({ method, path, body, status: 200, response: resBody, traceId, timestampMs: this.clock.now() });
        return this.makeResponse(200, resBody, traceId);
      }

      if (method === 'GET' && path === '/gateway') {
        const resBody = { url: 'wss://api.sgroup.qq.com/websocket' };
        return this.makeResponse(200, resBody, traceId);
      }

      const fallback = { ok: true };
      this.outboundCalls.push({ method, path, body, status: 200, response: fallback, traceId, timestampMs: this.clock.now() });
      return this.makeResponse(200, fallback, traceId);
    };
  }

  public async injectGroupAddRobot(params: {
    groupOpenid: string;
    groupName?: string;
    opMemberOpenid?: string;
  }): Promise<string> {
    if (params.groupName) this.groupNames.set(params.groupOpenid, params.groupName);
    const eventId = `evt_${randomUUID().slice(0, 12)}`;
    this.validator.registerInboundEvent(eventId);
    const payload: GatewayPayload<GroupLifecycleEventData> = {
      id: eventId,
      op: GatewayOpCode.Dispatch,
      s: this.seq++,
      t: 'GROUP_ADD_ROBOT',
      d: {
        timestamp: new Date(this.clock.now()).toISOString(),
        group_openid: params.groupOpenid,
        op_member_openid: params.opMemberOpenid ?? 'ADMIN_SIM_01',
      },
    };
    await this.transport.emit(payload as unknown as GatewayPayload);
    return eventId;
  }

  public async injectGroupMessage(params: {
    groupOpenid: string;
    memberOpenid: string;
    memberNickname?: string;
    username?: string;
    avatar?: string;
    unionOpenid?: string;
    unionGroupOpenid?: string;
    content: string;
    isAt?: boolean;
    messageType?: number;
    messageScene?: MessageScene;
    nudge?: GroupNudgeInfo;
    botOwnerIsAdmin?: boolean;
  }): Promise<string> {
    const msgId = `MSG_GRP_${randomUUID().slice(0, 14)}`;
    const eventId = `evt_${randomUUID().slice(0, 12)}`;
    this.validator.registerInboundMessage({
      msgId,
      scene: 'group',
      targetId: params.groupOpenid,
      botOwnerIsAdmin: params.botOwnerIsAdmin,
    });
    const d: GroupMessageEventData = {
      id: msgId,
      content: params.content,
      timestamp: new Date(this.clock.now()).toISOString(),
      group_openid: params.groupOpenid,
      ...(params.unionGroupOpenid ? { union_group_openid: params.unionGroupOpenid } : {}),
      author: {
        id: params.memberOpenid,
        member_openid: params.memberOpenid,
        username: params.username ?? params.memberNickname ?? params.memberOpenid,
        member_nickname: params.memberNickname ?? params.username ?? params.memberOpenid,
        avatar: params.avatar,
        ...(params.unionOpenid ? { union_openid: params.unionOpenid } : {}),
      },
      ...(params.messageType !== undefined ? { message_type: params.messageType } : {}),
      ...(params.messageScene ? { message_scene: params.messageScene } : {}),
      ...(params.nudge ? { nudge: params.nudge } : {}),
    };
    const payload: GatewayPayload<GroupMessageEventData> = {
      id: eventId,
      op: GatewayOpCode.Dispatch,
      s: this.seq++,
      t: params.isAt ? 'GROUP_AT_MESSAGE_CREATE' : 'GROUP_MESSAGE_CREATE',
      d,
    };
    await this.transport.emit(payload as unknown as GatewayPayload);
    return msgId;
  }

  public injectGroupAtMessage(params: {
    groupOpenid: string;
    memberOpenid: string;
    memberNickname?: string;
    username?: string;
    avatar?: string;
    unionOpenid?: string;
    unionGroupOpenid?: string;
    content: string;
    messageType?: number;
    messageScene?: MessageScene;
    nudge?: GroupNudgeInfo;
    botOwnerIsAdmin?: boolean;
  }): Promise<string> {
    return this.injectGroupMessage({ ...params, isAt: true });
  }

  public async injectC2CMessage(params: {
    userOpenid: string;
    username?: string;
    nickname?: string;
    avatar?: string;
    unionOpenid?: string;
    content: string;
    messageType?: number;
    messageScene?: MessageScene;
    nudge?: C2CNudgeInfo;
  }): Promise<string> {
    const msgId = `MSG_C2C_${randomUUID().slice(0, 14)}`;
    this.validator.registerInboundMessage({
      msgId,
      scene: 'c2c',
      targetId: params.userOpenid,
    });
    const d: C2CMessageEventData = {
      id: msgId,
      content: params.content,
      timestamp: new Date(this.clock.now()).toISOString(),
      author: {
        id: params.userOpenid,
        user_openid: params.userOpenid,
        ...(params.username ? { username: params.username } : {}),
        nickname: params.nickname ?? params.username ?? params.userOpenid,
        avatar: params.avatar,
        ...(params.unionOpenid ? { union_openid: params.unionOpenid } : {}),
      },
      ...(params.messageType !== undefined ? { message_type: params.messageType } : {}),
      ...(params.messageScene ? { message_scene: params.messageScene } : {}),
      ...(params.nudge ? { nudge: params.nudge } : {}),
    };
    const payload: GatewayPayload<C2CMessageEventData> = {
      id: `evt_${randomUUID().slice(0, 12)}`,
      op: GatewayOpCode.Dispatch,
      s: this.seq++,
      t: 'C2C_MESSAGE_CREATE',
      d,
    };
    await this.transport.emit(payload as unknown as GatewayPayload);
    return msgId;
  }

  public injectC2CNudge(params: {
    userOpenid: string;
    username?: string;
    nickname?: string;
    avatar?: string;
    unionOpenid?: string;
    botOpenid?: string;
    botUsername?: string;
    botUnionOpenid?: string;
    action?: string;
    content?: string;
    toSelf?: boolean;
  }): Promise<string> {
    const action = params.action ?? '戳一戳';
    const fromName = params.username ?? params.nickname ?? params.userOpenid;
    const fromUser = {
      id: params.userOpenid,
      username: fromName,
      user_openid: params.userOpenid,
      ...(params.unionOpenid ? { union_openid: params.unionOpenid } : {}),
    };
    const botOpenid = params.botOpenid ?? 'BOT_SIM_OPENID';
    const botUsername = params.botUsername ?? 'QQBot';
    const toUser = params.toSelf
      ? { ...fromUser }
      : {
          id: botOpenid,
          username: botUsername,
          user_openid: botOpenid,
          ...(params.botUnionOpenid ? { union_openid: params.botUnionOpenid } : {}),
        };
    const content = params.content ?? (params.toSelf ? `${fromName}戳了戳自己` : `${fromName}戳了戳你`);
    const nudge: C2CNudgeInfo = { from: fromUser, to: toUser, action };
    return this.injectC2CMessage({
      userOpenid: params.userOpenid,
      username: fromName,
      nickname: params.nickname ?? fromName,
      avatar: params.avatar,
      unionOpenid: params.unionOpenid,
      content,
      messageType: InboundMessageType.NUDGE,
      nudge,
    });
  }

  public injectGroupNudge(params: {
    groupOpenid: string;
    memberOpenid: string;
    memberNickname?: string;
    username?: string;
    avatar?: string;
    unionOpenid?: string;
    unionGroupOpenid?: string;
    targetMemberOpenid?: string;
    targetUsername?: string;
    targetNickname?: string;
    targetUnionOpenid?: string;
    targetIsBot?: boolean;
    isAt?: boolean;
    action?: string;
    content?: string;
    botOwnerIsAdmin?: boolean;
  }): Promise<string> {
    const targetIsBot = params.targetIsBot ?? true;
    const isAt = params.isAt ?? targetIsBot;
    const action = params.action ?? '戳一戳';
    const fromName = params.memberNickname ?? params.username ?? params.memberOpenid;
    const fromUser = {
      id: params.memberOpenid,
      username: params.username ?? fromName,
      member_openid: params.memberOpenid,
      member_nickname: fromName,
      ...(params.unionOpenid ? { union_openid: params.unionOpenid } : {}),
    };
    const targetOpenid = params.targetMemberOpenid ?? (targetIsBot ? 'BOT_SIM_MEMBER_OPENID' : 'MEMBER_SIM_TARGET');
    const targetName =
      params.targetNickname ?? params.targetUsername ?? (targetIsBot ? 'QQBot' : targetOpenid);
    const toUser = {
      id: targetOpenid,
      username: params.targetUsername ?? targetName,
      member_openid: targetOpenid,
      member_nickname: targetName,
      bot: targetIsBot,
      is_you: targetIsBot,
      ...(params.targetUnionOpenid ? { union_openid: params.targetUnionOpenid } : {}),
    };
    const isSelfPoke = !targetIsBot && targetOpenid === params.memberOpenid;
    const content =
      params.content ??
      (targetIsBot ? `${fromName}戳了戳你` : isSelfPoke ? `${fromName}戳了戳自己` : `${fromName}戳了戳${targetName}`);
    const nudge: GroupNudgeInfo = { from: fromUser, to: toUser, action };
    return this.injectGroupMessage({
      groupOpenid: params.groupOpenid,
      memberOpenid: params.memberOpenid,
      memberNickname: fromName,
      username: params.username ?? fromName,
      avatar: params.avatar,
      unionOpenid: params.unionOpenid,
      unionGroupOpenid: params.unionGroupOpenid,
      content,
      isAt,
      messageType: InboundMessageType.NUDGE,
      nudge,
      botOwnerIsAdmin: params.botOwnerIsAdmin,
    });
  }

  public async injectFriendAdd(params: { userOpenid: string; nickname?: string; avatar?: string }): Promise<string> {
    if (params.nickname || params.avatar) {
      this.userProfiles.set(params.userOpenid, {
        user_openid: params.userOpenid,
        nickname: params.nickname,
        avatar: params.avatar,
      });
    }
    const eventId = `evt_fadd_${randomUUID().slice(0, 10)}`;
    await this.transport.emit({
      id: eventId,
      op: GatewayOpCode.Dispatch,
      s: this.seq++,
      t: 'FRIEND_ADD',
      d: { timestamp: new Date(this.clock.now()).toISOString(), openid: params.userOpenid },
    });
    return eventId;
  }

  public async injectFriendDel(params: { userOpenid: string }): Promise<string> {
    const eventId = `evt_fdel_${randomUUID().slice(0, 10)}`;
    await this.transport.emit({
      id: eventId,
      op: GatewayOpCode.Dispatch,
      s: this.seq++,
      t: 'FRIEND_DEL',
      d: { timestamp: new Date(this.clock.now()).toISOString(), openid: params.userOpenid },
    });
    return eventId;
  }

  public async injectGroupDelRobot(params: { groupOpenid: string }): Promise<string> {
    const eventId = `evt_gdel_${randomUUID().slice(0, 10)}`;
    await this.transport.emit({
      id: eventId,
      op: GatewayOpCode.Dispatch,
      s: this.seq++,
      t: 'GROUP_DEL_ROBOT',
      d: { timestamp: new Date(this.clock.now()).toISOString(), group_openid: params.groupOpenid },
    });
    return eventId;
  }

  public async injectGroupMemberAdd(params: { groupOpenid: string; memberOpenid: string }): Promise<string> {
    const eventId = `evt_madd_${randomUUID().slice(0, 10)}`;
    await this.transport.emit({
      id: eventId,
      op: GatewayOpCode.Dispatch,
      s: this.seq++,
      t: 'GROUP_MEMBER_ADD',
      d: {
        timestamp: new Date(this.clock.now()).toISOString(),
        group_openid: params.groupOpenid,
        member_openid: params.memberOpenid,
      },
    });
    return eventId;
  }

  public async injectGroupMemberRemove(params: { groupOpenid: string; memberOpenid: string }): Promise<string> {
    const eventId = `evt_mrem_${randomUUID().slice(0, 10)}`;
    await this.transport.emit({
      id: eventId,
      op: GatewayOpCode.Dispatch,
      s: this.seq++,
      t: 'GROUP_MEMBER_REMOVE',
      d: {
        timestamp: new Date(this.clock.now()).toISOString(),
        group_openid: params.groupOpenid,
        member_openid: params.memberOpenid,
      },
    });
    return eventId;
  }

  public async injectInteraction(params: {
    scene: 'group' | 'c2c';
    groupOpenid?: string;
    memberOpenid?: string;
    userOpenid?: string;
    buttonData: string;
    buttonId?: string;
  }): Promise<string> {
    const eventId = `evt_int_${randomUUID().slice(0, 12)}`;
    this.validator.registerInboundEvent(eventId);
    const payload: GatewayPayload<InteractionEventData> = {
      id: eventId,
      op: GatewayOpCode.Dispatch,
      s: this.seq++,
      t: 'INTERACTION_CREATE',
      d: {
        id: eventId,
        scene: params.scene,
        group_openid: params.groupOpenid,
        group_member_openid: params.memberOpenid,
        user_openid: params.userOpenid,
        timestamp: new Date(this.clock.now()).toISOString(),
        data: {
          resolved: {
            button_data: params.buttonData,
            button_id: params.buttonId ?? 'btn_1',
            user_id: params.memberOpenid ?? params.userOpenid,
          },
        },
      },
    };
    await this.transport.emit(payload as unknown as GatewayPayload);
    return eventId;
  }

  public async injectPermissionChange(params: {
    type: 'GROUP_BOT_RECV_SCOPE_CHANGE' | 'GROUP_BOT_PROACTIVE_MSG_CHANGE' | 'GROUP_BOT_PERMISSION_CHANGE';
    groupOpenid: string;
    recvScope?: 'all' | 'at_only';
    proactiveMsgEnabled?: boolean;
    adminPermissions?: { remove_member?: boolean; recall_others_message?: boolean; at_all_members?: boolean };
  }): Promise<string> {
    if (params.type === 'GROUP_BOT_RECV_SCOPE_CHANGE' && params.recvScope) {
      this.groupRecvScope.set(params.groupOpenid, params.recvScope);
    }
    if (params.type === 'GROUP_BOT_PROACTIVE_MSG_CHANGE' && params.proactiveMsgEnabled !== undefined) {
      this.groupProactive.set(params.groupOpenid, params.proactiveMsgEnabled);
    }
    const eventId = `evt_perm_${randomUUID().slice(0, 12)}`;
    const changes = params.adminPermissions
      ? Object.entries(params.adminPermissions)
          .filter(([, v]) => v !== undefined)
          .map(([permission, enabled]) => ({ permission, enabled: Boolean(enabled) }))
      : undefined;
    const payload: GatewayPayload<GroupLifecycleEventData> = {
      id: eventId,
      op: GatewayOpCode.Dispatch,
      s: this.seq++,
      t: params.type,
      d: {
        timestamp: Math.floor(this.clock.now() / 1000),
        group_openid: params.groupOpenid,
        recv_msg_setting: params.recvScope ? (params.recvScope === 'all' ? 'all' : 'only_mention') : undefined,
        allow_proactive_msg: params.proactiveMsgEnabled,
        changes,
      },
    };
    await this.transport.emit(payload as unknown as GatewayPayload);
    return eventId;
  }
}
