import React, { createContext, useContext } from 'react';
import type { MessageRendererSpec } from 'virtual:qqbot-plugins';

export interface PluginWidgetSlotItem {
  pluginId: string;
  widgetId: string;
  title: string;
  order: number;
  component: React.FC<{ onNavigate?: (path: string) => void }>;
}

export interface PluginSettingsTabSlotItem {
  pluginId: string;
  tabId: string;
  label: string;
  order: number;
  component: React.FC;
}

export interface PluginSlotsContextValue {
  overviewWidgets: PluginWidgetSlotItem[];
  analyticsWidgets: PluginWidgetSlotItem[];
  messageRenderers: MessageRendererSpec[];
  settingsTabs: PluginSettingsTabSlotItem[];
}

const PluginSlotsContext = createContext<PluginSlotsContextValue>({
  overviewWidgets: [],
  analyticsWidgets: [],
  messageRenderers: [],
  settingsTabs: [],
});

export const PluginSlotsProvider: React.FC<{
  value: PluginSlotsContextValue;
  children: React.ReactNode;
}> = ({ value, children }) => (
  <PluginSlotsContext.Provider value={value}>{children}</PluginSlotsContext.Provider>
);

export function usePluginSlots(): PluginSlotsContextValue {
  return useContext(PluginSlotsContext);
}
