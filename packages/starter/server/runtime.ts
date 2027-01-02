import path from 'node:path';
import {
  EventDeduplicator,
  HeadlessSimulator,
  InboundMessageType,
  isNudgeMessage,
  parseNudgeEvent,
  QQBotClient,
  WebhookTransport,
  WebSocketTransport,
  type GatewayPayload,
  type QQBotTransport,
  type QQBotTransportMode,
} from '@qqbot/sdk';
import { MockLlmProvider, OpenAiCompatibleLlmProvider } from './llm.js';
import { ObservabilityService } from './observability.js';
import { createResvgPosterRenderer } from './poster.js';
import { discoverSystemPluginMetas } from './plugin-loader.js';
import { createScopedSecretStore, FileSecretStore } from './secrets.js';
import { LocalMediaStore } from './storage/media.js';
import { normalizeIsoTimestamp, SqliteStorageAdapter } from './storage/sqlite.js';
import type {
  AfterSendContext,
  BotModule,
  BuiltinSystemPluginId,
  FailedPluginInfo,
  IncomingBotEvent,
  LlmProvider,
  MediaStore,
  ModuleRegistrationResult,
  ModuleRoute,
  ModuleSchedule,
  MountedModuleInfo,
  PluginServiceRegistry,
  PosterRenderer,
  RuntimeConfig,
  RuntimeStatus,
  ScheduleInfo,
  SecretStore,
  StorageAdapter,
  SystemPluginInfo,
} from './types.js';

function createServiceRegistry(): PluginServiceRegistry {
  const services = new Map<string, unknown>();
  return {
    register(name: string, service: unknown): void {
      if (!name.trim()) return;
      services.set(name.trim(), service);
    },
    get<T = unknown>(name: string): T | undefined {
      return services.get(name.trim()) as T | undefined;
    },
    has(name: string): boolean {
      return services.has(name.trim());
    },
    list(): string[] {
      return Array.from(services.keys()).sort();
    },
  };
}

export interface BotRuntimeOptions {
  storage?: StorageAdapter;
  dbPath?: string;
  media?: MediaStore;
  mediaDir?: string;
  secrets?: SecretStore;
  secretsPath?: string;
  llm?: LlmProvider;
  poster?: PosterRenderer;
  config?: Partial<RuntimeConfig>;
  modules?: BotModule[];
  systemPlugins?: Array<Omit<SystemPluginInfo, 'enabled'>>;
  failedPlugins?: FailedPluginInfo[];
  useSimulator?: boolean;
}

const DEFAULT_CONFIG: RuntimeConfig = {
  appId: '',
  transportMode: 'mock',
  apiBaseUrl: 'https://api.bot.qq.com',
  webhookPath: '/webhook/qqbot',
  llmBaseUrl: 'https://api.deepseek.com/v1',
  llmModel: 'deepseek-chat',
};

export class BotRuntime {
  public readonly storage: StorageAdapter;
  public readonly media: MediaStore;
  public readonly secrets: SecretStore;
  public readonly llm: LlmProvider;
  public readonly poster: PosterRenderer;
  public readonly observability: ObservabilityService;
  public readonly simulator: HeadlessSimulator;

  private config: RuntimeConfig;
  private client: QQBotClient;
  private transport: QQBotTransport;
  private modules: BotModule[] = [];
  private systemPlugins: Array<Omit<SystemPluginInfo, 'enabled'>> = [];
  private failedPlugins: FailedPluginInfo[] = [];
  private registrations = new Map<string, ModuleRegistrationResult>();
  private runtimeLoadErrors = new Map<string, string>();
  private readonly serviceRegistry = createServiceRegistry();
  private scheduleTimers: NodeJS.Timeout[] = [];
  private scheduleLastRun = new Map<string, string>();
  private mediaFileInfoUrlMap = new Map<string, string>();
  private activeModuleContextId: string | null = null;
  private startedAtMs = Date.now();
  private started = false;
  private readonly eventDeduper = new EventDeduplicator({ ttlMs: 5 * 60 * 1000 });

  public registerMediaFileInfoUrl(fileInfo: string, url: string): void {
    if (!fileInfo || !url) return;
    this.mediaFileInfoUrlMap.set(fileInfo, url);
    if (this.mediaFileInfoUrlMap.size > 300) {
      const first = this.mediaFileInfoUrlMap.keys().next().value;
      if (first) this.mediaFileInfoUrlMap.delete(first);
    }
  }

  constructor(options: BotRuntimeOptions = {}) {
    const starterRoot = path.resolve(import.meta.dirname, '../..');
    const defaultLocalDir = process.env.LOCAL_DIR
      ? path.resolve(process.env.LOCAL_DIR)
      : path.join(starterRoot, 'local');
    this.storage = options.storage ?? new SqliteStorageAdapter(options.dbPath ?? process.env.DB_PATH ?? path.join(defaultLocalDir, 'qqbot.db'));
    this.media = options.media ?? new LocalMediaStore(options.mediaDir ?? process.env.MEDIA_DIR ?? path.join(defaultLocalDir, 'media'));
    this.secrets = options.secrets ?? new FileSecretStore(options.secretsPath ?? process.env.SECRETS_PATH ?? path.join(defaultLocalDir, 'secrets.json'));
    this.simulator = new HeadlessSimulator();
    this.llm = options.llm ?? (options.useSimulator ? new MockLlmProvider() : new OpenAiCompatibleLlmProvider());
    this.poster = options.poster ?? createResvgPosterRenderer();
    this.observability = new ObservabilityService(this.storage, () =>
      this.config.transportMode === 'mock' ? this.simulator.clock.now() : Date.now(),
    );

    const savedConfig = this.storage.getModuleKv<Partial<RuntimeConfig>>('core', 'runtime_config');
    const envMode = process.env.BOT_TRANSPORT as QQBotTransportMode | undefined;
    this.config = {
      ...DEFAULT_CONFIG,
      ...(savedConfig ?? {}),
      ...(options.config ?? {}),
      appId: options.config?.appId ?? process.env.QQBOT_APP_ID ?? savedConfig?.appId ?? '',
      transportMode:
        options.useSimulator
          ? 'mock'
          : (options.config?.transportMode ?? envMode ?? savedConfig?.transportMode ?? 'mock'),
    };

    const { client, transport } = this.buildClientAndTransport();
    this.client = client;
    this.transport = transport;

    if (options.modules) {
      this.modules = [...options.modules].sort(
        (a, b) => (a.priority ?? 100) - (b.priority ?? 100) || a.id.localeCompare(b.id),
      );
    }
    if (options.failedPlugins) {
      this.failedPlugins = [...options.failedPlugins];
    }
    this.systemPlugins = options.systemPlugins
      ? [...options.systemPlugins]
      : discoverSystemPluginMetas();
  }

