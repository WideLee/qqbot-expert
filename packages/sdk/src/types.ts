export const DEFAULT_API_BASE_URL = 'https://api.bot.qq.com';
export const DEFAULT_TOKEN_URL = 'https://api.bot.qq.com/app/getAppAccessToken';

export type QQBotTransportMode = 'mock' | 'websocket' | 'webhook';
export type ChatScope = 'group' | 'c2c';

export const MediaFileType = {
  IMAGE: 1,
  VIDEO: 2,
  VOICE: 3,
  FILE: 4,
} as const;

export type MediaFileTypeValue = (typeof MediaFileType)[keyof typeof MediaFileType];

export type QQBotEventType =
  | 'GROUP_AT_MESSAGE_CREATE'
  | 'GROUP_MESSAGE_CREATE'
  | 'C2C_MESSAGE_CREATE'
  | 'AT_MESSAGE_CREATE'
  | 'DIRECT_MESSAGE_CREATE'
  | 'INTERACTION_CREATE'
  | 'GROUP_ADD_ROBOT'
  | 'GROUP_DEL_ROBOT'
  | 'GROUP_BOT_RECV_SCOPE_CHANGE'
  | 'GROUP_BOT_PROACTIVE_MSG_CHANGE'
  | 'GROUP_BOT_PERMISSION_CHANGE'
  | 'GROUP_MEMBER_ROLE_CHANGE'
  | 'GROUP_MEMBER_ADD'
  | 'GROUP_MEMBER_REMOVE'
  | 'GROUP_JOIN_REQUEST'
  | 'FRIEND_ADD'
  | 'FRIEND_DEL'
  | (string & {});

export interface GatewayPayload<T = Record<string, unknown>> {
  id?: string;
  op: number;
  s?: number;
  t?: QQBotEventType;
  d: T;
}

export const GatewayOpCode = {
  Dispatch: 0,
  Heartbeat: 1,
  Identify: 2,
  Resume: 6,
  Reconnect: 7,
  InvalidSession: 9,
  Hello: 10,
  HeartbeatAck: 11,
  HttpCallbackAck: 12,
  CallbackUrlVerify: 13,
} as const;

export const GatewayCloseCode = {
  NORMAL: 1000,
  AUTH_FAILED: 4004,
  INVALID_SESSION: 4006,
  SEQ_OUT_OF_RANGE: 4007,
  RATE_LIMITED: 4008,
  SESSION_TIMEOUT: 4009,
  SERVER_ERROR_START: 4900,
  SERVER_ERROR_END: 4913,
  INSUFFICIENT_INTENTS: 4914,
  DISALLOWED_INTENTS: 4915,
} as const;

export const DefaultIntents = {
  GUILDS: 1 << 0,
  GUILD_MEMBERS: 1 << 1,
  DIRECT_MESSAGE: 1 << 12,
  PUBLIC_GUILD_MESSAGES: 1 << 30,
  GROUP_AND_C2C_EVENT: 1 << 25,
  INTERACTION: 1 << 26,
} as const;

export const FULL_INTENTS =
  DefaultIntents.GUILDS |
  DefaultIntents.GUILD_MEMBERS |
  DefaultIntents.PUBLIC_GUILD_MESSAGES |
  DefaultIntents.DIRECT_MESSAGE |
  DefaultIntents.GROUP_AND_C2C_EVENT |
  DefaultIntents.INTERACTION;

export interface SessionSnapshot {
  sessionId: string;
  lastSeq: number | null;
}

export interface SessionPersistence {
  load(): SessionSnapshot | null | undefined;
  save(snapshot: SessionSnapshot): void | Promise<void>;
  clear(): void | Promise<void>;
}

export interface MessageAttachment {
  content_type?: string;
  filename?: string;
  height?: number;
  width?: number;
  size?: number;
  url?: string;
  voice_wav_url?: string;
  asr_refer_text?: string;
}

export const InboundMessageType = {
  TEXT: 0,
  ARK: 3,
  PARALLEL: 101,
  CHAT_HISTORY: 102,
  REFERENCE: 103,
  NUDGE: 104,
} as const;

export type InboundMessageTypeValue = (typeof InboundMessageType)[keyof typeof InboundMessageType];

export interface MessageScene {
  source?: string;
  ext?: string[];
}

