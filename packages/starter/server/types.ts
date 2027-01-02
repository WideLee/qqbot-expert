import type { GroupAdminPermissions, HeadlessSimulator, ParsedNudgeEvent, QQBotClient, QQBotEventType, QQBotTransportMode } from '@qqbot/sdk';

export type EventCategory = 'platform' | 'business';
export type EventDecision = 'replied' | 'ignored' | 'degraded' | 'failed' | 'recorded';

export interface EventRecord {
  id: string;
  receivedAt: string;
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
}

export interface GroupRecord {
  groupOpenid: string;
  name: string;
  active: boolean;
  recvScope: 'all' | 'at_only' | 'unknown';
  proactiveEnabled: boolean;
  adminPermissions: GroupAdminPermissions;
  firstSeenAt: string;
  lastActiveAt: string;
  messageCount: number;
}

export interface ModuleRecord<T = Record<string, unknown>> {
  id: string;
  namespace: string;
  kind: string;
  groupOpenid?: string | null;
  data: T;
  createdAt: string;
}

export interface UserRecord {
  userOpenid: string;
  nickname: string;
  avatar?: string;
  isFriend: boolean;
  firstSeenAt: string;
  lastActiveAt: string;
  messageCount: number;
  syncedAt?: string | null;
}

export interface GroupMemberRecord {
  groupOpenid: string;
  memberOpenid: string;
  nickname: string;
  avatar?: string;
  role: string;
  active: boolean;
  messageCount: number;
  lastActiveAt: string;
  syncedAt?: string | null;
}

export interface ChatMessageRecord {
  id: string;
  sceneType: 'group' | 'c2c';
  sceneId: string;
  direction: 'inbound' | 'outbound';
  senderRole: 'user' | 'member' | 'bot';
  senderId: string;
  senderName: string;
  senderAvatar?: string;
  isAtBot: boolean;
  msgType: number;
  content: string;
  mediaUrl?: string;
  buttons?: string[];
  moduleId?: string;
  createdAt: string;
}

export interface ConversationSummary {
  sceneType: 'group' | 'c2c';
  sceneId: string;
  name: string;
  avatar?: string;
  active: boolean;
  recvScope?: GroupRecord['recvScope'];
  proactiveEnabled?: boolean;
  isFriend?: boolean;
  messageCount: number;
  memberCount?: number;
  lastMessagePreview: string;
  lastActiveAt: string;
  syncedAt?: string | null;
}

export interface AnalyticsSummary {
  days: number;
  growth: {
    friendAdd: number;
    friendDel: number;
    friendNet: number;
    totalFriends: number;
    groupAdd: number;
    groupDel: number;
    groupNet: number;
    totalGroups: number;
    memberJoin: number;
    memberLeave: number;
  };
  messages: {
    totalInbound: number;
    totalOutbound: number;
    c2cInbound: number;
    groupAtInbound: number;
    groupNormalInbound: number;
    interactions: number;
  };
  quality: {
    replyRate: number;
    avgLatencyMs: number;
    p50LatencyMs: number;
    degradedCount: number;
    failedCount: number;
    topErrors: Array<{ errCode: number; count: number; title: string }>;
  };
  cost: {
    llmCalls: number;
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
  };
  trend: Array<{
    label: string;
    c2c: number;
    group: number;
    botReply: number;
  }>;
  topGroups: Array<{
    groupOpenid: string;
    name: string;
    messageCount: number;
    summaryCount: number;
    proactiveEnabled: boolean;
    recvScope: string;
  }>;
  topUsers: Array<{
    userOpenid: string;
    nickname: string;
    avatar?: string;
    messageCount: number;
    lastActiveAt: string;
  }>;
}

export interface StorageAdapter {
  readonly driver: 'sqlite' | 'cloudbase-pg';
  insertEvent(event: EventRecord): void;
  listEvents(filter?: {
    category?: EventCategory;
    decision?: EventDecision;
    sceneId?: string;
    eventType?: string;
    limit?: number;
  }): EventRecord[];
  countEvents(): { total: number; replied: number; degraded: number; failed: number };
  clearEvents(): void;
  upsertGroup(patch: Partial<GroupRecord> & { groupOpenid: string }): GroupRecord;
  getGroup(groupOpenid: string): GroupRecord | null;
  listGroups(): GroupRecord[];
  upsertUser(patch: Partial<UserRecord> & { userOpenid: string }): UserRecord;
  getUser(userOpenid: string): UserRecord | null;
  listUsers(): UserRecord[];
  upsertGroupMember(patch: Partial<GroupMemberRecord> & { groupOpenid: string; memberOpenid: string }): GroupMemberRecord;
  listGroupMembers(groupOpenid: string): GroupMemberRecord[];
  insertMessage(msg: ChatMessageRecord): void;
  listMessages(params: { sceneType: 'group' | 'c2c'; sceneId: string; limit?: number }): ChatMessageRecord[];
  getAnalyticsSummary(days: number): AnalyticsSummary;
  getModuleKv<T = unknown>(namespace: string, key: string): T | null;
  setModuleKv<T = unknown>(namespace: string, key: string, value: T): void;
  insertModuleRecord<T = Record<string, unknown>>(params: {
    id: string;
    namespace: string;
    kind: string;
    groupOpenid?: string | null;
    data: T;
    createdAt?: string;
  }): ModuleRecord<T>;
  listModuleRecords<T = Record<string, unknown>>(params: {
    namespace: string;
    kind: string;
    groupOpenid?: string;
    limit?: number;
  }): ModuleRecord<T>[];
  countModuleRecords(params: { namespace: string; kind: string; groupOpenid?: string }): number;
  close(): void;
}