  public getConfig(): RuntimeConfig {
    return { ...this.config };
  }

  public getClient(): QQBotClient {
    return this.client;
  }

  public getTransport(): QQBotTransport {
    return this.transport;
  }

  public getWebhookTransport(): WebhookTransport | null {
    return this.transport instanceof WebhookTransport ? this.transport : null;
  }

  public isModuleEnabled(moduleId: string): boolean {
    if (this.systemPlugins.some((p) => p.id === moduleId)) {
      const saved =
        this.storage.getModuleKv<Record<string, boolean>>('core', 'system_plugin_states') ?? {};
      return saved[moduleId] === undefined ? true : Boolean(saved[moduleId]);
    }
    const val = this.storage.getModuleKv<boolean>('core', `module_enabled:${moduleId}`);
    return val === null ? true : Boolean(val);
  }

  public setModuleEnabled(moduleId: string, enabled: boolean): MountedModuleInfo | null {
    const mod = this.modules.find((m) => m.id === moduleId);
    if (!mod) return null;
    if ((mod.kind ?? mod.manifest?.kind ?? 'feature') === 'system') {
      return null;
    }
    this.storage.setModuleKv('core', `module_enabled:${moduleId}`, Boolean(enabled));
    return this.getMountedModules().find((m) => m.id === moduleId) ?? null;
  }

  public getMountedModules(): MountedModuleInfo[] {
    const loaded: MountedModuleInfo[] = this.modules
      .filter((m) => (m.kind ?? m.manifest?.kind ?? 'feature') !== 'system')
      .map((m) => {
        const reg = this.registrations.get(m.id);
        const loadError = this.runtimeLoadErrors.get(m.id);
        return {
          id: m.id,
          name: m.name,
          description: m.description,
          version: m.version,
          kind: m.kind ?? m.manifest?.kind ?? 'feature',
          source: m.source ?? 'local',
          loadState: loadError ? 'error' : 'loaded',
          loadError,
          ejected: Boolean(m.ejected),
          enabled: loadError ? false : this.isModuleEnabled(m.id),
          scheduleCount: reg?.schedules?.length ?? 0,
          routeCount: reg?.routes?.length ?? 0,
          capabilities: m.manifest?.capabilities
            ? {
                required: m.manifest.capabilities.required ?? [],
                optional: m.manifest.capabilities.optional ?? [],
              }
            : undefined,
          permissions: m.manifest?.permissions,
          secrets: m.manifest?.secrets,
          nav: m.nav,
        };
      });

    const failed: MountedModuleInfo[] = this.failedPlugins.map((f) => ({
      id: f.id,
      name: f.name,
      description: f.description || '插件加载失败',
      version: f.version,
      kind: f.kind,
      source: f.source,
      loadState: 'error',
      loadError: f.error,
      enabled: false,
      scheduleCount: 0,
      routeCount: 0,
      nav: { path: `/plugins/${f.id}`, label: f.name, icon: 'Puzzle' },
    }));

    return [...loaded, ...failed];
  }

  public listSystemPlugins(): SystemPluginInfo[] {
    const saved =
      this.storage.getModuleKv<Partial<Record<BuiltinSystemPluginId, boolean>>>(
        'core',
        'system_plugin_states',
      ) ?? {};
    return this.systemPlugins.map((meta) => ({
      ...meta,
      enabled: saved[meta.id] === undefined ? true : Boolean(saved[meta.id]),
    }));
  }

  public setSystemPluginEnabled(id: string, enabled: boolean): SystemPluginInfo | null {
    const target = this.systemPlugins.find((p) => p.id === id);
    if (!target) return null;
    const saved =
      this.storage.getModuleKv<Record<string, boolean>>('core', 'system_plugin_states') ?? {};
    saved[id] = Boolean(enabled);
    this.storage.setModuleKv('core', 'system_plugin_states', saved);
    return {
      ...target,
      enabled: Boolean(enabled),
    };
  }

  public getServiceRegistry(): PluginServiceRegistry {
    return this.serviceRegistry;
  }

  public listAllSchedules(): ScheduleInfo[] {
    const list: ScheduleInfo[] = [];
    for (const m of this.modules) {
      const enabled = this.isModuleEnabled(m.id);
      const schedules = this.getModuleSchedules(m.id);
      for (const sch of schedules) {
        list.push({
          moduleId: m.id,
          moduleName: m.name,
          id: sch.id,
          description: sch.description,
          intervalMs: sch.intervalMs,
          enabled,
          lastRunAt: this.scheduleLastRun.get(`${m.id}:${sch.id}`) ?? null,
        });
      }
    }
    return list;
  }

  public getModuleRoutes(moduleId: string): ModuleRoute[] {
    if (!this.isModuleEnabled(moduleId) || this.runtimeLoadErrors.has(moduleId)) return [];
    return this.registrations.get(moduleId)?.routes ?? [];
  }

  public getModuleSchedules(moduleId: string): ModuleSchedule[] {
    return this.registrations.get(moduleId)?.schedules ?? [];
  }

