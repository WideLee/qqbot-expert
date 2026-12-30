import { randomUUID } from 'node:crypto';
import type {
  GroupMessageEventData,
  InteractionEventData,
  KeyboardPayload,
} from '@qqbot/sdk';
import type {
  BotModule,
  EventHandleOutcome,
  ModuleContext,
} from '@qqbot/starter/types';
import { createGroupSummaryE2ESuite } from './e2e.js';
import { buildSummaryPosterSvg } from './poster-template.js';

export const MODULE_ID = 'group-summary';
const SECRET_KEY_LLM = 'group_summary_llm_api_key';

export interface GroupSummaryConfig {
  systemPrompt: string;
  model: string;
  apiBaseUrl: string;
  posterTitlePrefix: string;
  maxMessagesPerSummary: number;
}

export interface GroupScheduleSetting {
  scheduleEnabled: boolean;
  scheduleTime: string; // HH:mm
}

export interface BufferedMessage {
  msgId: string;
  memberOpenid: string;
  memberNickname: string;
  content: string;
  timestamp: string;
}

export interface SummaryRecordData {
  id: string;
  groupOpenid: string;
  groupName: string;
  title: string;
  tldr: string;
  highlights: string[];
  actionItems: string[];
  mood: string;
  messageCount: number;
  participantCount: number;
  posterUrl: string;
  posterFilename: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  latencyMs: number;
  trigger: 'at_command' | 'button' | 'schedule' | 'manual';
  createdAt: string;
}

const DEFAULT_CONFIG: GroupSummaryConfig = {
  systemPrompt:
    '你是专业的群聊总结助手。请把群聊消息提炼为 JSON 对象，字段包括 title（不超过18字）、tldr（60字以内摘要）、highlights（3条核心要点数组）、actionItems（行动项数组）、mood（群聊氛围词）。',
  model: 'deepseek-chat',
  apiBaseUrl: 'https://api.deepseek.com/v1',
  posterTitlePrefix: 'QQ 群聊日报',
  maxMessagesPerSummary: 80,
};

function parseStructuredSummary(raw: string, fallbackCount: number): {
  title: string;
  tldr: string;
  highlights: string[];
  actionItems: string[];
  mood: string;
} {
  try {
    const cleaned = raw.trim().replace(/^```json\s*/i, '').replace(/```$/, '');
    const parsed = JSON.parse(cleaned) as Record<string, unknown>;
    return {
      title: typeof parsed.title === 'string' && parsed.title ? parsed.title : '群聊精华总结',
      tldr: typeof parsed.tldr === 'string' && parsed.tldr ? parsed.tldr : `汇总了 ${fallbackCount} 条群消息。`,
      highlights: Array.isArray(parsed.highlights)
        ? parsed.highlights.map(String).filter(Boolean).slice(0, 5)
        : ['已完成讨论要点归档'],
      actionItems: Array.isArray(parsed.actionItems) ? parsed.actionItems.map(String).filter(Boolean) : [],
      mood: typeof parsed.mood === 'string' && parsed.mood ? parsed.mood : '积极交流',
    };
  } catch {
    return {
      title: '群聊精华总结',
      tldr: raw.slice(0, 90) || `汇总了 ${fallbackCount} 条群消息。`,
      highlights: [raw.slice(0, 40) || '暂无结构化要点'],
      actionItems: [],
      mood: '平稳交流',
    };
  }
}

function buildActionKeyboard(groupOpenid: string): KeyboardPayload {
  return {
    content: {
      rows: [
        {
          buttons: [
            {
              id: 'btn_regen_poster',
              render_data: { label: '重新生成海报', visited_label: '已刷新', style: 1 },
              action: {
                type: 1,
                permission: { type: 2 },
                data: `group-summary:regenerate:${groupOpenid}`,
              },
            },
            {
              id: 'btn_view_points',
              render_data: { label: '只看文字要点', visited_label: '已展开', style: 0 },
              action: {
                type: 1,
                permission: { type: 2 },
                data: `group-summary:points:${groupOpenid}`,
              },
            },
          ],
        },
      ],
    },
  };
}

