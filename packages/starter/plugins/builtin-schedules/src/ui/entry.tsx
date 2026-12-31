import React, { useCallback, useEffect, useState } from 'react';
import { CalendarClock, Play, RefreshCw } from 'lucide-react';
import { AppButton, AppCard, AppEmptyState, AppStatusBadge, TopBar } from '@/components/index';

interface ScheduleItem {
  moduleId: string;
  moduleName: string;
  id: string;
  description: string;
  intervalMs: number;
  enabled: boolean;
  lastRunAt: string | null;
}

function formatInterval(ms: number): string {
  const sec = Math.round(ms / 1000);
  if (sec < 60) return `每 ${sec} 秒`;
  const min = Math.round(sec / 60);
  if (min < 60) return `每 ${min} 分钟`;
  const hour = Math.round(min / 60);
  return `每 ${hour} 小时`;
}

export const SchedulesPage: React.FC<{ onChanged?: () => void }> = ({ onChanged }) => {
  const [items, setItems] = useState<ScheduleItem[]>([]);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const load = useCallback(() => {
    void fetch('/api/schedules')
      .then((r) => r.json())
      .then((j: { items: ScheduleItem[] }) => setItems(j.items ?? []))
      .catch(() => {});
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const runNow = async (item: ScheduleItem) => {
    const key = `${item.moduleId}:${item.id}`;
    setBusyKey(key);
    try {
      const res = await fetch(`/api/schedules/${encodeURIComponent(item.moduleId)}/${encodeURIComponent(item.id)}/run`, {
        method: 'POST',
      });
      const json = (await res.json()) as { items?: ScheduleItem[] };
      if (json.items) setItems(json.items);
      onChanged?.();
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <>
      <TopBar
        title="定时任务"
        badge={<AppStatusBadge tone="neutral" label={`${items.length} 项`} />}
        actions={
          <AppButton variant="outline" size="small" onClick={load}>
            <RefreshCw size={13} />
            刷新
          </AppButton>
        }
      />

      <div className="workspace-body">
        <AppCard flush>
          {items.length === 0 ? (
            <div style={{ padding: 20 }}>
              <AppEmptyState
                framed={false}
                icon={<CalendarClock size={22} />}
                title="暂无定时任务"
                description="模块注册定时调度后会自动汇总到这里。"
              />
            </div>
          ) : (
            <div className="app-table-wrap">
              <table className="app-table">
                <thead>
                  <tr>
                    <th>任务</th>
                    <th>所属模块</th>
                    <th>周期</th>
                    <th>状态</th>
                    <th>最近执行</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((item) => {
                    const key = `${item.moduleId}:${item.id}`;
                    return (
                      <tr key={key}>
                        <td>
                          <div style={{ fontWeight: 500 }}>{item.description}</div>
                          <div className="mono-text" style={{ color: 'var(--ds-icon-muted)' }}>
                            {item.id}
                          </div>
                        </td>
                        <td style={{ whiteSpace: 'nowrap' }}>{item.moduleName}</td>
                        <td className="tabular-nums" style={{ whiteSpace: 'nowrap' }}>{formatInterval(item.intervalMs)}</td>
                        <td style={{ whiteSpace: 'nowrap' }}>
                          <AppStatusBadge tone={item.enabled ? 'success' : 'neutral'} label={item.enabled ? '运行中' : '模块已停'} />
                        </td>
                        <td className="tabular-nums" style={{ color: 'var(--ds-muted)', whiteSpace: 'nowrap' }}>
                          {item.lastRunAt ? new Date(item.lastRunAt).toLocaleString('zh-CN') : '未执行'}
                        </td>
                        <td style={{ whiteSpace: 'nowrap' }}>
                          <AppButton
                            size="small"
                            disabled={busyKey === key || !item.enabled}
                            onClick={() => void runNow(item)}
                          >
                            <Play size={12} />
                            {busyKey === key ? '执行中' : '立即执行'}
                          </AppButton>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </AppCard>
      </div>
    </>
  );
};

export default {
  navPages: {
    '/schedules': SchedulesPage,
  },
};