export interface MediaStore {
  readonly driver: 'local' | 'cloudbase-cos';
  save(params: {
    namespace: string;
    filename: string;
    data: Buffer;
    contentType: string;
  }): Promise<{ key: string; url: string }>;
  read(namespace: string, filename: string): Promise<{ data: Buffer; contentType: string } | null>;
}

export interface MaskedSecretInfo {
  key: string;
  configured: boolean;
  masked: string;
}

export interface SecretStore {
  getSecret(key: string): string | null;
  setSecret(key: string, value: string): void;
  deleteSecret(key: string): void;
  listMaskedSecrets(keys?: string[]): MaskedSecretInfo[];
}

export interface LlmCompletionRequest {
  systemPrompt: string;
  userPrompt: string;
  model?: string;
  apiBaseUrl?: string;
  apiKey?: string;
  temperature?: number;
}

export interface LlmCompletionResponse {
  content: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  latencyMs: number;
  provider: 'openai-compatible' | 'mock';
}

export interface LlmProvider {
  readonly isMock: boolean;
  complete(req: LlmCompletionRequest): Promise<LlmCompletionResponse>;
}

export interface PosterRenderer {
  renderSvgToPng(svg: string): Buffer;
}

export interface ModuleRouteRequest {
  method: string;
  subPath: string;
  query: URLSearchParams;
  body: unknown;
  params: Record<string, string>;
}

export interface ModuleRouteResponse {
  status?: number;
  body: unknown;
}

export interface ModuleRoute {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  path: string; // relative to /api/plugins/<pluginId> (legacy /api/modules/<moduleId> supported), supports :param
  handler(req: ModuleRouteRequest): Promise<ModuleRouteResponse> | ModuleRouteResponse;
}

export interface ModuleSchedule {
  id: string;
  intervalMs: number;
  description: string;
  run(opts?: { manual?: boolean }): Promise<void> | void;
}

export interface EventHandleOutcome {
  decision: EventDecision;
  /** Explicitly control propagation to lower-priority plugins. Default: stop when decision === 'replied', continue otherwise. */
  stopPropagation?: boolean;
  outboundMsgId?: string;
  errCode?: number | null;
  traceId?: string;
  diagnosis?: string;
  summary?: string;
}

export interface PluginCommandDeclaration {
  command: string;
  desc: string;
  example?: string;
  scope?: 'c2c' | 'group' | 'all';
}

export interface IncomingBotEvent {
  eventId?: string;
  eventType: QQBotEventType;
  receivedAt: string;
  data: Record<string, unknown>;
  nudge?: ParsedNudgeEvent;
}

export type PluginKind = 'system' | 'middleware' | 'provider' | 'feature';
export type PluginSource = 'builtin' | 'local' | 'official' | 'community';
export type PluginLoadState = 'loaded' | 'error';
export type BuiltinSystemPluginId =
  | 'builtin-analytics'
  | 'builtin-conversations'
  | 'builtin-events'
  | 'builtin-schedules'
  | (string & {});

export type PluginUiSlotName =
  | 'nav'
  | 'overview-widget'
  | 'analytics-widget'
  | 'message-renderer'
  | 'settings-tab';

export interface PluginUiSlot {
  slot: PluginUiSlotName;
  id?: string;
  path?: string;
  label?: string;
  title?: string;
  icon?: string;
  group?: 'main' | 'plugins' | 'modules' | 'system';
  order?: number;
}

export interface PluginPermissions {
  fsWrite?: boolean;
  networkOutbound?: boolean;
  coreApi?: string[];
}

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  kind: PluginKind;
  description: string;
  author?: string;
  license?: string;
  homepage?: string;
  compat?: {
    starter?: string;
    sdk?: string;
    node?: string;
  };
  entry?: {
    server?: string;
    web?: string;
    e2e?: string;
  };
  priority?: number;
  uiSlots?: PluginUiSlot[];
  capabilities?: {
    required?: string[];
    optional?: string[];
  };
  requiredCapabilities?: string[];
  optionalCapabilities?: string[];
  businessEvents?: string[];
  commands?: PluginCommandDeclaration[];
  buttonPrefix?: string;
  helpSummary?: string;
  secrets?: string[];
  permissions?: PluginPermissions;
}