  public getModuleE2ESuites() {
    return this.modules.map((m) => ({
      moduleId: m.id,
      moduleName: m.name,
      cases: this.registrations.get(m.id)?.e2eSuite ?? [],
    }));
  }

  public async triggerSchedule(moduleId: string, scheduleId: string): Promise<void> {
    if (!this.isModuleEnabled(moduleId) || this.runtimeLoadErrors.has(moduleId)) {
      throw new Error(`Module ${moduleId} is disabled or failed to load`);
    }
    const schedules = this.getModuleSchedules(moduleId);
    const target = schedules.find((s) => s.id === scheduleId);
    if (!target) {
      throw new Error(`Schedule ${moduleId}:${scheduleId} not found`);
    }
    await Promise.resolve(target.run({ manual: true }));
    this.scheduleLastRun.set(`${moduleId}:${scheduleId}`, new Date().toISOString());
  }

  public getStatus(): RuntimeStatus {
    const counts = this.storage.countEvents();
    const groups = this.storage.listGroups().filter((g) => g.active);
    const secret =
      this.secrets.getSecret('qqbot_app_secret') ??
      process.env.QQBOT_SECRET_QQBOT_APP_SECRET ??
      process.env.QQBOT_APP_SECRET;
    let anyPluginLlmConfigured = false;
    for (const [moduleId, reg] of this.registrations.entries()) {
      if (!reg.getStatusSummary || !this.isModuleEnabled(moduleId)) continue;
      try {
        const res = reg.getStatusSummary();
        if (res && typeof res === 'object' && !('then' in res)) {
          if ((res as Record<string, unknown>).llmConfigured === true) {
            anyPluginLlmConfigured = true;
          }
        }
      } catch {
        // isolate faulty plugin status hook
      }
    }
    return {
      mode: this.config.transportMode,
      connected: this.transport.isConnected(),
      appIdConfigured: Boolean(this.config.appId),
      appSecretConfigured: Boolean(secret),
      storageDriver: this.storage.driver,
      mediaDriver: this.media.driver,
      llmMode: !this.llm.isMock && anyPluginLlmConfigured ? 'live' : 'mock',
      activeGroups: groups.length,
      totalEvents: counts.total,
      startedAt: new Date(this.startedAtMs).toISOString(),
      uptimeSec: Math.max(0, Math.floor((Date.now() - this.startedAtMs) / 1000)),
      mountedModules: this.getMountedModules(),
    };
  }

  public getDiagnostics() {
    const runtime = this.getStatus();
    const secretInfo = this.secrets.listMaskedSecrets(['qqbot_app_secret'])[0];
    const groups = this.storage.listGroups();
    const schedules = this.listAllSchedules();
    const eventCounts = this.storage.countEvents();
    const failed = this.storage.listEvents({ decision: 'failed', limit: 20 });
    const degraded = this.storage.listEvents({ decision: 'degraded', limit: 20 });
    const projectEvent = (e: ReturnType<StorageAdapter['listEvents']>[number]) => ({
      id: e.id,
      receivedAt: e.receivedAt,
      category: e.category,
      eventType: e.eventType,
      sceneType: e.sceneType,
      sceneId: e.sceneId,
      matchedModule: e.matchedModule,
      decision: e.decision,
      errCode: e.errCode,
      traceId: e.traceId,
      summary: e.summary,
      diagnosis: e.diagnosis,
      latencyMs: e.latencyMs,
    });

    const recentIssues = [...failed, ...degraded]
      .sort((a, b) => Date.parse(b.receivedAt) - Date.parse(a.receivedAt))
      .slice(0, 20)
      .map(projectEvent);
    const recentEvents = this.storage.listEvents({ limit: 15 }).map(projectEvent);

    const autoHints: string[] = [];
    if (runtime.mode === 'mock') {
      autoHints.push('当前运行在本地模拟模式（Mock），不会接收真实 QQ 消息；如需连真 QQ，请优先运行 npm run login:chat 扫码绑定（或在管理端设置扫码）。');
    }
    if (runtime.mode !== 'mock' && (!runtime.appIdConfigured || !runtime.appSecretConfigured)) {
      autoHints.push('AppID 或 AppSecret 尚未配置，请优先运行 npm run login:chat 在对话里扫码绑定（备用：管理端设置或 npm run login）。');
    }
    if (runtime.mode === 'websocket' && !runtime.connected) {
      autoHints.push('WebSocket 当前未连接，请检查最近 ws.* 事件中是否出现 4004（密钥失效/重置）、4914/4915（下线或封禁）或网络断连。');
    }
    const disabledModules = runtime.mountedModules.filter((m) => !m.enabled);
    if (disabledModules.length > 0) {
      autoHints.push(`以下模块当前已停用：${disabledModules.map((m) => m.name).join('、')}`);
    }
    const issueCodes = new Set(recentIssues.map((i) => i.errCode).filter((c): c is number => typeof c === 'number'));
    if (issueCodes.has(40034105)) {
      autoHints.push('检测到群主动发言被拦截（40034105），请引导群主在手机 QQ 群机器人资料卡打开「机器人主动在群聊内发言」。');
    }
    if (issueCodes.has(40034005)) {
      autoHints.push('检测到被动回复超过 60 分钟窗口（40034005），需用户重新触发或开启主动发言。');
    }
    if (issueCodes.has(40011027)) {
      autoHints.push('检测到访问凭证失效（40011027），若持续出现请检查 AppSecret 是否被二次查看重置。');
    }
    const atOnlyGroups = groups.filter((g) => g.active && g.recvScope === 'at_only');
    if (atOnlyGroups.length > 0) {
      autoHints.push(`有 ${atOnlyGroups.length} 个群当前仅接收 @机器人 消息，如需读全量群聊，请在手机 QQ 群机器人资料卡打开「获取群内全部消息」。`);
    }

    const formatBeijingTime = (iso: string) => {
      const ms = Date.parse(iso);
      if (!Number.isFinite(ms)) return iso;
      return new Date(ms).toLocaleString('zh-CN', {
        timeZone: 'Asia/Shanghai',
        hour12: false,
      });
    };

    const seenKeys = new Set<string>();
    const sampleIssues = recentIssues.filter((item) => {
      const key = `${item.errCode ?? ''}|${item.traceId ?? ''}|${item.eventType}`;
      if (seenKeys.has(key)) return false;
      seenKeys.add(key);
      return true;
    }).slice(0, 3);

    const ticketLines: string[] = [
      '【QQBot 平台问题反馈】',
      `机器人 AppID：${this.config.appId || '（未配置）'}`,
      `接入模式：${runtime.mode}`,
      `运行环境：Node ${process.version}`,
    ];
    if (sampleIssues.length > 0) {
      ticketLines.push('异常记录（已脱敏，不含任何密钥或消息正文）：');
      sampleIssues.forEach((item, idx) => {
        ticketLines.push(
          `${idx + 1}. 时间：${formatBeijingTime(item.receivedAt)}（北京时间） / ${item.receivedAt}`,
          `   事件/接口：${item.eventType} | 场景：${item.sceneType ?? '-'}${item.sceneId ? ` (${item.sceneId})` : ''}`,
          `   错误码：${item.errCode ?? '-'} | trace_id：${item.traceId ?? '-'}`,
          `   现象摘要：${item.summary}`,
        );
      });
    } else {
      ticketLines.push(
        `反馈时间：${formatBeijingTime(new Date().toISOString())}（北京时间）`,
        '异常记录：暂未捕获到 failed/degraded 事件，请补充现象与大概发生时间。',
      );
    }

    return {
      generatedAt: new Date().toISOString(),
      runtime,
      credentials: {
        appId: this.config.appId,
        appSecretConfigured: secretInfo?.configured ?? Boolean(process.env.QQBOT_APP_SECRET),
        appSecretMasked: secretInfo?.masked ?? (process.env.QQBOT_APP_SECRET ? '••••••（环境变量）' : ''),
      },
      websocket: this.transport instanceof WebSocketTransport ? this.transport.getConnectionState() : null,
      schedules,
      groups,
      eventCounts,
      recentIssues,
      recentEvents,
      autoHints,
      supportEscalation: {
        assistantName: 'QQ机器人开放平台小助手',
        assistantUin: '3889000008',
        assistantUrl: 'https://bot.q.qq.com/s/uckE84ipNe',
        readyToCopyText: ticketLines.join('\n'),
      },
    };
  }

