import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  ArrowUpRight,
  BarChart3,
  CheckCircle2,
  Link2,
  MessageSquare,
} from 'lucide-react';
import {
  AppButton,
  AppCard,
  AppEmptyState,
  AppKpiGrid,
  AppStatusBadge,
  AppSwitch,
  TopBar,
} from '../components/index';
import { PluginErrorBoundary } from '../components/PluginErrorBoundary';
import { usePluginSlots } from '../components/PluginSlotsContext';

interface OverviewData {
  status: {
    mode: string;
    connected: boolean;
    appIdConfigured: boolean;
    appSecretConfigured: boolean;
    storageDriver: string;
    mediaDriver: string;
    llmMode: string;
    uptimeSec: number;
    mountedModules: Array<{
      id: string;
      name: string;
      version: string;
      enabled: boolean;
      nav: { path: string; label: string };
    }>;
  };
  eventCounts: { total: number; replied: number; degraded: number; failed: number };
  recentEvents: Array<{
    id: string;
    receivedAt: string;
    eventType: string;
    summary: string;
    decision: string;
    latencyMs?: number;
  }>;
  groupCount: number;
  userCount: number;
  conversationCount: number;
  totalTokens: number;
  replyRate: number;
}

const DECISION_META: Record<string, { tone: 'success' | 'warning' | 'error' | 'info' | 'neutral'; label: string }> = {
  replied: { tone: 'success', label: '已回复' },
  ignored: { tone: 'neutral', label: '已忽略' },
  degraded: { tone: 'warning', label: '已降级' },
  failed: { tone: 'error', label: '失败' },
  recorded: { tone: 'info', label: '业务' },
};