function formatSummaryMarkdown(summary: SummaryRecordData): string {
  const bullets = summary.highlights.map((h) => `- ${h}`).join('\n');
  return [
    `# ${summary.title}`,
    '',
    summary.tldr,
    '',
    '## 核心要点',
    bullets,
    '',
    `> 共汇总 ${summary.messageCount} 条消息 · ${summary.participantCount} 位成员 · 消耗 ${summary.totalTokens} Token`,
  ].join('\n');
}

function readConfig(ctx: ModuleContext): GroupSummaryConfig {
  const saved = ctx.storage.getModuleKv<Partial<GroupSummaryConfig>>(MODULE_ID, 'config');
  return { ...DEFAULT_CONFIG, ...(saved ?? {}) };
}

function readGroupSchedule(ctx: ModuleContext, groupOpenid: string): GroupScheduleSetting {
  const saved = ctx.storage.getModuleKv<Partial<GroupScheduleSetting>>(MODULE_ID, `group_cfg:${groupOpenid}`);
  return {
    scheduleEnabled: saved?.scheduleEnabled ?? true,
    scheduleTime: saved?.scheduleTime ?? '22:00',
  };
}

export async function generateGroupSummary(
  ctx: ModuleContext,
  params: {
    groupOpenid: string;
    trigger: SummaryRecordData['trigger'];
    replyMsgId?: string;
    replyEventId?: string;
    sendToQQ?: boolean;
  },
): Promise<{ summary: SummaryRecordData; outcome: EventHandleOutcome }> {
  const cfg = readConfig(ctx);
  const group = ctx.storage.getGroup(params.groupOpenid);
  const groupName = group?.name ?? `群聊 ${params.groupOpenid.slice(0, 6)}`;

  const messages = ctx.storage.listModuleRecords<BufferedMessage>({
    namespace: MODULE_ID,
    kind: 'message',
    groupOpenid: params.groupOpenid,
    limit: cfg.maxMessagesPerSummary,
  });

  const ordered = [...messages].reverse();
  const participants = new Set(ordered.map((m) => m.data.memberOpenid));
  const transcript = ordered.length
    ? ordered.map((m) => `${m.data.memberNickname}：${m.data.content}`).join('\n')
    : '（当前时间窗暂无新的普通群消息，请生成简短的开场汇总示例）';

  const llmKey = ctx.secrets.getSecret(SECRET_KEY_LLM) ?? undefined;
  const llmRes = await ctx.llm.complete({
    systemPrompt: cfg.systemPrompt,
    userPrompt: transcript,
    model: cfg.model,
    apiBaseUrl: cfg.apiBaseUrl,
    apiKey: llmKey,
  });

  const structured = parseStructuredSummary(llmRes.content, ordered.length);
  const id = `sum_${randomUUID().slice(0, 12)}`;
  const nowDate = new Date(ctx.now());
  const dateLabel = `${nowDate.getFullYear()}-${String(nowDate.getMonth() + 1).padStart(2, '0')}-${String(
    nowDate.getDate(),
  ).padStart(2, '0')}`;

  const svg = buildSummaryPosterSvg({
    titlePrefix: cfg.posterTitlePrefix,
    groupName,
    dateLabel,
    headline: structured.title,
    tldr: structured.tldr,
    highlights: structured.highlights,
    actionItems: structured.actionItems,
    mood: structured.mood,
    messageCount: ordered.length,
    participantCount: Math.max(participants.size, ordered.length > 0 ? 1 : 0),
    model: llmRes.model,
  });

  const pngBuffer = ctx.poster.renderSvgToPng(svg);
  const posterFilename = `${id}.png`;
  const savedMedia = await ctx.media.save({
    namespace: MODULE_ID,
    filename: posterFilename,
    data: pngBuffer,
    contentType: 'image/png',
  });

  const summary: SummaryRecordData = {
    id,
    groupOpenid: params.groupOpenid,
    groupName,
    title: structured.title,
    tldr: structured.tldr,
    highlights: structured.highlights,
    actionItems: structured.actionItems,
    mood: structured.mood,
    messageCount: ordered.length,
    participantCount: Math.max(participants.size, ordered.length > 0 ? 1 : 0),
    posterUrl: savedMedia.url,
    posterFilename,
    model: llmRes.model,
    promptTokens: llmRes.promptTokens,
    completionTokens: llmRes.completionTokens,
    totalTokens: llmRes.totalTokens,
    latencyMs: llmRes.latencyMs,
    trigger: params.trigger,
    createdAt: nowDate.toISOString(),
  };

  ctx.storage.insertModuleRecord({
    id,
    namespace: MODULE_ID,
    kind: 'summary',
    groupOpenid: params.groupOpenid,
    data: summary,
    createdAt: summary.createdAt,
  });

  ctx.recordBusinessEvent({
    eventType: 'summary.created',
    sceneType: 'group',
    sceneId: params.groupOpenid,
    summary: `生成群聊总结「${summary.title}」（${summary.messageCount} 条消息，${summary.totalTokens} Token）`,
    decision: 'recorded',
    latencyMs: llmRes.latencyMs,
    payload: {
      summaryId: id,
      model: summary.model,
      promptTokens: summary.promptTokens,
      completionTokens: summary.completionTokens,
      totalTokens: summary.totalTokens,
      posterUrl: summary.posterUrl,
      trigger: params.trigger,
    },
  });

  if (params.sendToQQ === false) {
    return {
      summary,
      outcome: {
        decision: 'recorded',
        summary: `手动生成总结「${summary.title}」并保存海报`,
      },
    };
  }

  const client = ctx.getClient();
  const baseSeq = 1;
  const replyPayloadBase = params.replyMsgId
    ? { msg_id: params.replyMsgId }
    : params.replyEventId
      ? { event_id: params.replyEventId }
      : {};

  // Send Markdown summary with interactive buttons first
  const textRes = await client.callGracefully(() =>
    client.sendGroupMessage(params.groupOpenid, {
      msg_type: 2,
      markdown: { content: formatSummaryMarkdown(summary) },
      keyboard: buildActionKeyboard(params.groupOpenid),
      ...replyPayloadBase,
      ...(params.replyMsgId || params.replyEventId ? { msg_seq: baseSeq } : {}),
    }),
  );

  if (!textRes.ok) {
    return {
      summary,
      outcome: {
        decision: 'degraded',
        errCode: textRes.errCode ?? null,
        traceId: textRes.traceId,
        diagnosis: textRes.diagnosis?.userHint ?? textRes.message,
        summary: `总结与海报已生成并保存在后台，但发送到 QQ 失败：${textRes.diagnosis?.title ?? textRes.message}`,
      },
    };
  }

  // Upload and send PNG poster
  const uploadRes = await client.callGracefully(() =>
    client.uploadGroupMedia(params.groupOpenid, {
      file_type: 1,
      file_data: pngBuffer.toString('base64'),
      srv_send_msg: false,
      filename: posterFilename,
    }),
  );

  if (!uploadRes.ok || !uploadRes.data) {
    return {
      summary,
      outcome: {
        decision: 'degraded',
        outboundMsgId: textRes.data?.id,
        errCode: uploadRes.errCode ?? null,
        traceId: uploadRes.traceId,
        diagnosis: uploadRes.diagnosis?.userHint ?? uploadRes.message,
        summary: `文字总结已发出，但海报上传失败（已在管理端保留）`,
      },
    };
  }

  ctx.registerMediaUrl?.(uploadRes.data.file_info, savedMedia.url);

  const mediaRes = await client.callGracefully(() =>
    client.sendGroupMessage(params.groupOpenid, {
      msg_type: 7,
      media: { file_info: uploadRes.data!.file_info },
      ...replyPayloadBase,
      ...(params.replyMsgId || params.replyEventId ? { msg_seq: baseSeq + 1 } : {}),
    }),
  );

  if (!mediaRes.ok) {
    return {
      summary,
      outcome: {
        decision: 'degraded',
        outboundMsgId: textRes.data?.id,
        errCode: mediaRes.errCode ?? null,
        traceId: mediaRes.traceId,
        diagnosis: mediaRes.diagnosis?.userHint ?? mediaRes.message,
        summary: `文字总结已发出，但海报消息发送受限（已在管理端保留）`,
      },
    };
  }

  ctx.recordBusinessEvent({
    eventType: 'poster.generated',
    sceneType: 'group',
    sceneId: params.groupOpenid,
    summary: `已上传并发送海报 ${posterFilename}`,
    decision: 'recorded',
    outboundMsgId: mediaRes.data?.id,
    payload: { posterUrl: summary.posterUrl, bytes: pngBuffer.length },
  });

  return {
    summary,
    outcome: {
      decision: 'replied',
      outboundMsgId: mediaRes.data?.id ?? textRes.data?.id,
      traceId: mediaRes.data?.trace_id ?? textRes.data?.trace_id,
      summary: `已回复群聊总结与海报「${summary.title}」`,
    },
  };
}