export interface ARKData {
  prompt?: string;
  ark_type?: string;
  ark_name?: string;
  fields?: Record<string, unknown>;
}

export interface MsgElement {
  msg_idx?: string;
  message_type?: number;
  content?: string;
  attachments?: MessageAttachment[];
  ark_data?: ARKData;
  msg_elements?: MsgElement[];
}

export interface GroupMentionUser {
  id?: string;
  username?: string;
  bot?: boolean;
  member_openid?: string;
  member_role?: 'member' | 'owner' | 'admin' | string;
  is_you?: boolean;
  scope?: 'all' | 'single' | string;
  member_nickname?: string;
}

export interface C2CNudgeUser {
  id: string;
  username?: string;
  user_openid: string;
  union_openid?: string;
}

export interface GroupNudgeUser {
  id: string;
  username?: string;
  member_openid: string;
  member_nickname?: string;
  union_openid?: string;
  bot?: boolean;
  is_you?: boolean;
}

export interface NudgeInfo<TUser = C2CNudgeUser | GroupNudgeUser> {
  from: TUser;
  to: TUser;
  action: string;
}

export type C2CNudgeInfo = NudgeInfo<C2CNudgeUser>;
export type GroupNudgeInfo = NudgeInfo<GroupNudgeUser>;

export interface GroupMessageEventData {
  id: string;
  content: string;
  timestamp: string;
  group_id?: string;
  group_openid: string;
  union_group_openid?: string;
  author: {
    id?: string;
    member_openid: string;
    username?: string;
    member_nickname?: string;
    member_role?: 'member' | 'owner' | 'admin' | string;
    bot?: boolean;
    avatar?: string;
    union_openid?: string;
  };
  attachments?: MessageAttachment[];
  mentions?: GroupMentionUser[];
  ark_type?: string;
  ark_data?: ARKData;
  msg_elements?: MsgElement[];
  message_type?: number;
  message_scene?: MessageScene;
  nudge?: GroupNudgeInfo;
}

export interface C2CMessageEventData {
  id: string;
  content: string;
  timestamp: string;
  author: {
    id?: string;
    user_openid: string;
    username?: string;
    nickname?: string;
    avatar?: string;
    bot?: boolean;
    union_openid?: string;
  };
  attachments?: MessageAttachment[];
  ark_type?: string;
  ark_data?: ARKData;
  msg_elements?: MsgElement[];
  message_type?: number;
  message_scene?: MessageScene;
  nudge?: C2CNudgeInfo;
}

export interface InteractionEventData {
  id?: string;
  application_id?: string;
  type?: number;
  scene?: 'group' | 'c2c' | 'guild' | string;
  chat_type?: number;
  timestamp?: string;
  guild_id?: string;
  channel_id?: string;
  group_openid?: string;
  group_member_openid?: string;
  user_openid?: string;
  data?: {
    type?: number;
    resolved?: {
      button_data?: string;
      button_id?: string;
      user_id?: string;
      feature_id?: string;
      message_id?: string;
    };
  };
}

export interface BotPermissionItem {
  permission: 'remove_member' | 'recall_others_message' | 'at_all_members' | string;
  group_authorized: boolean;
}

export interface BotPermissionChangeItem {
  permission: 'remove_member' | 'recall_others_message' | 'at_all_members' | string;
  enabled: boolean;
}

export interface GroupLifecycleEventData {
  timestamp: number | string;
  group_openid: string;
  union_group_openid?: string;
  bot_openid?: string;
  op_member_openid?: string;
  // Official 2026 event fields
  recv_msg_setting?: 'all' | 'only_mention' | 'mention_and_context' | string;
  previous_recv_msg_setting?: string;
  allow_proactive_msg?: boolean;
  previous_allow_proactive_msg?: boolean;
  changes?: BotPermissionChangeItem[];
  // Optional legacy aliases kept for backwards compatibility
  recv_scope?: 'all' | 'at_only' | number | string;
  proactive_msg_enabled?: boolean;
  admin_permissions?: Partial<GroupAdminPermissions>;
  member_openid?: string;
  role?: string | number;
}

export interface GroupAdminPermissions {
  remove_member: boolean;
  recall_others_message: boolean;
  at_all_members: boolean;
}