function formatUptime(sec: number): string {
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

export const OverviewPage: React.FC<{
  onNavigate: (path: string) => void;
  onSelectEvent: (eventId: string) => void;
  onChanged?: () => void;
  hasAnalytics?: boolean;
  hasEvents?: boolean;
}> = ({ onNavigate, onSelectEvent, onChanged, hasAnalytics = true, hasEvents = true }) => {
  const [data, setData] = useState<OverviewData | null>(null);
  const { overviewWidgets } = usePluginSlots();

  const load = useCallback(() => {
    void fetch('/api/overview')
      .then((r) => r.json())
      .then((d: OverviewData) => setData(d))
      .catch(() => {});
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const toggleModule = async (id: string, enabled: boolean) => {
    await fetch(`/api/plugins/${encodeURIComponent(id)}/toggle`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled }),
    });
    load();
    onChanged?.();
  };

  const alertCount = (data?.eventCounts.degraded ?? 0) + (data?.eventCounts.failed ?? 0);

  return (
    <>
      <TopBar
        title="仪表盘"
        badge={
          data && (
            <AppStatusBadge
              tone={data.status.connected ? 'success' : 'warning'}
              label={data.status.mode === 'mock' ? '本地模拟' : data.status.connected ? '在线' : '待连接'}
            />
          )
        }
        actions={
          <AppButton variant="primary" size="small" onClick={() => onNavigate('/settings')}>
            <Link2 size={13} />
            连接 QQ
          </AppButton>
        }
      />

      <div className="workspace-body">
        <AppKpiGrid
          items={[
            { label: '活跃会话（群 + 单聊）', value: data?.conversationCount ?? 0, icon: <MessageSquare size={15} /> },
            { label: '累计事件', value: data?.eventCounts.total ?? 0, icon: <Activity size={15} /> },
            { label: '回复成功率', value: `${data?.replyRate ?? 100}%`, icon: <CheckCircle2 size={15} /> },
            { label: '待处理异常', value: alertCount, icon: <BarChart3 size={15} /> },
          ]}
        />

        <div className="dashboard-grid">
          <AppCard
            title="运行状态"
            actions={
              hasAnalytics ? (
                <AppButton variant="ghost" size="small" onClick={() => onNavigate('/analytics')}>
                  查看数据统计
                  <ArrowUpRight size={13} />
                </AppButton>
              ) : undefined
            }
          >
            <div className="kv-list">
              <div className="kv-row">
                <span className="kv-key">通道模式</span>
                <span className="kv-val">{data?.status.mode === 'mock' ? 'Mock 仿真' : data?.status.mode ?? '-'}</span>
              </div>
              <div className="kv-row">
                <span className="kv-key">存储 / 媒体</span>
                <span className="kv-val">
                  {data?.status.storageDriver ?? 'sqlite'} · {data?.status.mediaDriver ?? 'local'}
                </span>
              </div>
              <div className="kv-row">
                <span className="kv-key">模型状态</span>
                <span className="kv-val">{data?.status.llmMode === 'mock' ? '离线 Mock' : 'Live API'}</span>
              </div>
              <div className="kv-row">
                <span className="kv-key">运行时长</span>
                <span className="kv-val">{formatUptime(data?.status.uptimeSec ?? 0)}</span>
              </div>
            </div>
          </AppCard>

          <AppCard
            title="已挂载插件"
            actions={
              <AppButton variant="ghost" size="small" onClick={() => onNavigate('/plugins')}>
                插件中心
                <ArrowUpRight size={13} />
              </AppButton>
            }
          >
            <div className="kv-list">
              {(data?.status.mountedModules ?? []).map((mod) => (
                <div className="kv-row" key={mod.id}>
                  <button
                    type="button"
                    className="btn ghost inline"
                    style={{ padding: 0, color: 'var(--ds-text)' }}
                    onClick={() => onNavigate(mod.nav.path)}
                  >
                    {mod.name}
                    <ArrowUpRight size={12} />
                  </button>
                  <AppSwitch
                    checked={mod.enabled}
                    ariaLabel={`启用 ${mod.name}`}
                    onChange={(next) => void toggleModule(mod.id, next)}
                  />
                </div>
              ))}
              <div className="kv-row">
                <span className="kv-key">会话分布</span>
                <span className="kv-val">
                  {data?.groupCount ?? 0} 群聊 · {data?.userCount ?? 0} 单聊
                </span>
              </div>
            </div>
          </AppCard>
        </div>

        <AppCard
          title="最近事件"
          actions={
            hasEvents ? (
              <AppButton variant="ghost" size="small" onClick={() => onNavigate('/events')}>
                全部事件
                <ArrowUpRight size={13} />
              </AppButton>
            ) : undefined
          }
          flush={Boolean(data && data.recentEvents.length > 0)}
        >
          {!data || data.recentEvents.length === 0 ? (
            <AppEmptyState
              framed={false}
              icon={<Activity size={22} />}
              title="暂无事件记录"
              description="在对话里让 Agent 帮你扫码绑定 QQ 机器人（或点右上角「连接 QQ」），拉进群后这里会自动出现真实对话与数据。"
            />
          ) : (
            <div className="app-table-wrap">
              <table className="app-table">
                <thead>
                  <tr>
                    <th>时间</th>
                    <th>事件</th>
                    <th>摘要</th>
                    <th>状态</th>
                  </tr>
                </thead>
                <tbody>
                  {data.recentEvents.map((ev) => {
                    const meta = DECISION_META[ev.decision] ?? DECISION_META.recorded;
                    return (
                      <tr
                        key={ev.id}
                        className={hasEvents ? 'clickable' : undefined}
                        onClick={hasEvents ? () => onSelectEvent(ev.id) : undefined}
                      >
                        <td className="tabular-nums" style={{ whiteSpace: 'nowrap', color: 'var(--ds-muted)' }}>
                          {new Date(ev.receivedAt).toLocaleTimeString('zh-CN')}
                        </td>
                        <td className="mono-text">{ev.eventType}</td>
                        <td className="ellipsis-cell">{ev.summary}</td>
                        <td>
                          <AppStatusBadge tone={meta.tone} label={meta.label} />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </AppCard>

        {overviewWidgets.map((w) => {
          const WidgetComp = w.component;
          return (
            <PluginErrorBoundary key={`${w.pluginId}:${w.widgetId}`} pluginId={w.pluginId}>
              <WidgetComp onNavigate={onNavigate} />
            </PluginErrorBoundary>
          );
        })}
      </div>
    </>
  );
};
