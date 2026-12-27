import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { diagnoseError } from '@qqbot/sdk';
import type {
  AnalyticsSummary,
  ChatMessageRecord,
  EventCategory,
  EventDecision,
  EventRecord,
  GroupMemberRecord,
  GroupRecord,
  ModuleRecord,
  StorageAdapter,
  UserRecord,
} from '../types.js';

const DEFAULT_ADMIN_PERMISSIONS = {
  remove_member: false,
  recall_others_message: false,
  at_all_members: false,
};

export function normalizeIsoTimestamp(ts?: string | null, fallback?: string): string {
  if (typeof ts === 'string' && ts.trim().length > 0) {
    const parsed = Date.parse(ts);
    if (Number.isFinite(parsed)) {
      return new Date(parsed).toISOString();
    }
  }
  return fallback ?? new Date().toISOString();
}

export class SqliteStorageAdapter implements StorageAdapter {
  public readonly driver = 'sqlite' as const;
  private readonly db: DatabaseSync;

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.initSchema();
    this.normalizeStoredTimestamps();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS events (
        id TEXT PRIMARY KEY,
        received_at TEXT NOT NULL,
        category TEXT NOT NULL,
        event_type TEXT NOT NULL,
        scene_type TEXT,
        scene_id TEXT,
        actor_name TEXT,
        summary TEXT NOT NULL,
        matched_module TEXT,
        decision TEXT NOT NULL,
        outbound_msg_id TEXT,
        err_code INTEGER,
        trace_id TEXT,
        latency_ms INTEGER,
        diagnosis TEXT,
        payload_json TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_events_received ON events(received_at DESC);
      CREATE INDEX IF NOT EXISTS idx_events_decision ON events(decision);
      CREATE INDEX IF NOT EXISTS idx_events_scene ON events(scene_id);

      CREATE TABLE IF NOT EXISTS groups (
        group_openid TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 1,
        recv_scope TEXT NOT NULL DEFAULT 'unknown',
        proactive_enabled INTEGER NOT NULL DEFAULT 0,
        admin_permissions_json TEXT NOT NULL,
        first_seen_at TEXT NOT NULL,
        last_active_at TEXT NOT NULL,
        message_count INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS users (
        user_openid TEXT PRIMARY KEY,
        nickname TEXT NOT NULL,
        avatar TEXT,
        is_friend INTEGER NOT NULL DEFAULT 1,
        first_seen_at TEXT NOT NULL,
        last_active_at TEXT NOT NULL,
        message_count INTEGER NOT NULL DEFAULT 0,
        synced_at TEXT
      );

      CREATE TABLE IF NOT EXISTS group_members (
        group_openid TEXT NOT NULL,
        member_openid TEXT NOT NULL,
        nickname TEXT NOT NULL,
        avatar TEXT,
        role TEXT NOT NULL DEFAULT 'member',
        active INTEGER NOT NULL DEFAULT 1,
        message_count INTEGER NOT NULL DEFAULT 0,
        last_active_at TEXT NOT NULL,
        synced_at TEXT,
        PRIMARY KEY (group_openid, member_openid)
      );

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        scene_type TEXT NOT NULL,
        scene_id TEXT NOT NULL,
        direction TEXT NOT NULL,
        sender_role TEXT NOT NULL,
        sender_id TEXT NOT NULL,
        sender_name TEXT NOT NULL,
        sender_avatar TEXT,
        is_at_bot INTEGER NOT NULL DEFAULT 0,
        msg_type INTEGER NOT NULL DEFAULT 0,
        content TEXT NOT NULL,
        media_url TEXT,
        buttons_json TEXT,
        module_id TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_messages_scene_time ON messages(scene_type, scene_id, created_at ASC);

      CREATE TABLE IF NOT EXISTS module_kv (
        namespace TEXT NOT NULL,
        key TEXT NOT NULL,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (namespace, key)
      );

      CREATE TABLE IF NOT EXISTS module_records (
        id TEXT PRIMARY KEY,
        namespace TEXT NOT NULL,
        kind TEXT NOT NULL,
        group_openid TEXT,
        data_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_module_records_lookup
        ON module_records(namespace, kind, group_openid, created_at DESC);
    `);
  }

  private normalizeStoredTimestamps(): void {
    const targets: Array<{ table: string; column: string }> = [
      { table: 'messages', column: 'created_at' },
      { table: 'events', column: 'received_at' },
      { table: 'groups', column: 'first_seen_at' },
      { table: 'groups', column: 'last_active_at' },
      { table: 'users', column: 'first_seen_at' },
      { table: 'users', column: 'last_active_at' },
      { table: 'group_members', column: 'last_active_at' },
      { table: 'module_records', column: 'created_at' },
    ];

    for (const { table, column } of targets) {
      const rows = this.db
        .prepare(`SELECT rowid AS _rowid, ${column} AS val FROM ${table} WHERE ${column} IS NOT NULL AND ${column} NOT LIKE '%Z'`)
        .all() as Array<{ _rowid: number | bigint; val: string }>;
      if (rows.length === 0) continue;

      const update = this.db.prepare(`UPDATE ${table} SET ${column} = ? WHERE rowid = ?`);
      this.db.exec('BEGIN');
      try {
        for (const row of rows) {
          const parsed = Date.parse(String(row.val));
          if (!Number.isFinite(parsed)) continue;
          update.run(new Date(parsed).toISOString(), row._rowid);
        }
        this.db.exec('COMMIT');
      } catch (err) {
        this.db.exec('ROLLBACK');
        throw err;
      }
    }
  }

  public insertEvent(event: EventRecord): void {
    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO events (
        id, received_at, category, event_type, scene_type, scene_id, actor_name,
        summary, matched_module, decision, outbound_msg_id, err_code, trace_id,
        latency_ms, diagnosis, payload_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    stmt.run(
      event.id,
      normalizeIsoTimestamp(event.receivedAt),
      event.category,
      event.eventType,
      event.sceneType ?? null,
      event.sceneId ?? null,
      event.actorName ?? null,
      event.summary,
      event.matchedModule ?? null,
      event.decision,
      event.outboundMsgId ?? null,
      event.errCode ?? null,
      event.traceId ?? null,
      event.latencyMs ?? null,
      event.diagnosis ?? null,
      event.payload !== undefined ? JSON.stringify(event.payload) : null,
    );
  }

  public listEvents(filter?: {
    category?: EventCategory;
    decision?: EventDecision;
    sceneId?: string;
    eventType?: string;
    limit?: number;
  }): EventRecord[] {
    const where: string[] = [];
    const params: Array<string | number> = [];

    if (filter?.category) {
      where.push('category = ?');
      params.push(filter.category);
    }
    if (filter?.decision) {
      where.push('decision = ?');
      params.push(filter.decision);
    }
    if (filter?.sceneId) {
      where.push('scene_id = ?');
      params.push(filter.sceneId);
    }
    if (filter?.eventType) {
      where.push('event_type = ?');
      params.push(filter.eventType);
    }

    const limit = Math.min(Math.max(filter?.limit ?? 100, 1), 500);
    const clause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const rows = this.db
      .prepare(`SELECT * FROM events ${clause} ORDER BY julianday(received_at) DESC, rowid DESC LIMIT ?`)
      .all(...params, limit) as Array<Record<string, unknown>>;

    return rows.map((row) => ({
      id: String(row.id),
      receivedAt: String(row.received_at),
      category: String(row.category) as EventCategory,
      eventType: String(row.event_type),
      sceneType: (row.scene_type as EventRecord['sceneType']) ?? undefined,
      sceneId: row.scene_id ? String(row.scene_id) : undefined,
      actorName: row.actor_name ? String(row.actor_name) : undefined,
      summary: String(row.summary),
      matchedModule: row.matched_module ? String(row.matched_module) : undefined,
      decision: String(row.decision) as EventDecision,
      outboundMsgId: row.outbound_msg_id ? String(row.outbound_msg_id) : undefined,
      errCode: typeof row.err_code === 'number' ? row.err_code : null,
      traceId: row.trace_id ? String(row.trace_id) : undefined,
      latencyMs: typeof row.latency_ms === 'number' ? row.latency_ms : undefined,
      diagnosis: row.diagnosis ? String(row.diagnosis) : undefined,
      payload: typeof row.payload_json === 'string' ? JSON.parse(row.payload_json) : undefined,
    }));
  }

  public countEvents(): { total: number; replied: number; degraded: number; failed: number } {
    const row = this.db
      .prepare(`
        SELECT
          COUNT(*) AS total,
          SUM(CASE WHEN decision = 'replied' THEN 1 ELSE 0 END) AS replied,
          SUM(CASE WHEN decision = 'degraded' THEN 1 ELSE 0 END) AS degraded,
          SUM(CASE WHEN decision = 'failed' THEN 1 ELSE 0 END) AS failed
        FROM events
      `)
      .get() as Record<string, number | null>;
    return {
      total: Number(row?.total ?? 0),
      replied: Number(row?.replied ?? 0),
      degraded: Number(row?.degraded ?? 0),
      failed: Number(row?.failed ?? 0),
    };
  }

  public clearEvents(): void {
    this.db.exec('DELETE FROM events;');
  }

  private mapGroupRow(row: Record<string, unknown>): GroupRecord {
    let perms = DEFAULT_ADMIN_PERMISSIONS;
    try {
      perms = { ...DEFAULT_ADMIN_PERMISSIONS, ...JSON.parse(String(row.admin_permissions_json)) };
    } catch {
      // ignore
    }
    return {
      groupOpenid: String(row.group_openid),
      name: String(row.name),
      active: Boolean(row.active),
      recvScope: String(row.recv_scope) as GroupRecord['recvScope'],
      proactiveEnabled: Boolean(row.proactive_enabled),
      adminPermissions: perms,
      firstSeenAt: String(row.first_seen_at),
      lastActiveAt: String(row.last_active_at),
      messageCount: Number(row.message_count ?? 0),
    };
  }

  public upsertGroup(patch: Partial<GroupRecord> & { groupOpenid: string }): GroupRecord {
    const existing = this.getGroup(patch.groupOpenid);
    const nowIso = new Date().toISOString();
    const merged: GroupRecord = {
      groupOpenid: patch.groupOpenid,
      name: patch.name ?? existing?.name ?? `群聊 ${patch.groupOpenid.slice(0, 6)}`,
      active: patch.active ?? existing?.active ?? true,
      recvScope: patch.recvScope ?? existing?.recvScope ?? 'unknown',
      proactiveEnabled: patch.proactiveEnabled ?? existing?.proactiveEnabled ?? false,
      adminPermissions: {
        ...(existing?.adminPermissions ?? DEFAULT_ADMIN_PERMISSIONS),
        ...(patch.adminPermissions ?? {}),
      },
      firstSeenAt: normalizeIsoTimestamp(existing?.firstSeenAt ?? patch.firstSeenAt, nowIso),
      lastActiveAt: normalizeIsoTimestamp(patch.lastActiveAt, nowIso),
      messageCount: patch.messageCount ?? existing?.messageCount ?? 0,
    };

    this.db
      .prepare(`
        INSERT OR REPLACE INTO groups (
          group_openid, name, active, recv_scope, proactive_enabled,
          admin_permissions_json, first_seen_at, last_active_at, message_count
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        merged.groupOpenid,
        merged.name,
        merged.active ? 1 : 0,
        merged.recvScope,
        merged.proactiveEnabled ? 1 : 0,
        JSON.stringify(merged.adminPermissions),
        merged.firstSeenAt,
        merged.lastActiveAt,
        merged.messageCount,
      );

    return merged;
  }

  public getGroup(groupOpenid: string): GroupRecord | null {
    const row = this.db
      .prepare('SELECT * FROM groups WHERE group_openid = ?')
      .get(groupOpenid) as Record<string, unknown> | undefined;
    return row ? this.mapGroupRow(row) : null;
  }

  public listGroups(): GroupRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM groups ORDER BY last_active_at DESC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((row) => this.mapGroupRow(row));
  }

  private mapUserRow(row: Record<string, unknown>): UserRecord {
    return {
      userOpenid: String(row.user_openid),
      nickname: String(row.nickname),
      avatar: row.avatar ? String(row.avatar) : undefined,
      isFriend: Boolean(row.is_friend),
      firstSeenAt: String(row.first_seen_at),
      lastActiveAt: String(row.last_active_at),
      messageCount: Number(row.message_count ?? 0),
      syncedAt: row.synced_at ? String(row.synced_at) : null,
    };
  }

  public upsertUser(patch: Partial<UserRecord> & { userOpenid: string }): UserRecord {
    const existing = this.getUser(patch.userOpenid);
    const nowIso = new Date().toISOString();
    const merged: UserRecord = {
      userOpenid: patch.userOpenid,
      nickname: patch.nickname ?? existing?.nickname ?? `用户 ${patch.userOpenid.slice(-4)}`,
      avatar: patch.avatar ?? existing?.avatar,
      isFriend: patch.isFriend ?? existing?.isFriend ?? true,
      firstSeenAt: normalizeIsoTimestamp(existing?.firstSeenAt ?? patch.firstSeenAt, nowIso),
      lastActiveAt: normalizeIsoTimestamp(patch.lastActiveAt, nowIso),
      messageCount: patch.messageCount ?? existing?.messageCount ?? 0,
      syncedAt:
        patch.syncedAt !== undefined
          ? patch.syncedAt
            ? normalizeIsoTimestamp(patch.syncedAt)
            : null
          : existing?.syncedAt
            ? normalizeIsoTimestamp(existing.syncedAt)
            : null,
    };
    this.db
      .prepare(`
        INSERT OR REPLACE INTO users (
          user_openid, nickname, avatar, is_friend, first_seen_at, last_active_at, message_count, synced_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        merged.userOpenid,
        merged.nickname,
        merged.avatar ?? null,
        merged.isFriend ? 1 : 0,
        merged.firstSeenAt,
        merged.lastActiveAt,
        merged.messageCount,
        merged.syncedAt ?? null,
      );
    return merged;
  }

  public getUser(userOpenid: string): UserRecord | null {
    const row = this.db
      .prepare('SELECT * FROM users WHERE user_openid = ?')
      .get(userOpenid) as Record<string, unknown> | undefined;
    return row ? this.mapUserRow(row) : null;
  }

  public listUsers(): UserRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM users ORDER BY last_active_at DESC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((row) => this.mapUserRow(row));
  }

  public upsertGroupMember(patch: Partial<GroupMemberRecord> & { groupOpenid: string; memberOpenid: string }): GroupMemberRecord {
    const existing = this.db
      .prepare('SELECT * FROM group_members WHERE group_openid = ? AND member_openid = ?')
      .get(patch.groupOpenid, patch.memberOpenid) as Record<string, unknown> | undefined;
    const nowIso = new Date().toISOString();
    const merged: GroupMemberRecord = {
      groupOpenid: patch.groupOpenid,
      memberOpenid: patch.memberOpenid,
      nickname: patch.nickname ?? (existing ? String(existing.nickname) : `成员 ${patch.memberOpenid.slice(-4)}`),
      avatar: patch.avatar ?? (existing?.avatar ? String(existing.avatar) : undefined),
      role: patch.role ?? (existing ? String(existing.role) : 'member'),
      active: patch.active ?? (existing ? Boolean(existing.active) : true),
      messageCount: patch.messageCount ?? (existing ? Number(existing.message_count ?? 0) : 0),
      lastActiveAt: normalizeIsoTimestamp(patch.lastActiveAt, nowIso),
      syncedAt:
        patch.syncedAt !== undefined
          ? patch.syncedAt
            ? normalizeIsoTimestamp(patch.syncedAt)
            : null
          : existing?.synced_at
            ? normalizeIsoTimestamp(String(existing.synced_at))
            : null,
    };
    this.db
      .prepare(`
        INSERT OR REPLACE INTO group_members (
          group_openid, member_openid, nickname, avatar, role, active, message_count, last_active_at, synced_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        merged.groupOpenid,
        merged.memberOpenid,
        merged.nickname,
        merged.avatar ?? null,
        merged.role,
        merged.active ? 1 : 0,
        merged.messageCount,
        merged.lastActiveAt,
        merged.syncedAt ?? null,
      );
    return merged;
  }

  public listGroupMembers(groupOpenid: string): GroupMemberRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM group_members WHERE group_openid = ? ORDER BY active DESC, message_count DESC, last_active_at DESC')
      .all(groupOpenid) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      groupOpenid: String(row.group_openid),
      memberOpenid: String(row.member_openid),
      nickname: String(row.nickname),
      avatar: row.avatar ? String(row.avatar) : undefined,
      role: String(row.role),
      active: Boolean(row.active),
      messageCount: Number(row.message_count ?? 0),
      lastActiveAt: String(row.last_active_at),
      syncedAt: row.synced_at ? String(row.synced_at) : null,
    }));
  }

  public insertMessage(msg: ChatMessageRecord): void {
    this.db
      .prepare(`
        INSERT OR REPLACE INTO messages (
          id, scene_type, scene_id, direction, sender_role, sender_id, sender_name,
          sender_avatar, is_at_bot, msg_type, content, media_url, buttons_json, module_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        msg.id,
        msg.sceneType,
        msg.sceneId,
        msg.direction,
        msg.senderRole,
        msg.senderId,
        msg.senderName,
        msg.senderAvatar ?? null,
        msg.isAtBot ? 1 : 0,
        msg.msgType,
        msg.content,
        msg.mediaUrl ?? null,
        msg.buttons ? JSON.stringify(msg.buttons) : null,
        msg.moduleId ?? null,
        normalizeIsoTimestamp(msg.createdAt),
      );
  }

  public listMessages(params: { sceneType: 'group' | 'c2c'; sceneId: string; limit?: number }): ChatMessageRecord[] {
    const limit = Math.min(Math.max(params.limit ?? 100, 1), 500);
    const rows = this.db
      .prepare(`
        SELECT * FROM (
          SELECT rowid AS _rowid, * FROM messages
          WHERE scene_type = ? AND scene_id = ?
          ORDER BY julianday(created_at) DESC, rowid DESC LIMIT ?
        ) sub ORDER BY julianday(created_at) ASC, _rowid ASC
      `)
      .all(params.sceneType, params.sceneId, limit) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      sceneType: String(row.scene_type) as 'group' | 'c2c',
      sceneId: String(row.scene_id),
      direction: String(row.direction) as 'inbound' | 'outbound',
      senderRole: String(row.sender_role) as 'user' | 'member' | 'bot',
      senderId: String(row.sender_id),
      senderName: String(row.sender_name),
      senderAvatar: row.sender_avatar ? String(row.sender_avatar) : undefined,
      isAtBot: Boolean(row.is_at_bot),
      msgType: Number(row.msg_type ?? 0),
      content: String(row.content),
      mediaUrl: row.media_url ? String(row.media_url) : undefined,
      buttons: typeof row.buttons_json === 'string' ? JSON.parse(row.buttons_json) : undefined,
      moduleId: row.module_id ? String(row.module_id) : undefined,
      createdAt: String(row.created_at),
    }));
  }

  public getAnalyticsSummary(days: number): AnalyticsSummary {
    const safeDays = [7, 14, 30].includes(days) ? days : 7;
    const allEvents = this.listEvents({ limit: 500 });
    const allGroups = this.listGroups();
    const allUsers = this.listUsers();
    const msgRows = this.db
      .prepare('SELECT scene_type, direction, is_at_bot, created_at FROM messages ORDER BY julianday(created_at) DESC, rowid DESC LIMIT 1000')
      .all() as Array<{ scene_type: string; direction: string; is_at_bot: number; created_at: string }>;

    let friendAdd = 0;
    let friendDel = 0;
    let groupAdd = 0;
    let groupDel = 0;
    let memberJoin = 0;
    let memberLeave = 0;
    let c2cInbound = 0;
    let groupAtInbound = 0;
    let groupNormalInbound = 0;
    let interactions = 0;
    let replied = 0;
    let degraded = 0;
    let failed = 0;
    let llmCalls = 0;
    let promptTokens = 0;
    let completionTokens = 0;
    let totalTokens = 0;
    const latencies: number[] = [];
    const errorCounts = new Map<number, number>();

    for (const ev of allEvents) {
      if (ev.eventType === 'FRIEND_ADD') friendAdd += 1;
      if (ev.eventType === 'FRIEND_DEL') friendDel += 1;
      if (ev.eventType === 'GROUP_ADD_ROBOT') groupAdd += 1;
      if (ev.eventType === 'GROUP_DEL_ROBOT') groupDel += 1;
      if (ev.eventType === 'GROUP_MEMBER_ADD') memberJoin += 1;
      if (ev.eventType === 'GROUP_MEMBER_REMOVE') memberLeave += 1;
      if (ev.eventType === 'C2C_MESSAGE_CREATE') c2cInbound += 1;
      if (ev.eventType === 'GROUP_AT_MESSAGE_CREATE') groupAtInbound += 1;
      if (ev.eventType === 'GROUP_MESSAGE_CREATE') groupNormalInbound += 1;
      if (ev.eventType === 'INTERACTION_CREATE') interactions += 1;

      if (ev.decision === 'replied') replied += 1;
      if (ev.decision === 'degraded') degraded += 1;
      if (ev.decision === 'failed') failed += 1;
      if (typeof ev.latencyMs === 'number' && ev.latencyMs > 0) latencies.push(ev.latencyMs);
      if (typeof ev.errCode === 'number' && ev.errCode !== 0) {
        errorCounts.set(ev.errCode, (errorCounts.get(ev.errCode) ?? 0) + 1);
      }

      if (ev.eventType === 'summary.created' && ev.payload && typeof ev.payload === 'object') {
        const p = ev.payload as { promptTokens?: number; completionTokens?: number; totalTokens?: number };
        llmCalls += 1;
        promptTokens += Number(p.promptTokens ?? 0);
        completionTokens += Number(p.completionTokens ?? 0);
        totalTokens += Number(p.totalTokens ?? 0);
      }
    }

    const totalOutbound = msgRows.filter((m) => m.direction === 'outbound').length;
    const totalInbound = c2cInbound + groupAtInbound + groupNormalInbound;
    const handledTotal = replied + degraded + failed;
    const replyRate = handledTotal > 0 ? Math.round((replied / handledTotal) * 100) : 100;

    latencies.sort((a, b) => a - b);
    const avgLatencyMs = latencies.length > 0 ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length) : 0;
    const p50LatencyMs = latencies.length > 0 ? latencies[Math.floor(latencies.length / 2)] : 0;

    const topErrors = [...errorCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([errCode, count]) => ({
        errCode,
        count,
        title: diagnoseError(errCode).title,
      }));

    // 7-bucket trend across message timeline
    const bucketCount = 7;
    const trend = Array.from({ length: bucketCount }, (_, i) => ({
      label: safeDays === 7 ? `T-${bucketCount - 1 - i}` : `D-${Math.round(((bucketCount - 1 - i) * safeDays) / bucketCount)}`,
      c2c: 0,
      group: 0,
      botReply: 0,
    }));
    const timestamps = msgRows.map((m) => Date.parse(m.created_at)).filter((n) => !Number.isNaN(n));
    const latestTs = timestamps.length > 0 ? Math.max(...timestamps) : Date.now();
    const bucketMs = 60 * 60 * 1000;
    for (const m of msgRows) {
      const ts = Date.parse(m.created_at) || latestTs;
      const age = Math.floor((latestTs - ts) / bucketMs);
      const idx = age >= 0 && age < bucketCount ? bucketCount - 1 - age : 0;
      if (m.direction === 'outbound') {
        trend[idx].botReply += 1;
      } else if (m.scene_type === 'c2c') {
        trend[idx].c2c += 1;
      } else {
        trend[idx].group += 1;
      }
    }

    const topGroups = allGroups
      .map((g) => ({
        groupOpenid: g.groupOpenid,
        name: g.name,
        messageCount: g.messageCount,
        summaryCount: this.countModuleRecords({ namespace: 'group-summary', kind: 'summary', groupOpenid: g.groupOpenid }),
        proactiveEnabled: g.proactiveEnabled,
        recvScope: g.recvScope,
      }))
      .sort((a, b) => b.messageCount - a.messageCount)
      .slice(0, 5);

    const topUsers = allUsers
      .sort((a, b) => b.messageCount - a.messageCount)
      .slice(0, 5)
      .map((u) => ({
        userOpenid: u.userOpenid,
        nickname: u.nickname,
        avatar: u.avatar,
        messageCount: u.messageCount,
        lastActiveAt: u.lastActiveAt,
      }));

    return {
      days: safeDays,
      growth: {
        friendAdd,
        friendDel,
        friendNet: friendAdd - friendDel,
        totalFriends: allUsers.filter((u) => u.isFriend).length,
        groupAdd,
        groupDel,
        groupNet: groupAdd - groupDel,
        totalGroups: allGroups.filter((g) => g.active).length,
        memberJoin,
        memberLeave,
      },
      messages: {
        totalInbound,
        totalOutbound,
        c2cInbound,
        groupAtInbound,
        groupNormalInbound,
        interactions,
      },
      quality: {
        replyRate,
        avgLatencyMs,
        p50LatencyMs,
        degradedCount: degraded,
        failedCount: failed,
        topErrors,
      },
      cost: {
        llmCalls,
        promptTokens,
        completionTokens,
        totalTokens,
      },
      trend,
      topGroups,
      topUsers,
    };
  }

  public getModuleKv<T = unknown>(namespace: string, key: string): T | null {
    const row = this.db
      .prepare('SELECT value_json FROM module_kv WHERE namespace = ? AND key = ?')
      .get(namespace, key) as { value_json: string } | undefined;
    if (!row) return null;
    try {
      return JSON.parse(row.value_json) as T;
    } catch {
      return null;
    }
  }

  public setModuleKv<T = unknown>(namespace: string, key: string, value: T): void {
    this.db
      .prepare(`
        INSERT OR REPLACE INTO module_kv (namespace, key, value_json, updated_at)
        VALUES (?, ?, ?, ?)
      `)
      .run(namespace, key, JSON.stringify(value), new Date().toISOString());
  }

  public insertModuleRecord<T = Record<string, unknown>>(params: {
    id: string;
    namespace: string;
    kind: string;
    groupOpenid?: string | null;
    data: T;
    createdAt?: string;
  }): ModuleRecord<T> {
    const createdAt = normalizeIsoTimestamp(params.createdAt);
    this.db
      .prepare(`
        INSERT OR REPLACE INTO module_records (id, namespace, kind, group_openid, data_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `)
      .run(
        params.id,
        params.namespace,
        params.kind,
        params.groupOpenid ?? null,
        JSON.stringify(params.data),
        createdAt,
      );
    return {
      id: params.id,
      namespace: params.namespace,
      kind: params.kind,
      groupOpenid: params.groupOpenid ?? null,
      data: params.data,
      createdAt,
    };
  }

  public listModuleRecords<T = Record<string, unknown>>(params: {
    namespace: string;
    kind: string;
    groupOpenid?: string;
    limit?: number;
  }): ModuleRecord<T>[] {
    const limit = Math.min(Math.max(params.limit ?? 100, 1), 500);
    const rows = params.groupOpenid
      ? (this.db
          .prepare(`
            SELECT * FROM module_records
            WHERE namespace = ? AND kind = ? AND group_openid = ?
            ORDER BY created_at DESC LIMIT ?
          `)
          .all(params.namespace, params.kind, params.groupOpenid, limit) as Array<Record<string, unknown>>)
      : (this.db
          .prepare(`
            SELECT * FROM module_records
            WHERE namespace = ? AND kind = ?
            ORDER BY created_at DESC LIMIT ?
          `)
          .all(params.namespace, params.kind, limit) as Array<Record<string, unknown>>);

    return rows.map((row) => ({
      id: String(row.id),
      namespace: String(row.namespace),
      kind: String(row.kind),
      groupOpenid: row.group_openid ? String(row.group_openid) : null,
      data: JSON.parse(String(row.data_json)) as T,
      createdAt: String(row.created_at),
    }));
  }

  public countModuleRecords(params: { namespace: string; kind: string; groupOpenid?: string }): number {
    const row = params.groupOpenid
      ? (this.db
          .prepare('SELECT COUNT(*) AS cnt FROM module_records WHERE namespace = ? AND kind = ? AND group_openid = ?')
          .get(params.namespace, params.kind, params.groupOpenid) as { cnt: number })
      : (this.db
          .prepare('SELECT COUNT(*) AS cnt FROM module_records WHERE namespace = ? AND kind = ?')
          .get(params.namespace, params.kind) as { cnt: number });
    return Number(row?.cnt ?? 0);
  }

  public close(): void {
    this.db.close();
  }
}