export const groupSummaryModule: BotModule = {
  id: MODULE_ID,
  name: '群聊日报与总结海报',
  description: '自动归档群内讨论、调用大模型提炼要点并生成可分享 PNG 海报，带群列表、Token 成本与 Prompt 配置后台。',
  version: '0.1.0',
  nav: {
    path: '/modules/group-summary',
    label: '群聊总结与海报',
    icon: 'file-bar-chart-2',
  },
  setup(ctx) {
    return {
      async onEvent(event): Promise<EventHandleOutcome | null> {
        if (event.eventType === 'GROUP_MESSAGE_CREATE') {
          const d = event.data as unknown as GroupMessageEventData;
          if (!d.group_openid || !d.content) return null;
          ctx.storage.insertModuleRecord<BufferedMessage>({
            id: `msg_${d.id}`,
            namespace: MODULE_ID,
            kind: 'message',
            groupOpenid: d.group_openid,
            data: {
              msgId: d.id,
              memberOpenid: d.author?.member_openid ?? 'unknown',
              memberNickname: d.author?.member_nickname ?? d.author?.username ?? '群成员',
              content: d.content.trim(),
              timestamp: d.timestamp || event.receivedAt,
            },
            createdAt: event.receivedAt,
          });
          return {
            decision: 'recorded',
            summary: `已收录群消息：${d.content.trim().slice(0, 40)}`,
          };
        }

        if (event.eventType === 'GROUP_AT_MESSAGE_CREATE') {
          const d = event.data as unknown as GroupMessageEventData;
          const text = (d.content ?? '').trim();
          if (/总结|日报|海报|summary/i.test(text)) {
            const res = await generateGroupSummary(ctx, {
              groupOpenid: d.group_openid,
              trigger: 'at_command',
              replyMsgId: d.id,
              sendToQQ: true,
            });
            return res.outcome;
          }
          return null;
        }

        if (event.eventType === 'INTERACTION_CREATE') {
          const d = event.data as unknown as InteractionEventData;
          const btnData = d.data?.resolved?.button_data ?? '';
          if (!btnData.startsWith('group-summary:')) return null;
          const [, action, groupOpenid] = btnData.split(':');
          const eventId = event.eventId ?? d.id;
          // ACK inline button interaction (type=11/12) so QQ client clears loading spinner
          if (d.id) {
            void ctx.getClient().callGracefully(() => ctx.getClient().replyInteraction(d.id!, 0));
          }
          if (action === 'regenerate' && groupOpenid) {
            const res = await generateGroupSummary(ctx, {
              groupOpenid,
              trigger: 'button',
              replyEventId: eventId,
              sendToQQ: true,
            });
            return res.outcome;
          }
          if (action === 'points' && groupOpenid) {
            const latest = ctx.storage.listModuleRecords<SummaryRecordData>({
              namespace: MODULE_ID,
              kind: 'summary',
              groupOpenid,
              limit: 1,
            })[0]?.data;
            const text = latest
              ? `【${latest.title}】\n${latest.highlights.map((h, i) => `${i + 1}. ${h}`).join('\n')}`
              : '当前还没有生成过总结，@我发送「总结」试试看。';
            const client = ctx.getClient();
            const sendRes = await client.callGracefully(() =>
              client.sendGroupMessage(groupOpenid, {
                msg_type: 0,
                content: text,
                event_id: eventId,
                msg_seq: 1,
              }),
            );
            return sendRes.ok
              ? { decision: 'replied', outboundMsgId: sendRes.data?.id, summary: '响应按钮：已发送文字要点' }
              : {
                  decision: 'degraded',
                  errCode: sendRes.errCode ?? null,
                  diagnosis: sendRes.diagnosis?.userHint,
                  summary: '响应按钮发送失败',
                };
          }
        }

        return null;
      },

      schedules: [
        {
          id: 'daily-summary',
          intervalMs: 60 * 1000,
          description: '定时生成并推送群聊日报海报',
          async run(opts) {
            const groups = ctx.storage.listGroups().filter((g) => g.active);
            const nowDt = new Date(ctx.now());
            const bjParts = new Intl.DateTimeFormat('en-GB', {
              timeZone: 'Asia/Shanghai',
              year: 'numeric',
              month: '2-digit',
              day: '2-digit',
              hour: '2-digit',
              minute: '2-digit',
              hour12: false,
            }).formatToParts(nowDt);
            const getPart = (t: string) => bjParts.find((p) => p.type === t)?.value ?? '00';
            const todayKey = `${getPart('year')}-${getPart('month')}-${getPart('day')}`;
            const currentHm = `${getPart('hour')}:${getPart('minute')}`;

            for (const g of groups) {
              const sch = readGroupSchedule(ctx, g.groupOpenid);
              if (!sch.scheduleEnabled) continue;
              if (!opts?.manual) {
                if (sch.scheduleTime && sch.scheduleTime !== currentHm) continue;
                const lastRunDate = ctx.storage.getModuleKv<string>(MODULE_ID, `last_auto_run:${g.groupOpenid}`);
                if (lastRunDate === todayKey) continue;
                ctx.storage.setModuleKv(MODULE_ID, `last_auto_run:${g.groupOpenid}`, todayKey);
              }
              const res = await generateGroupSummary(ctx, {
                groupOpenid: g.groupOpenid,
                trigger: 'schedule',
                sendToQQ: true,
              });
              ctx.recordBusinessEvent({
                eventType: 'schedule.daily_summary',
                sceneType: 'group',
                sceneId: g.groupOpenid,
                summary: res.outcome.summary ?? `定时汇总完成`,
                decision: res.outcome.decision,
                errCode: res.outcome.errCode ?? null,
                traceId: res.outcome.traceId,
                diagnosis: res.outcome.diagnosis,
              });
            }
          },
        },
      ],

      routes: [
        {
          method: 'GET',
          path: '/overview',
          handler() {
            const summaries = ctx.storage.listModuleRecords<SummaryRecordData>({
              namespace: MODULE_ID,
              kind: 'summary',
              limit: 500,
            });
            const groups = ctx.storage.listGroups();
            const totalTokens = summaries.reduce((acc, s) => acc + (s.data.totalTokens ?? 0), 0);
            return {
              body: {
                groupCount: groups.length,
                summaryCount: summaries.length,
                posterCount: summaries.filter((s) => Boolean(s.data.posterUrl)).length,
                totalTokens,
              },
            };
          },
        },
        {
          method: 'GET',
          path: '/groups',
          handler() {
            const groups = ctx.storage.listGroups().map((g) => {
              const sch = readGroupSchedule(ctx, g.groupOpenid);
              const bufferedMessages = ctx.storage.countModuleRecords({
                namespace: MODULE_ID,
                kind: 'message',
                groupOpenid: g.groupOpenid,
              });
              const summaryCount = ctx.storage.countModuleRecords({
                namespace: MODULE_ID,
                kind: 'summary',
                groupOpenid: g.groupOpenid,
              });
              return {
                groupOpenid: g.groupOpenid,
                name: g.name,
                active: g.active,
                recvScope: g.recvScope,
                proactiveEnabled: g.proactiveEnabled,
                bufferedMessages,
                summaryCount,
                scheduleEnabled: sch.scheduleEnabled,
                scheduleTime: sch.scheduleTime,
              };
            });
            return { body: { items: groups } };
          },
        },
        {
          method: 'PUT',
          path: '/groups/:groupOpenid',
          handler(req) {
            const groupOpenid = req.params.groupOpenid;
            const body = (req.body ?? {}) as Partial<GroupScheduleSetting>;
            const prev = readGroupSchedule(ctx, groupOpenid);
            const next: GroupScheduleSetting = {
              scheduleEnabled: body.scheduleEnabled ?? prev.scheduleEnabled,
              scheduleTime: body.scheduleTime ?? prev.scheduleTime,
            };
            ctx.storage.setModuleKv(MODULE_ID, `group_cfg:${groupOpenid}`, next);
            return { body: { ok: true, groupOpenid, ...next } };
          },
        },
        {
          method: 'GET',
          path: '/summaries',
          handler(req) {
            const groupOpenid = req.query.get('groupOpenid') ?? undefined;
            const records = ctx.storage.listModuleRecords<SummaryRecordData>({
              namespace: MODULE_ID,
              kind: 'summary',
              groupOpenid,
              limit: 100,
            });
            return { body: { items: records.map((r) => r.data) } };
          },
        },
        {
          method: 'GET',
          path: '/config',
          handler() {
            const cfg = readConfig(ctx);
            const secret = ctx.secrets.listMaskedSecrets([SECRET_KEY_LLM])[0];
            return {
              body: {
                ...cfg,
                apiKeyConfigured: secret?.configured ?? false,
                apiKeyMasked: secret?.masked ?? '',
              },
            };
          },
        },
        {
          method: 'PUT',
          path: '/config',
          handler(req) {
            const body = (req.body ?? {}) as Partial<GroupSummaryConfig> & { apiKey?: string };
            const prev = readConfig(ctx);
            const next: GroupSummaryConfig = {
              systemPrompt: typeof body.systemPrompt === 'string' ? body.systemPrompt : prev.systemPrompt,
              model: typeof body.model === 'string' ? body.model : prev.model,
              apiBaseUrl: typeof body.apiBaseUrl === 'string' ? body.apiBaseUrl : prev.apiBaseUrl,
              posterTitlePrefix:
                typeof body.posterTitlePrefix === 'string' ? body.posterTitlePrefix : prev.posterTitlePrefix,
              maxMessagesPerSummary:
                typeof body.maxMessagesPerSummary === 'number'
                  ? body.maxMessagesPerSummary
                  : prev.maxMessagesPerSummary,
            };
            ctx.storage.setModuleKv(MODULE_ID, 'config', next);
            if (typeof body.apiKey === 'string' && body.apiKey.trim().length > 0) {
              ctx.secrets.setSecret(SECRET_KEY_LLM, body.apiKey.trim());
            }
            const secret = ctx.secrets.listMaskedSecrets([SECRET_KEY_LLM])[0];
            return {
              body: {
                ok: true,
                ...next,
                apiKeyConfigured: secret?.configured ?? false,
                apiKeyMasked: secret?.masked ?? '',
              },
            };
          },
        },
        {
          method: 'POST',
          path: '/trigger',
          async handler(req) {
            const body = (req.body ?? {}) as { groupOpenid?: string; sendToQQ?: boolean };
            if (!body.groupOpenid) {
              return { status: 400, body: { error: '请指定 groupOpenid' } };
            }
            const res = await generateGroupSummary(ctx, {
              groupOpenid: body.groupOpenid,
              trigger: 'manual',
              sendToQQ: body.sendToQQ ?? false,
            });
            return { body: { ok: true, summary: res.summary, outcome: res.outcome } };
          },
        },
      ],

      getStatusSummary() {
        const secret = ctx.secrets.getSecret(SECRET_KEY_LLM);
        return {
          llmConfigured: Boolean(secret),
        };
      },

      e2eSuite: createGroupSummaryE2ESuite(),
    };
  },
};

export default groupSummaryModule;