export interface BotInfo {
  id: string;
  username: string;
  avatar?: string;
  bot?: boolean;
  union_openid?: string;
  union_user_account?: string;
  share_url?: string;
  welcome_msg?: string;
}

export interface GuildInfo {
  id: string;
  name: string;
  icon?: string;
  owner_id?: string;
  owner?: boolean;
  member_count?: number;
  max_members?: number;
  description?: string;
  joined_at?: string;
}

export interface UrlLinkResponse {
  data: {
    url: string;
  };
}

export interface GroupInfo {
  group_openid: string;
  union_group_openid?: string;
  group_name?: string;
  group_finger_memo?: string;
  group_class_text?: string;
  group_tags?: string[];
  group_member_num?: number;
  owner_openid?: string;
  owner_union_openid?: string;
  /** @deprecated Official API returns `group_member_num`. */
  member_count?: number;
}

export interface GroupBotState {
  group_openid?: string;
  member_openid?: string;
  joined_at?: string;
  allow_proactive_msg?: boolean;
  recv_msg_setting?: 'all' | 'only_mention' | 'mention_and_context' | string;
  member_role?: 'member' | 'owner' | 'admin' | string;
  admin_permissions?: BotPermissionItem[] | GroupAdminPermissions;
  // Optional legacy aliases
  is_admin?: boolean;
  recv_scope?: string | number;
  proactive_msg_enabled?: boolean;
}

export interface GroupAnnounceItem {
  id?: string;
  content: string;
  publish_time?: string;
  pinned?: boolean;
  publisher_openid?: string;
  publisher_name?: string;
  read_count?: number;
  images?: string[];
  type?: 'announcement' | 'instruction' | string | number;
}

export interface GroupMemberItem {
  member_openid: string;
  username?: string;
  member_role?: 'member' | 'owner' | 'admin' | string;
  bot?: boolean;
  joined_at?: string;
  union_openid?: string;
  avatar?: string;
  // Optional legacy aliases
  member_nickname?: string;
  role?: string;
  join_time?: string;
}

export interface GroupBlacklistItem {
  member_openid: string;
  reason?: string;
  created_at?: string;
}

export interface GroupBlacklistUpdateRequest {
  op: 'add' | 'del' | string;
  member_openids: string[];
  reason?: string;
}

export interface GroupMuteSetting {
  global_rule?: {
    mode?: 'none' | 'always' | 'schedule' | string;
    schedule_rules?: Array<Record<string, unknown>>;
    recurring_rules?: Array<Record<string, unknown>>;
  };
  members?: Array<{
    member_openid: string;
    mute_expire_at?: string;
    username?: string;
  }>;
  all_muted?: boolean;
}

export interface GroupMuteUpdateRequest {
  global_rule?: Record<string, unknown>;
  members?: Array<{
    op: 'add' | 'update' | 'del';
    member_openid: string;
    mute_expire_at?: string;
  }>;
}

export interface GroupJoinRequestItem {
  join_request_id: string;
  member_openid: string;
  username?: string;
  nickname?: string;
  apply_at?: string;
  apply_source?: 'self_apply' | 'invited' | string;
  invited_by?: string;
  bot?: boolean;
  verify_info?: Record<string, unknown>;
  risk_tips?: string;
  message?: string;
  created_at?: string;
}

export interface ApproveJoinRequestBody {
  op: 'approve' | 'decline';
  join_request_id?: string;
  reject_reason?: string;
  add_to_member_blacklist?: boolean;
}

export interface JoinApprovalStrategy {
  strategy_id?: string;
  name?: string;
  enabled?: boolean;
  [key: string]: unknown;
}

export interface KeyboardButtonModal {
  content?: string;
  confirm_text?: string;
  cancel_text?: string;
}

export interface KeyboardButton {
  id?: string;
  group_id?: string;
  render_data: {
    label: string;
    visited_label?: string;
    /** 0: 灰线框, 1: 蓝线框, 3: 白底红字, 4: 蓝底白字 */
    style: 0 | 1 | 3 | 4;
  };
  action: {
    type: 0 | 1 | 2;
    permission: {
      type: 0 | 1 | 2 | 3;
      specify_user_ids?: string[];
      specify_role_ids?: string[];
    };
    data: string;
    reply?: boolean;
    enter?: boolean;
    anchor?: number;
    unsupport_tips?: string;
    modal?: KeyboardButtonModal;
  };
}

