declare module 'virtual:qqbot-plugins' {
  import type React from 'react';

  export type PluginKind = 'system' | 'middleware' | 'provider' | 'feature';
  export type PluginSource = 'builtin' | 'local' | 'official' | 'community';

  export interface ChatMessageLike {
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

  export interface PluginUiSlotSpec {
    slot: 'nav' | 'overview-widget' | 'analytics-widget' | 'message-renderer' | 'settings-tab';
    id?: string;
    path?: string;
    label?: string;
    title?: string;
    icon?: string;
    group?: 'main' | 'plugins' | 'modules' | 'system';
    order?: number;
  }

  export interface MessageRendererSpec {
    id: string;
    priority?: number;
    match: (msg: ChatMessageLike) => boolean;
    component: React.FC<{ message: ChatMessageLike }>;
  }

  export interface PluginNavPageProps {
    onNavigate?: (path: string) => void;
    onChanged?: () => void;
    initialSelectedId?: string | null;
    onClearSelectedId?: () => void;
  }

  export interface PluginWebEntry {
    navPages?: Record<string, React.FC<PluginNavPageProps>>;
    widgets?: Record<string, React.FC<{ onNavigate?: (path: string) => void }>>;
    messageRenderers?: MessageRendererSpec[];
    settingsTabs?: Record<string, React.FC>;
  }

  export interface DiscoveredWebPlugin {
    id: string;
    name: string;
    version: string;
    kind: PluginKind;
    source: PluginSource;
    uiSlots: PluginUiSlotSpec[];
    entry: PluginWebEntry;
  }

  export const DISCOVERED_WEB_PLUGINS: DiscoveredWebPlugin[];
}
