import React from 'react';
import {
  Activity,
  BarChart3,
  Bot,
  CalendarClock,
  Coins,
  FileBarChart2,
  Lightbulb,
  MessageSquare,
  Package,
  Puzzle,
  Shield,
  Sparkles,
  TrendingUp,
  Users,
  Wallet,
  Wrench,
} from 'lucide-react';
import {
  DISCOVERED_WEB_PLUGINS,
  type MessageRendererSpec,
  type PluginKind,
  type PluginNavPageProps,
  type PluginSource,
} from 'virtual:qqbot-plugins';

const ICON_MAP: Record<string, React.ComponentType<{ size?: number }>> = {
  Activity,
  BarChart3,
  Bot,
  CalendarClock,
  Coins,
  FileBarChart2,
  Lightbulb,
  MessageSquare,
  Package,
  Puzzle,
  Shield,
  Sparkles,
  TrendingUp,
  Users,
  Wallet,
  Wrench,
};

export function renderPluginIcon(name?: string, size = 15): React.ReactNode {
  const IconComp = (name && ICON_MAP[name]) || Puzzle;
  return <IconComp size={size} />;
}

export interface RegisteredModulePage {
  id: string;
  path: string;
  label: string;
  icon: React.ReactNode;
  kind: PluginKind;
  source: PluginSource;
  group: 'main' | 'plugins' | 'modules' | 'system';
  order: number;
  component: React.FC<PluginNavPageProps>;
}

export interface RegisteredWidgetSlot {
  pluginId: string;
  pluginKind: PluginKind;
  widgetId: string;
  title: string;
  order: number;
  component: React.FC<{ onNavigate?: (path: string) => void }>;
}

export interface RegisteredSettingsTab {
  pluginId: string;
  pluginKind: PluginKind;
  tabId: string;
  label: string;
  order: number;
  component: React.FC;
}

export interface RegisteredMessageRenderer {
  pluginId: string;
  pluginKind: PluginKind;
  spec: MessageRendererSpec;
}

const navPages: RegisteredModulePage[] = [];
const overviewWidgets: RegisteredWidgetSlot[] = [];
const analyticsWidgets: RegisteredWidgetSlot[] = [];
const messageRenderers: MessageRendererSpec[] = [];
const messageRendererEntries: RegisteredMessageRenderer[] = [];
const settingsTabs: RegisteredSettingsTab[] = [];

for (const plugin of DISCOVERED_WEB_PLUGINS) {
  const entry = plugin.entry ?? {};
  for (const slot of plugin.uiSlots ?? []) {
    if (slot.slot === 'nav' && slot.path) {
      const comp = entry.navPages?.[slot.path];
      if (comp) {
        navPages.push({
          id: plugin.id,
          path: slot.path,
          label: slot.label ?? plugin.name,
          icon: renderPluginIcon(slot.icon, 15),
          kind: plugin.kind,
          source: plugin.source,
          group: slot.group ?? 'plugins',
          order: slot.order ?? 100,
          component: comp,
        });
      }
    } else if (slot.slot === 'overview-widget' && slot.id) {
      const comp = entry.widgets?.[slot.id];
      if (comp) {
        overviewWidgets.push({
          pluginId: plugin.id,
          pluginKind: plugin.kind,
          widgetId: slot.id,
          title: slot.title ?? slot.label ?? plugin.name,
          order: slot.order ?? 100,
          component: comp,
        });
      }
    } else if (slot.slot === 'analytics-widget' && slot.id) {
      const comp = entry.widgets?.[slot.id];
      if (comp) {
        analyticsWidgets.push({
          pluginId: plugin.id,
          pluginKind: plugin.kind,
          widgetId: slot.id,
          title: slot.title ?? slot.label ?? plugin.name,
          order: slot.order ?? 100,
          component: comp,
        });
      }
    } else if (slot.slot === 'settings-tab' && slot.id) {
      const comp = entry.settingsTabs?.[slot.id];
      if (comp) {
        settingsTabs.push({
          pluginId: plugin.id,
          pluginKind: plugin.kind,
          tabId: slot.id,
          label: slot.label ?? slot.title ?? plugin.name,
          order: slot.order ?? 100,
          component: comp,
        });
      }
    }
  }

  // Fallback: mount navPages declared directly without explicit uiSlots entry
  if (entry.navPages && !(plugin.uiSlots ?? []).some((s) => s.slot === 'nav')) {
    for (const [pagePath, comp] of Object.entries(entry.navPages)) {
      navPages.push({
        id: plugin.id,
        path: pagePath,
        label: plugin.name,
        icon: renderPluginIcon('Puzzle', 15),
        kind: plugin.kind,
        source: plugin.source,
        group: 'plugins',
        order: 100,
        component: comp,
      });
    }
  }

  if (Array.isArray(entry.messageRenderers)) {
    messageRenderers.push(...entry.messageRenderers);
    for (const spec of entry.messageRenderers) {
      messageRendererEntries.push({
        pluginId: plugin.id,
        pluginKind: plugin.kind,
        spec,
      });
    }
  }
}

navPages.sort((a, b) => a.order - b.order || a.label.localeCompare(b.label));
overviewWidgets.sort((a, b) => a.order - b.order);
analyticsWidgets.sort((a, b) => a.order - b.order);
messageRenderers.sort((a, b) => (a.priority ?? 100) - (b.priority ?? 100));
messageRendererEntries.sort((a, b) => (a.spec.priority ?? 100) - (b.spec.priority ?? 100));
settingsTabs.sort((a, b) => a.order - b.order);

export const REGISTERED_MODULE_PAGES: RegisteredModulePage[] = navPages;
export const REGISTERED_OVERVIEW_WIDGETS: RegisteredWidgetSlot[] = overviewWidgets;
export const REGISTERED_ANALYTICS_WIDGETS: RegisteredWidgetSlot[] = analyticsWidgets;
export const REGISTERED_MESSAGE_RENDERERS: MessageRendererSpec[] = messageRenderers;
export const REGISTERED_MESSAGE_RENDERER_ENTRIES: RegisteredMessageRenderer[] = messageRendererEntries;
export const REGISTERED_SETTINGS_TABS: RegisteredSettingsTab[] = settingsTabs;