export interface KeyboardPayload {
  id?: string;
  content?: {
    rows: Array<{
      buttons: KeyboardButton[];
    }>;
  };
}

export interface MessageMarkdown {
  content: string;
  force_verify_image_resource?: boolean;
}

export interface MediaInfo {
  file_info: string;
}

export interface TuwenCardContent {
  title: string;
  description: string;
  url: string;
  pic_url: string;
}

export interface MessageCard {
  type?: 'tuwen' | string;
  content?: TuwenCardContent | Record<string, unknown>;
  [key: string]: unknown;
}

export interface SuggestPrompt {
  text: string;
}

export interface InputNotify {
  input_type: 1;
  input_second: number;
}

export interface SendGroupMessageRequest {
  msg_type: 0 | 2 | 3 | 4 | 6 | 7 | 8;
  content?: string;
  markdown?: MessageMarkdown;
  media?: MediaInfo;
  card?: MessageCard;
  ark?: Record<string, unknown>;
  embed?: Record<string, unknown>;
  keyboard?: KeyboardPayload;
  msg_id?: string;
  event_id?: string;
  msg_seq?: number;
  message_reference?: {
    message_id: string;
    ignore_get_message_error?: boolean;
  };
}

export interface SendC2CMessageRequest {
  msg_type: 0 | 2 | 3 | 4 | 6 | 7 | 8;
  content?: string;
  markdown?: MessageMarkdown;
  media?: MediaInfo;
  card?: MessageCard;
  ark?: Record<string, unknown>;
  embed?: Record<string, unknown>;
  input_notify?: InputNotify;
  keyboard?: KeyboardPayload;
  msg_id?: string;
  event_id?: string;
  msg_seq?: number;
  is_wakeup?: boolean;
  suggest_prompt?: SuggestPrompt[];
}

export interface SendStreamMessageRequest {
  input_mode: 'append' | 'replace';
  input_state: 1 | 10 | 11 | 20;
  index: number;
  content_type: 'text' | 'markdown';
  content_raw: string;
  msg_id?: string;
  event_id?: string;
  stream_msg_id?: string;
  msg_seq?: number;
  is_wakeup?: boolean;
  suggest_prompt?: SuggestPrompt[];
}

export interface SendMessageResponse {
  id: string;
  timestamp: string;
  stream_msg_id?: string;
  ext_info?: {
    ref_idx?: string;
  };
  trace_id?: string;
}

export interface UploadMediaRequest {
  file_type?: MediaFileTypeValue; // 1=image, 2=video, 3=voice, 4=file
  url?: string;
  file_data?: string; // base64 for small-file upload
  upload_id?: string; // finalize chunked upload
  srv_send_msg?: boolean;
  file_name?: string; // official API field for file_type=4
  filename?: string; // backwards-compatible alias
}

export interface UploadMediaResponse {
  file_uuid: string;
  file_info: string;
  ttl: number;
  id?: string;
}

export interface UploadPrepareRequest {
  file_type: MediaFileTypeValue;
  file_name: string;
  file_size: string | number;
  md5: string;
  sha1: string;
  md5_10m: string;
}

export interface UploadPreparePart {
  /** 0-based part index per official 2026 spec. */
  index: number;
  presigned_url: string;
}

export interface UploadPrepareResponse {
  upload_id: string;
  block_size: string | number;
  parts: UploadPreparePart[];
  upload_config?: {
    concurrency?: number;
    retry_timeout?: number;
    retry_delay?: number;
  };
  /** Legacy alias */
  concurrency?: number;
  retry_timeout?: number;
}

export interface UploadPartFinishRequest {
  upload_id: string;
  part_index: number;
  block_size: string | number;
  md5: string;
}

export type MediaUploadSource =
  | { kind: 'buffer'; buffer: Buffer; fileName?: string }
  | { kind: 'localPath'; path: string; fileName?: string }
  | { kind: 'url'; url: string; fileName?: string };

export interface UploadProgress {
  completedParts: number;
  totalParts: number;
  uploadedBytes: number;
  totalBytes: number;
}

export type MarkdownImageContentType = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';

