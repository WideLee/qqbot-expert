import { randomUUID } from 'node:crypto';
import { diagnoseError } from '@qqbot/sdk';
import type { EventCategory, EventDecision, EventRecord, StorageAdapter } from './types.js';

export class ObservabilityService {
  private readonly storage: StorageAdapter;
  private readonly now: () => number;

  constructor(storage: StorageAdapter, now: () => number = () => Date.now()) {
    this.storage = storage;
    this.now = now;
  }

  public record(params: {
    category: EventCategory;
    eventType: string;
    sceneType?: 'group' | 'c2c' | 'system';
    sceneId?: string;
    actorName?: string;
    summary: string;
    matchedModule?: string;
    decision: EventDecision;
    outboundMsgId?: string;
    errCode?: number | null;
    traceId?: string;
    latencyMs?: number;
    diagnosis?: string;
    payload?: unknown;
  }): EventRecord {
    const autoDiagnosis =
      params.diagnosis ?? (params.errCode ? diagnoseError(params.errCode, params.summary).userHint : undefined);

    const record: EventRecord = {
      id: `ev_${randomUUID().slice(0, 12)}`,
      receivedAt: new Date(this.now()).toISOString(),
      category: params.category,
      eventType: params.eventType,
      sceneType: params.sceneType,
      sceneId: params.sceneId,
      actorName: params.actorName,
      summary: params.summary,
      matchedModule: params.matchedModule,
      decision: params.decision,
      outboundMsgId: params.outboundMsgId,
      errCode: params.errCode ?? null,
      traceId: params.traceId,
      latencyMs: params.latencyMs,
      diagnosis: autoDiagnosis,
      payload: params.payload,
    };

    this.storage.insertEvent(record);
    return record;
  }

  public applyPlatformLifecycle(eventType: string, data: Record<string, unknown>): void {
    const groupOpenid = typeof data.group_openid === 'string' ? data.group_openid : null;
    if (!groupOpenid) return;

    const existing = this.storage.getGroup(groupOpenid);
    const nowIso = new Date(this.now()).toISOString();

    if (eventType === 'GROUP_ADD_ROBOT') {
      this.storage.upsertGroup({
        groupOpenid,
        name: typeof data.group_name === 'string' ? data.group_name : existing?.name,
        active: true,
        lastActiveAt: nowIso,
      });
      return;
    }

    if (eventType === 'GROUP_DEL_ROBOT') {
      this.storage.upsertGroup({
        groupOpenid,
        active: false,
        lastActiveAt: nowIso,
      });
      return;
    }

    if (eventType === 'GROUP_BOT_RECV_SCOPE_CHANGE') {
      const scope = data.recv_msg_setting ?? data.recv_scope;
      const mapped = scope === 'all' || scope === 1 ? 'all' : 'at_only';
      this.storage.upsertGroup({
        groupOpenid,
        recvScope: mapped,
        lastActiveAt: nowIso,
      });
      return;
    }

    if (eventType === 'GROUP_BOT_PROACTIVE_MSG_CHANGE') {
      const proactive = data.allow_proactive_msg ?? data.proactive_msg_enabled;
      this.storage.upsertGroup({
        groupOpenid,
        proactiveEnabled: Boolean(proactive),
        lastActiveAt: nowIso,
      });
      return;
    }

    if (eventType === 'GROUP_BOT_PERMISSION_CHANGE') {
      const base = {
        remove_member: Boolean(existing?.adminPermissions.remove_member),
        recall_others_message: Boolean(existing?.adminPermissions.recall_others_message),
        at_all_members: Boolean(existing?.adminPermissions.at_all_members),
      };
      let updated = false;
      if (Array.isArray(data.changes)) {
        for (const item of data.changes as Array<{ permission?: string; enabled?: boolean }>) {
          if (item.permission === 'remove_member') {
            base.remove_member = Boolean(item.enabled);
            updated = true;
          } else if (item.permission === 'recall_others_message') {
            base.recall_others_message = Boolean(item.enabled);
            updated = true;
          } else if (item.permission === 'at_all_members') {
            base.at_all_members = Boolean(item.enabled);
            updated = true;
          }
        }
      } else if (data.admin_permissions && typeof data.admin_permissions === 'object') {
        const perms = data.admin_permissions as Record<string, boolean>;
        if (perms.remove_member !== undefined) base.remove_member = Boolean(perms.remove_member);
        if (perms.recall_others_message !== undefined) base.recall_others_message = Boolean(perms.recall_others_message);
        if (perms.at_all_members !== undefined) base.at_all_members = Boolean(perms.at_all_members);
        updated = true;
      }
      if (updated) {
        this.storage.upsertGroup({
          groupOpenid,
          adminPermissions: base,
          lastActiveAt: nowIso,
        });
      }
      return;
    }

    if (eventType === 'GROUP_MESSAGE_CREATE' || eventType === 'GROUP_AT_MESSAGE_CREATE') {
      this.storage.upsertGroup({
        groupOpenid,
        active: true,
        recvScope: eventType === 'GROUP_MESSAGE_CREATE' ? 'all' : existing?.recvScope ?? 'at_only',
        messageCount: (existing?.messageCount ?? 0) + 1,
        lastActiveAt: nowIso,
      });
    }
  }
}