  public registerModule(mod: BotModule): void {
    this.modules.push(mod);
  }

  private buildClientAndTransport(): { client: QQBotClient; transport: QQBotTransport } {
    const appSecret =
      this.secrets.getSecret('qqbot_app_secret') ?? process.env.QQBOT_APP_SECRET ?? 'mock_secret_placeholder';
    const appId = this.config.appId || 'mock_app_id';

    const onMessageSent = (rec: {
      sceneType: 'group' | 'c2c';
      sceneId: string;
      msgType: number;
      content?: string;
      markdown?: string;
      mediaFileInfo?: string;
      buttons?: string[];
      msgId?: string;
      timestamp: string;
    }) => {
      const mediaUrl = rec.mediaFileInfo ? this.mediaFileInfoUrlMap.get(rec.mediaFileInfo) : undefined;
      const textContent = rec.content ?? rec.markdown ?? (rec.msgType === 7 ? '（发送了图片/海报）' : '（富媒体消息）');
      const createdAt = normalizeIsoTimestamp(rec.timestamp);
      const moduleId = this.activeModuleContextId ?? undefined;
      this.storage.insertMessage({
        id: rec.msgId || `out_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        sceneType: rec.sceneType,
        sceneId: rec.sceneId,
        direction: 'outbound',
        senderRole: 'bot',
        senderId: appId,
        senderName: 'QQBot 助手',
        isAtBot: false,
        msgType: rec.msgType,
        content: textContent,
        mediaUrl,
        buttons: rec.buttons,
        moduleId,
        createdAt,
      });

      const afterCtx: AfterSendContext = {
        sceneType: rec.sceneType,
        sceneId: rec.sceneId,
        msgType: rec.msgType,
        content: textContent,
        outboundMsgId: rec.msgId,
        moduleId,
        createdAt,
      };
      for (const [mId, reg] of this.registrations.entries()) {
        if (!reg.afterSend || !this.isModuleEnabled(mId)) continue;
        try {
          const maybePromise = reg.afterSend(afterCtx);
          if (maybePromise && typeof maybePromise.then === 'function') {
            void maybePromise.catch((err) => {
              this.observability.record({
                category: 'business',
                eventType: 'plugin.error',
                sceneType: 'system',
                matchedModule: mId,
                summary: `插件 ${mId} afterSend 异常`,
                decision: 'failed',
                diagnosis: err instanceof Error ? err.message : String(err),
              });
            });
          }
        } catch (err) {
          this.observability.record({
            category: 'business',
            eventType: 'plugin.error',
            sceneType: 'system',
            matchedModule: mId,
            summary: `插件 ${mId} afterSend 异常`,
            decision: 'failed',
            diagnosis: err instanceof Error ? err.message : String(err),
          });
        }
      }
    };

    if (this.config.transportMode === 'mock') {
      const client = new QQBotClient({
        appId,
        clientSecret: appSecret,
        apiBaseUrl: this.config.apiBaseUrl,
        fetchImpl: this.simulator.createFetchImpl(),
        maxRetries: 1,
        retryBaseDelayMs: 5,
        now: () => this.simulator.clock.now(),
        onMessageSent,
      });
      return { client, transport: this.simulator.transport };
    }

    const client = new QQBotClient({
      appId,
      clientSecret: appSecret,
      apiBaseUrl: this.config.apiBaseUrl,
      onMessageSent,
    });

    if (this.config.transportMode === 'webhook') {
      return {
        client,
        transport: new WebhookTransport({
          clientSecret: appSecret,
          verifySignature: true,
        }),
      };
    }

    const sessionKey = `ws_session:${appId}`;
    return {
      client,
      transport: new WebSocketTransport({
        client,
        sessionPersistence: {
          load: () => {
            const snap = this.storage.getModuleKv<{ sessionId: string; lastSeq: number | null }>('core', sessionKey);
            return snap ?? null;
          },
          save: (snap) => {
            this.storage.setModuleKv('core', sessionKey, snap);
          },
          clear: () => {
            this.storage.setModuleKv('core', sessionKey, null);
          },
        },
        onReady: (d) => {
          this.observability.record({
            category: 'business',
            eventType: 'ws.ready',
            sceneType: 'system',
            summary: `WebSocket 已就绪（session=${String(d.session_id ?? '').slice(0, 10) || 'ok'}）`,
            decision: 'recorded',
          });
        },
        onResumed: () => {
          this.observability.record({
            category: 'business',
            eventType: 'ws.resumed',
            sceneType: 'system',
            summary: 'WebSocket 断线重连成功（已 Resume 补齐漏消息）',
            decision: 'recorded',
          });
        },
        onDisconnected: (ev) => {
          this.observability.record({
            category: 'business',
            eventType: ev.fatal ? 'ws.fatal_close' : 'ws.disconnected',
            sceneType: 'system',
            summary: `WebSocket 断开 (${ev.code}): ${ev.reason}`,
            decision: ev.fatal ? 'failed' : 'degraded',
            diagnosis: ev.fatal
              ? '检测到致命关闭码（如机器人下线、仅限沙箱或被封禁），已停止自动重连，请前往 QQ 开放平台检查状态。'
              : ev.willReconnect
                ? '系统将自动重连并尝试 Resume 恢复会话。'
                : '未继续重连。',
          });
        },
        onError: (err) => {
          this.observability.record({
            category: 'business',
            eventType: 'ws.error',
            sceneType: 'system',
            summary: `WebSocket 异常：${err.message}`,
            decision: 'failed',
            diagnosis: err.message,
          });
        },
      }),
    };
  }

  public async syncUserProfile(userOpenid: string): Promise<void> {
    const res = await this.client.callGracefully(() => this.client.getUserInfo(userOpenid));
    if (res.ok && res.data) {
      this.storage.upsertUser({
        userOpenid,
        nickname: res.data.username ?? res.data.nickname,
        avatar: res.data.avatar,
        syncedAt: new Date().toISOString(),
      });
    }
  }

  public async syncGroupAll(groupOpenid: string): Promise<void> {
    const nowIso = new Date().toISOString();
    const infoRes = await this.client.callGracefully(() => this.client.getGroupInfo(groupOpenid));
    if (infoRes.ok && infoRes.data) {
      this.storage.upsertGroup({
        groupOpenid,
        name: infoRes.data.group_name,
        lastActiveAt: nowIso,
      });
    }
    const stateRes = await this.client.callGracefully(() => this.client.getGroupBotState(groupOpenid));
    if (stateRes.ok && stateRes.data) {
      const rawScope = stateRes.data.recv_msg_setting ?? stateRes.data.recv_scope;
      const rawProactive = stateRes.data.allow_proactive_msg ?? stateRes.data.proactive_msg_enabled;
      const perms = stateRes.data.admin_permissions;
      let normalizedPerms: { remove_member: boolean; recall_others_message: boolean; at_all_members: boolean } | undefined;
      if (Array.isArray(perms)) {
        normalizedPerms = {
          remove_member: Boolean(perms.find((p) => p.permission === 'remove_member')?.group_authorized),
          recall_others_message: Boolean(perms.find((p) => p.permission === 'recall_others_message')?.group_authorized),
          at_all_members: Boolean(perms.find((p) => p.permission === 'at_all_members')?.group_authorized),
        };
      } else if (perms && typeof perms === 'object') {
        normalizedPerms = perms;
      }
      this.storage.upsertGroup({
        groupOpenid,
        recvScope: rawScope === 'all' || rawScope === 1 ? 'all' : 'at_only',
        proactiveEnabled: Boolean(rawProactive),
        adminPermissions: normalizedPerms,
      });
    }
    const memRes = await this.client.callGracefully(() => this.client.getGroupMembers(groupOpenid));
    if (memRes.ok && memRes.data?.members) {
      for (const m of memRes.data.members) {
        this.storage.upsertGroupMember({
          groupOpenid,
          memberOpenid: m.member_openid,
          nickname: m.username ?? m.member_nickname,
          avatar: m.avatar,
          role: m.member_role ?? m.role ?? 'member',
          active: true,
          syncedAt: nowIso,
        });
      }
    }
  }

  private scheduleAsyncSync(fn: () => Promise<void>): void {
    void fn().catch(() => {
      // Graceful non-blocking background sync
    });
  }

  private async handleGatewayPayload(payload: GatewayPayload): Promise<void> {
    if (!payload.t) return;
    const start = Date.now();
    const data = (payload.d ?? {}) as Record<string, unknown>;
    const eventType = payload.t;
    const dedupeId =
      typeof data.id === 'string' && data.id
        ? data.id
        : typeof payload.id === 'string' && payload.id
          ? payload.id
          : '';
    if (
      dedupeId &&
      ['GROUP_AT_MESSAGE_CREATE', 'GROUP_MESSAGE_CREATE', 'C2C_MESSAGE_CREATE', 'INTERACTION_CREATE'].includes(eventType) &&
      this.eventDeduper.hasOrMark(`${eventType}:${dedupeId}`)
    ) {
      return;
    }
    const parsedNudge = parseNudgeEvent(data, eventType);
    const inboundMsgType =
      typeof data.message_type === 'number' && Number.isFinite(data.message_type)
        ? data.message_type
        : InboundMessageType.TEXT;
    const incoming: IncomingBotEvent = {
      eventId: payload.id,
      eventType,
      receivedAt: new Date(this.config.transportMode === 'mock' ? this.simulator.clock.now() : Date.now()).toISOString(),
      data,
      ...(parsedNudge ? { nudge: parsedNudge } : {}),
    };

    // Update group state & basic observability automatically
    this.observability.applyPlatformLifecycle(eventType, data);

    const author = (data.author as Record<string, unknown> | undefined) ?? {};
    const nonEmptyStr = (v: unknown): string | undefined =>
      typeof v === 'string' && v.trim().length > 0 ? v : undefined;
    const dataGroupOpenid = nonEmptyStr(data.group_openid);
    const authorUserOpenid = nonEmptyStr(author.user_openid);
    const dataUserOpenid = nonEmptyStr(data.user_openid);
    const sceneType: 'group' | 'c2c' | 'system' = dataGroupOpenid
      ? 'group'
      : authorUserOpenid || dataUserOpenid || parsedNudge?.scene === 'c2c'
        ? 'c2c'
        : 'system';
    const sceneId =
      dataGroupOpenid ??
      authorUserOpenid ??
      dataUserOpenid ??
      (parsedNudge?.scene === 'c2c' && parsedNudge.from.openid ? parsedNudge.from.openid : undefined);
    const actorName =
      nonEmptyStr(author.member_nickname) ??
      nonEmptyStr(author.username) ??
      nonEmptyStr(author.nickname) ??
      nonEmptyStr(data.op_member_openid) ??
      (parsedNudge?.from.name || undefined);

    const rawContent = typeof data.content === 'string' ? data.content.trim() : '';
    const fallbackNudgeText = parsedNudge
      ? [parsedNudge.from.name, parsedNudge.action, parsedNudge.to.name].filter(Boolean).join('')
      : '';
    const defaultSummary = parsedNudge
      ? `${eventType} [${parsedNudge.action}]: ${(rawContent || fallbackNudgeText || parsedNudge.action).slice(0, 80)}`
      : rawContent
        ? `${eventType}: ${rawContent.slice(0, 80)}`
        : `${eventType}`;

    // Archive inbound messages, users, members, and kick off non-blocking profile sync
    const nowIso = incoming.receivedAt;
    if (eventType === 'FRIEND_ADD' || eventType === 'FRIEND_DEL') {
      const openid = typeof data.openid === 'string' ? data.openid : typeof data.user_openid === 'string' ? data.user_openid : '';
      if (openid) {
        this.storage.upsertUser({
          userOpenid: openid,
          isFriend: eventType === 'FRIEND_ADD',
          lastActiveAt: nowIso,
        });
        this.scheduleAsyncSync(() => this.syncUserProfile(openid));
      }
    } else if (eventType === 'GROUP_ADD_ROBOT') {
      if (typeof data.group_openid === 'string') {
        const gid = data.group_openid;
        this.scheduleAsyncSync(() => this.syncGroupAll(gid));
      }
    } else if (eventType === 'GROUP_MEMBER_ADD' || eventType === 'GROUP_MEMBER_REMOVE') {
      const gid = typeof data.group_openid === 'string' ? data.group_openid : '';
      const mid = typeof data.member_openid === 'string' ? data.member_openid : '';
      if (gid && mid) {
        this.storage.upsertGroupMember({
          groupOpenid: gid,
          memberOpenid: mid,
          active: eventType === 'GROUP_MEMBER_ADD',
          lastActiveAt: nowIso,
        });
      }
    } else if (eventType === 'C2C_MESSAGE_CREATE') {
      const uid = authorUserOpenid ?? (parsedNudge?.from.openid || '');
      if (uid) {
        const existingUser = this.storage.getUser(uid);
        const nick =
          nonEmptyStr(author.username) ??
          nonEmptyStr(author.nickname) ??
          nonEmptyStr(parsedNudge?.from.username) ??
          undefined;
        const avatar = typeof author.avatar === 'string' ? author.avatar : undefined;
        this.storage.upsertUser({
          userOpenid: uid,
          nickname: nick,
          avatar,
          isFriend: true,
          messageCount: (existingUser?.messageCount ?? 0) + 1,
          lastActiveAt: nowIso,
        });
        this.storage.insertMessage({
          id: typeof data.id === 'string' ? data.id : `in_${Date.now()}`,
          sceneType: 'c2c',
          sceneId: uid,
          direction: 'inbound',
          senderRole: 'user',
          senderId: uid,
          senderName: nick ?? existingUser?.nickname ?? `用户 ${uid.slice(-4)}`,
          senderAvatar: avatar ?? existingUser?.avatar,
          isAtBot: true,
          msgType: inboundMsgType,
          content: rawContent || (parsedNudge ? `[${parsedNudge.action}]` : '（非文本消息）'),
          createdAt: nowIso,
        });
        if (!nick || !avatar || !existingUser?.syncedAt) {
          this.scheduleAsyncSync(() => this.syncUserProfile(uid));
        }
      }
    } else if (eventType === 'GROUP_MESSAGE_CREATE' || eventType === 'GROUP_AT_MESSAGE_CREATE') {
      const gid = dataGroupOpenid ?? '';
      const mid = nonEmptyStr(author.member_openid) ?? (parsedNudge?.from.openid || '');
      if (gid && mid) {
        const existingMem = this.storage.listGroupMembers(gid).find((m) => m.memberOpenid === mid);
        const nick =
          nonEmptyStr(author.member_nickname) ??
          nonEmptyStr(author.username) ??
          nonEmptyStr(parsedNudge?.from.memberNickname) ??
          nonEmptyStr(parsedNudge?.from.username) ??
          undefined;
        const avatar = typeof author.avatar === 'string' ? author.avatar : undefined;
        this.storage.upsertGroupMember({
          groupOpenid: gid,
          memberOpenid: mid,
          nickname: nick,
          avatar,
          active: true,
          messageCount: (existingMem?.messageCount ?? 0) + 1,
          lastActiveAt: nowIso,
        });
        this.storage.insertMessage({
          id: typeof data.id === 'string' ? data.id : `in_${Date.now()}`,
          sceneType: 'group',
          sceneId: gid,
          direction: 'inbound',
          senderRole: 'member',
          senderId: mid,
          senderName: nick ?? existingMem?.nickname ?? `成员 ${mid.slice(-4)}`,
          senderAvatar: avatar ?? existingMem?.avatar,
          isAtBot: eventType === 'GROUP_AT_MESSAGE_CREATE' || Boolean(parsedNudge?.isTargetingBot),
          msgType: inboundMsgType,
          content: rawContent || (parsedNudge ? `[${parsedNudge.action}]` : '（非文本消息）'),
          createdAt: nowIso,
        });
      }
    }

    let currentEvent: IncomingBotEvent = incoming;
    let handled = false;

    // 1. Run beforeEvent middleware hooks in ascending priority order
    for (const mod of this.modules) {
      const moduleId = mod.id;
      const reg = this.registrations.get(moduleId);
      if (!reg?.beforeEvent || !this.isModuleEnabled(moduleId)) continue;
      this.activeModuleContextId = moduleId;
      try {
        const res = await reg.beforeEvent(currentEvent);
        if (res?.event) {
          currentEvent = res.event;
        }
        if (res && res.continue === false) {
          handled = true;
          this.observability.record({
            category: 'platform',
            eventType,
            sceneType,
            sceneId,
            actorName,
            summary: res.outcome?.summary ?? `${defaultSummary}（被插件 ${moduleId} 拦截）`,
            matchedModule: moduleId,
            decision: res.outcome?.decision ?? 'ignored',
            outboundMsgId: res.outcome?.outboundMsgId,
            errCode: res.outcome?.errCode ?? null,
            traceId: res.outcome?.traceId,
            latencyMs: Date.now() - start,
            diagnosis: res.outcome?.diagnosis,
            payload: data,
          });
          return;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.observability.record({
          category: 'business',
          eventType: 'plugin.error',
          sceneType,
          sceneId,
          actorName,
          summary: `中间件 ${moduleId} 执行异常：${msg}`,
          matchedModule: moduleId,
          decision: 'failed',
          latencyMs: Date.now() - start,
          diagnosis: `插件 ${moduleId} beforeEvent 异常（已隔离跳过）：${msg}`,
          payload: data,
        });
      } finally {
        this.activeModuleContextId = null;
      }
    }

    // 2. Dispatch to plugin onEvent handlers in ascending priority order
    let replied = false;
    let stopped = false;
    let suppressFallbackHelp = false;
    for (const mod of this.modules) {
      const moduleId = mod.id;
      const reg = this.registrations.get(moduleId);
      if (!reg?.onEvent || !this.isModuleEnabled(moduleId)) continue;
      this.activeModuleContextId = moduleId;
      try {
        const outcome = await reg.onEvent(currentEvent);
        if (outcome) {
          handled = true;
          this.observability.record({
            category: 'platform',
            eventType,
            sceneType,
            sceneId,
            actorName,
            summary: outcome.summary ?? defaultSummary,
            matchedModule: moduleId,
            decision: outcome.decision,
            outboundMsgId: outcome.outboundMsgId,
            errCode: outcome.errCode ?? null,
            traceId: outcome.traceId,
            latencyMs: Date.now() - start,
            diagnosis: outcome.diagnosis,
            payload: data,
          });
          if (outcome.decision === 'replied') {
            replied = true;
          } else if (outcome.decision === 'degraded' || outcome.decision === 'failed') {
            suppressFallbackHelp = true;
          }
          const shouldStop =
            outcome.stopPropagation === true ||
            (outcome.decision === 'replied' && outcome.stopPropagation !== false);
          if (shouldStop) {
            stopped = true;
            break;
          }
        }
      } catch (err) {
        handled = true;
        suppressFallbackHelp = true;
        const msg = err instanceof Error ? err.message : String(err);
        this.observability.record({
          category: 'platform',
          eventType,
          sceneType,
          sceneId,
          actorName,
          summary: `${defaultSummary}（处理异常：${msg}）`,
          matchedModule: moduleId,
          decision: 'failed',
          latencyMs: Date.now() - start,
          diagnosis: `模块 ${moduleId} 处理事件时发生异常：${msg}`,
          payload: data,
        });
      } finally {
        this.activeModuleContextId = null;
      }
    }

    // 3. Core unified fallback help for unmatched direct messages / group @mentions (skip nudge events)
    if (
      !replied &&
      !stopped &&
      !suppressFallbackHelp &&
      !currentEvent.nudge &&
      !isNudgeMessage(currentEvent.data) &&
      (eventType === 'C2C_MESSAGE_CREATE' || eventType === 'GROUP_AT_MESSAGE_CREATE') &&
      (sceneType === 'c2c' || sceneType === 'group') &&
      sceneId
    ) {
      const helpLines: string[] = [];
      for (const mod of this.modules) {
        if (!this.isModuleEnabled(mod.id) || this.runtimeLoadErrors.has(mod.id)) continue;
        const manifest = mod.manifest;
        if (!manifest) continue;
        const declaredCmds = manifest.commands ?? [];
        const matchedCmds = declaredCmds.filter(
          (c) => !c.scope || c.scope === 'all' || c.scope === sceneType,
        );
        if (matchedCmds.length > 0) {
          for (const c of matchedCmds) {
            const ex = c.example ? `（示例：${c.example}）` : '';
            helpLines.push(`• ${c.command}：${c.desc}${ex}`);
            if (helpLines.length >= 10) break;
          }
        } else if (declaredCmds.length === 0 && manifest.helpSummary) {
          helpLines.push(`• ${manifest.helpSummary}`);
        }
        if (helpLines.length >= 10) break;
      }

      if (helpLines.length > 0) {
        const helpText = `我暂时没识别出这条指令，试试下面这些功能：\n${helpLines.join('\n')}`;
        const reply = this.client.createReplySession({
          scope: sceneType,
          targetId: sceneId,
          msgId: typeof currentEvent.data.id === 'string' ? currentEvent.data.id : undefined,
        });
        const res = await this.client.callGracefully(() => reply.text(helpText));
        handled = true;
        this.observability.record({
          category: 'platform',
          eventType,
          sceneType,
          sceneId,
          actorName,
          summary: res.ok ? '内核统一兜底帮助回复' : '内核统一兜底帮助发送失败',
          matchedModule: 'core:help',
          decision: res.ok ? 'replied' : 'degraded',
          outboundMsgId: res.data?.id,
          errCode: res.errCode ?? null,
          traceId: res.traceId,
          latencyMs: Date.now() - start,
          diagnosis: res.diagnosis?.userHint,
          payload: data,
        });
      }
    }

    if (!handled) {
      this.observability.record({
        category: 'platform',
        eventType,
        sceneType,
        sceneId,
        actorName,
        summary: defaultSummary,
        decision: 'ignored',
        latencyMs: Date.now() - start,
        payload: data,
      });
    }
  }

  public async start(options?: { enableRealTimers?: boolean }): Promise<void> {
    if (this.started) return;
    this.started = true;

    for (const mod of this.modules) {
      try {
        const declaredSecrets = mod.manifest?.secrets ?? [];
        const scopedSecrets = createScopedSecretStore(this.secrets, mod.id, declaredSecrets);
        const reg = await mod.setup({
          moduleId: mod.id,
          storage: this.storage,
          media: this.media,
          secrets: scopedSecrets,
          services: this.serviceRegistry,
          llm: this.llm,
          poster: this.poster,
          getClient: () => this.client,
          now: () => (this.config.transportMode === 'mock' ? this.simulator.clock.now() : Date.now()),
          registerMediaUrl: (fileInfo, url) => this.registerMediaFileInfoUrl(fileInfo, url),
          recordBusinessEvent: (params) =>
            this.observability.record({
              ...params,
              category: 'business',
              matchedModule: mod.id,
              decision: params.decision ?? 'recorded',
            }),
        });
        if (reg.provides) {
          for (const [svcName, svcImpl] of Object.entries(reg.provides)) {
            this.serviceRegistry.register(svcName, svcImpl);
          }
        }
        this.registrations.set(mod.id, reg);
        this.runtimeLoadErrors.delete(mod.id);

        if (options?.enableRealTimers && reg.schedules) {
          for (const sch of reg.schedules) {
            if (sch.intervalMs > 0) {
              const timer = setInterval(() => {
                if (!this.isModuleEnabled(mod.id)) return;
                void Promise.resolve(sch.run({ manual: false }))
                  .then(() => {
                    this.scheduleLastRun.set(`${mod.id}:${sch.id}`, new Date().toISOString());
                  })
                  .catch((err) => {
                    this.observability.record({
                      category: 'business',
                      eventType: 'plugin.error',
                      sceneType: 'system',
                      matchedModule: mod.id,
                      summary: `定时任务 ${mod.id}:${sch.id} 执行异常`,
                      decision: 'failed',
                      diagnosis: err instanceof Error ? err.message : String(err),
                    });
                  });
              }, sch.intervalMs);
              timer.unref?.();
              this.scheduleTimers.push(timer);
            }
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.runtimeLoadErrors.set(mod.id, msg);
        console.error(`[starter] Plugin "${mod.id}" setup failed (isolated):`, msg);
        this.observability.record({
          category: 'business',
          eventType: 'plugin.error',
          sceneType: 'system',
          matchedModule: mod.id,
          summary: `插件 ${mod.id} 初始化失败（已隔离）`,
          decision: 'failed',
          diagnosis: msg,
        });
      }
    }

    await this.transport.start((payload) => this.handleGatewayPayload(payload));
  }

  public async updateSettings(patch: {
    appId?: string;
    appSecret?: string;
    transportMode?: QQBotTransportMode;
    llmBaseUrl?: string;
    llmModel?: string;
  }): Promise<RuntimeStatus> {
    if (patch.appId !== undefined) this.config.appId = patch.appId.trim();
    if (patch.transportMode !== undefined) this.config.transportMode = patch.transportMode;
    if (patch.llmBaseUrl !== undefined) this.config.llmBaseUrl = patch.llmBaseUrl.trim();
    if (patch.llmModel !== undefined) this.config.llmModel = patch.llmModel.trim();
    if (patch.appSecret && patch.appSecret.trim().length > 0) {
      this.secrets.setSecret('qqbot_app_secret', patch.appSecret.trim());
    }

    this.storage.setModuleKv('core', 'runtime_config', this.config);

    // Reload transport safely
    await this.transport.stop();
    const { client, transport } = this.buildClientAndTransport();
    this.client = client;
    this.transport = transport;
    if (this.config.transportMode !== 'websocket' || (this.config.appId && this.secrets.getSecret('qqbot_app_secret'))) {
      try {
        await this.transport.start((payload) => this.handleGatewayPayload(payload));
      } catch (err) {
        this.observability.record({
          category: 'business',
          eventType: 'transport.connect_failed',
          sceneType: 'system',
          summary: `连接 QQBot (${this.config.transportMode}) 失败`,
          decision: 'failed',
          diagnosis: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return this.getStatus();
  }

  public async stop(): Promise<void> {
    for (const timer of this.scheduleTimers) {
      clearInterval(timer);
    }
    this.scheduleTimers = [];
    for (const [mId, reg] of this.registrations.entries()) {
      if (!reg.dispose) continue;
      try {
        await Promise.resolve(reg.dispose());
      } catch (err) {
        console.warn(`[starter] Plugin "${mId}" dispose failed:`, (err as Error).message);
      }
    }
    await this.transport.stop();
    this.storage.close();
    this.started = false;
  }
}