export interface MarkdownImagePrepareRequest {
  file_name: string;
  file_size: number;
  content_type: MarkdownImageContentType;
  md5: string;
  sha1: string;
}

export interface MarkdownImagePrepareResponse {
  upload_id: string;
  presigned_url: string;
  expires_in: number;
}

export interface MarkdownImageCompleteResponse {
  image_id: string;
  url: string; // qqbot-media://image/v1/...
  ttl: number;
  preview_url?: string;
}

export interface MarkdownImageItem {
  image_id: string;
  url: string;
  file_name?: string;
  preview_url?: string;
  created_at?: number;
  expires_at?: number;
}

export interface MarkdownImageListResponse {
  images: MarkdownImageItem[];
  next_cursor: string;
  total: number;
}

export interface MenuItemSwitch {
  switch_id: string;
  default?: boolean;
}

export interface SubMenuItem {
  name: string;
  type: 'send_message' | 'link' | string;
  send_message?: string;
  link?: string;
}

export interface MenuItem {
  name: string;
  type: 'switch' | 'send_message' | 'link' | 'menu' | string;
  send_message?: string;
  link?: string;
  switch?: MenuItemSwitch;
  sub_menu_items?: SubMenuItem[];
}

export interface MenuConfig {
  version?: number;
  menu?: {
    items: MenuItem[];
  };
  /** Legacy shorthand; client.putMenu automatically wraps into `{ menu: { items } }`. */
  items?: MenuItem[];
}

export type PanelScope = 'c2c' | 'group' | 'channel' | 'dm';

export interface PanelElementItem {
  name: string;
  desc?: string;
  type: 'command' | 'link' | string;
  only_admin?: boolean;
  link?: string;
  command?: string;
}

export interface PanelContent {
  items: PanelElementItem[];
  remark?: string;
  version?: number;
}

export interface CreatePanelRequest {
  scope: PanelScope;
  target_type?: 'all' | 'specific';
  user_openids?: string[];
  group_openids?: string[];
  panel: PanelContent;
}

export interface PanelRecord {
  panel_id: string;
  scope: PanelScope;
  target_type: 'all' | 'specific';
  panel: PanelContent;
  created_at?: string;
  updated_at?: string;
  version?: number;
}

export interface ListPanelsResponse {
  records: PanelRecord[];
  next_cursor: string;
  is_end: boolean;
}

/** @deprecated Prefer CreatePanelRequest / PanelRecord matching official API v2. */
export interface PanelItem {
  id?: string;
  panel_id?: string;
  name?: string;
  description?: string;
  command?: string;
  scene?: 'group' | 'c2c' | 'all';
  enabled?: boolean;
  scope?: PanelScope;
  target_type?: 'all' | 'specific';
  panel?: PanelContent;
  [key: string]: unknown;
}

export interface PanelTargetUpdateRequest {
  op: 'add' | 'del';
  user_openids?: string[];
  group_openids?: string[];
}

export interface TokenResponse {
  access_token: string;
  expires_in: number | string;
}

export interface FetchRequestInit {
  method: string;
  headers: Record<string, string>;
  body?: string | Buffer | Uint8Array;
}

export interface FetchLikeResponse {
  ok: boolean;
  status: number;
  headers: {
    get(name: string): string | null;
  };
  text(): Promise<string>;
  arrayBuffer?: () => Promise<ArrayBuffer>;
}

export type FetchLike = (url: string, init: FetchRequestInit) => Promise<FetchLikeResponse>;

export interface UserInfo {
  user_openid?: string;
  username?: string;
  avatar?: string;
  allow_proactive_msg?: boolean;
  union_openid?: string;
  /** @deprecated Official API returns `username`. */
  nickname?: string;
}

export interface OutboundSentMessage {
  sceneType: 'group' | 'c2c';
  sceneId: string;
  msgType: number;
  content?: string;
  markdown?: string;
  mediaFileInfo?: string;
  buttons?: string[];
  msgId?: string;
  timestamp: string;
}

export interface QQBotClientOptions {
  appId: string;
  clientSecret: string;
  apiBaseUrl?: string;
  tokenUrl?: string;
  fetchImpl?: FetchLike;
  userAgent?: string;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  now?: () => number;
  onMessageSent?: (record: OutboundSentMessage) => void;
}