export interface BeforeEventResult {
  continue: boolean;
  event?: IncomingBotEvent;
  outcome?: EventHandleOutcome;
}

export interface AfterSendContext {
  sceneType: 'group' | 'c2c';
  sceneId: string;
  msgType: number;
  content?: string;
  outboundMsgId?: string;
  moduleId?: string;
  createdAt: string;
}

export interface PluginServiceRegistry {
  register(name: string, service: unknown): void;
  get<T = unknown>(name: string): T | undefined;
  has(name: string): boolean;
  list(): string[];
}

export interface SystemPluginInfo {
  id: BuiltinSystemPluginId;
  name: string;
  description: string;
  path: string;
  icon: string;
  enabled: boolean;
  source?: PluginSource;
  ejected?: boolean;
}

export interface FailedPluginInfo {
  id: string;
  name: string;
  version: string;
  description: string;
  kind: PluginKind;
  source: PluginSource;
  dirPath: string;
  error: string;
}

export interface ModuleContext {
  readonly moduleId: string;
  readonly storage: StorageAdapter;
  readonly media: MediaStore;
  readonly secrets: SecretStore;
  readonly services: PluginServiceRegistry;
  readonly llm: LlmProvider;
  readonly poster: PosterRenderer;
  readonly getClient: () => QQBotClient;
  readonly now: () => number;
  readonly registerMediaUrl?: (fileInfo: string, url: string) => void;
  recordBusinessEvent(params: {
    eventType: string;
    sceneType?: 'group' | 'c2c' | 'system';
    sceneId?: string;
    actorName?: string;
    summary: string;
    decision?: EventDecision;
    outboundMsgId?: string;
    errCode?: number | null;
    traceId?: string;
    latencyMs?: number;
    diagnosis?: string;
    payload?: unknown;
  }): EventRecord;
}

export interface E2EContext {
  readonly simulator: HeadlessSimulator;
  readonly baseUrl: string;
  readonly storage: StorageAdapter;
  readonly triggerSchedule: (moduleId: string, scheduleId: string) => Promise<void>;
  readonly getClient: () => QQBotClient;
  readonly listEvents: StorageAdapter['listEvents'];
}

export interface E2ETestCase {
  name: string;
  run(ctx: E2EContext): Promise<void>;
}

export interface ModuleRegistrationResult {
  onEvent?: (event: IncomingBotEvent) => Promise<EventHandleOutcome | null | void>;
  beforeEvent?: (event: IncomingBotEvent) => Promise<BeforeEventResult | void> | BeforeEventResult | void;
  afterSend?: (ctx: AfterSendContext) => Promise<void> | void;
  provides?: Record<string, unknown>;
  getStatusSummary?: () => Promise<Record<string, unknown>> | Record<string, unknown>;
  dispose?: () => Promise<void> | void;
  routes?: ModuleRoute[];
  schedules?: ModuleSchedule[];
  e2eSuite?: E2ETestCase[];
}

export interface BotModule {
  id: string;
  name: string;
  description: string;
  version: string;
  kind?: PluginKind;
  priority?: number;
  source?: PluginSource;
  ejected?: boolean;
  manifest?: PluginManifest;
  nav: {
    path: string;
    label: string;
    icon: string;
  };
  setup(ctx: ModuleContext): ModuleRegistrationResult | Promise<ModuleRegistrationResult>;
}

export type QQBotPlugin = BotModule;

export interface RuntimeConfig {
  appId: string;
  transportMode: QQBotTransportMode;
  apiBaseUrl?: string;
  webhookPath?: string;
  llmBaseUrl?: string;
  llmModel?: string;
}

export interface MountedModuleInfo {
  id: string;
  name: string;
  description: string;
  version: string;
  kind: PluginKind;
  source: PluginSource;
  loadState: PluginLoadState;
  loadError?: string;
  ejected?: boolean;
  enabled: boolean;
  scheduleCount: number;
  routeCount: number;
  capabilities?: {
    required: string[];
    optional: string[];
  };
  permissions?: PluginPermissions;
  secrets?: string[];
  nav: BotModule['nav'];
}

export interface ScheduleInfo {
  moduleId: string;
  moduleName: string;
  id: string;
  description: string;
  intervalMs: number;
  enabled: boolean;
  lastRunAt: string | null;
}

export interface RuntimeStatus {
  mode: QQBotTransportMode;
  connected: boolean;
  appIdConfigured: boolean;
  appSecretConfigured: boolean;
  storageDriver: 'sqlite' | 'cloudbase-pg';
  mediaDriver: 'local' | 'cloudbase-cos';
  llmMode: 'mock' | 'live';
  activeGroups: number;
  totalEvents: number;
  startedAt: string;
  uptimeSec: number;
  mountedModules: MountedModuleInfo[];
}
