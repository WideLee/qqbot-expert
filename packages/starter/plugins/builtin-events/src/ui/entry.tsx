import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Activity, Copy, RefreshCw, Trash2 } from 'lucide-react';
import {
  AppButton,
  AppCard,
  AppDrawer,
  AppEmptyState,
  AppPillTabs,
  AppStatusBadge,
  SearchInput,
  TopBar,
} from '@/components/index';

interface EventItem {
  id: string;
  receivedAt: string;
  category: 'platform' | 'business';
  eventType: string;
  sceneType?: string;
  sceneId?: string;
  actorName?: string;
  summary: string;
  matchedModule?: string;
  decision: 'replied' | 'ignored' | 'degraded' | 'failed' | 'recorded';
  outboundMsgId?: string;
  errCode?: number | null;
  traceId?: string;
  latencyMs?: number;
  diagnosis?: string;
  payload?: unknown;
}

const DECISION_TABS = [
  { value: 'all', label: '全部' },
  { value: 'replied', label: '已回复' },
  { value: 'recorded', label: '业务' },
  { value: 'degraded', label: '降级' },
  { value: 'failed', label: '失败' },
  { value: 'ignored', label: '忽略' },
] as const;

const DECISION_META: Record<string, { tone: 'success' | 'warning' | 'error' | 'info' | 'neutral'; label: string }> = {
  replied: { tone: 'success', label: '已回复' },
  ignored: { tone: 'neutral', label: '已忽略' },
  degraded: { tone: 'warning', label: '已降级' },
  failed: { tone: 'error', label: '失败' },
  recorded: { tone: 'info', label: '业务' },
};

const EventInspectorBody: React.FC<{ item: EventItem }> = ({ item }) => {
  const [copied, setCopied] = useState(false);
  const meta = DECISION_META[item.decision] ?? DECISION_META.recorded;

  const copyTrace = () => {
    if (!item.traceId) return;
    void navigator.clipboard?.writeText(item.traceId);
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };

  return (
    <>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <span className="mono-text" style={{ fontWeight: 600 }}>
          {item.eventType}
        </span>
        <AppStatusBadge tone={meta.tone} label={meta.label} />
      </div>

      {item.diagnosis && <div className="app-alert warning">{item.diagnosis}</div>}

      <div className="kv-list">
        <div className="kv-row">
          <span className="kv-key">时间</span>
          <span className="kv-val">{new Date(item.receivedAt).toLocaleString('zh-CN')}</span>
        </div>
        {item.matchedModule && (
          <div className="kv-row">
            <span className="kv-key">处理模块</span>
            <span className="kv-val">{item.matchedModule}</span>
          </div>
        )}
        {item.latencyMs !== undefined && (
          <div className="kv-row">
            <span className="kv-key">耗时</span>
            <span className="kv-val">{item.latencyMs} ms</span>
          </div>
        )}
        {item.errCode ? (
          <div className="kv-row">
            <span className="kv-key">错误码</span>
            <span className="kv-val mono-text" style={{ color: 'var(--ds-error)' }}>
              {item.errCode}
            </span>
          </div>
        ) : null}
        {item.traceId && (
          <div className="kv-row">
            <span className="kv-key">Trace ID</span>
            <button type="button" className="btn ghost inline mono-text" onClick={copyTrace}>
              {item.traceId.slice(0, 14)}…
              <Copy size={12} />
              {copied ? '已复制' : ''}
            </button>
          </div>
        )}
      </div>

      <div>
        <div className="field-label" style={{ marginBottom: 6 }}>
          摘要
        </div>
        <div style={{ fontSize: 13 }}>{item.summary}</div>
      </div>

      <div>
        <div className="field-label" style={{ marginBottom: 6 }}>
          Payload
        </div>
        <pre className="code-block">{JSON.stringify(item.payload ?? {}, null, 2)}</pre>
      </div>
    </>
  );
};

export const EventsPage: React.FC<{
  initialSelectedId?: string | null;
  onClearSelectedId?: () => void;
  onChanged?: () => void;
}> = ({ initialSelectedId, onClearSelectedId, onChanged }) => {
  const [filter, setFilter] = useState<(typeof DECISION_TABS)[number]['value']>('all');
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<EventItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(initialSelectedId ?? null);
  const [drawerOpen, setDrawerOpen] = useState(false);

  const load = useCallback(() => {
    const qs = filter === 'all' ? '?limit=150' : `?decision=${filter}&limit=150`;
    void fetch(`/api/events${qs}`)
      .then((r) => r.json())
      .then((json: { items: EventItem[] }) => {
        const list = json.items ?? [];
        const hasInitial = Boolean(initialSelectedId && list.some((e) => e.id === initialSelectedId));
        setItems(list);
        setSelectedId((prev) => {
          if (hasInitial && initialSelectedId) return initialSelectedId;
          if (prev && list.some((e) => e.id === prev)) return prev;
          return list[0]?.id ?? null;
        });
        if (hasInitial) onClearSelectedId?.();
      })
      .catch(() => {});
  }, [filter, initialSelectedId, onClearSelectedId]);

  useEffect(() => {
    load();
  }, [load]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (ev) =>
        ev.eventType.toLowerCase().includes(q) ||
        ev.summary.toLowerCase().includes(q) ||
        (ev.actorName ?? '').toLowerCase().includes(q) ||
        (ev.traceId ?? '').toLowerCase().includes(q),
    );
  }, [items, query]);

  const selected = filtered.find((e) => e.id === selectedId) ?? filtered[0] ?? null;

  const handleClear = async () => {
    await fetch('/api/events', { method: 'DELETE' });
    setItems([]);
    setSelectedId(null);
    onChanged?.();
  };

  return (
    <>
      <TopBar
        title="事件与追踪"
        badge={<AppStatusBadge tone="neutral" label={`${filtered.length} 条`} />}
        actions={
          <>
            <AppButton variant="ghost" size="small" disabled={items.length === 0} onClick={() => void handleClear()}>
              <Trash2 size={13} />
              清空
            </AppButton>
            <AppButton variant="outline" size="small" onClick={load}>
              <RefreshCw size={13} />
              刷新
            </AppButton>
          </>
        }
      />

      <div className="workspace-body">
        <div className="toolbar">
          <AppPillTabs value={filter} options={[...DECISION_TABS]} onChange={setFilter} />
          <SearchInput value={query} onChange={setQuery} placeholder="搜事件 / 摘要 / Trace" />
        </div>

        <div className="split-pane">
          <AppCard flush>
            {filtered.length === 0 ? (
              <div style={{ padding: 20 }}>
                <AppEmptyState
                  framed={false}
                  icon={<Activity size={22} />}
                  title="暂无匹配事件"
                  description="切换筛选条件，或绑定 QQ 机器人后在群里发一条消息即可看到真实事件。"
                />
              </div>
            ) : (
              <div className="app-table-wrap">
                <table className="app-table">
                  <thead>
                    <tr>
                      <th>时间</th>
                      <th>事件</th>
                      <th>摘要</th>
                      <th>状态</th>
                      <th>耗时</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.map((ev) => {
                      const meta = DECISION_META[ev.decision] ?? DECISION_META.recorded;
                      const isSel = selected?.id === ev.id;
                      return (
                        <tr
                          key={ev.id}
                          className={`clickable ${isSel ? 'selected' : ''}`}
                          onClick={() => {
                            setSelectedId(ev.id);
                            if (window.innerWidth < 1080) setDrawerOpen(true);
                          }}
                        >
                          <td className="tabular-nums" style={{ whiteSpace: 'nowrap', color: 'var(--ds-muted)' }}>
                            {new Date(ev.receivedAt).toLocaleTimeString('zh-CN')}
                          </td>
                          <td className="mono-text" style={{ whiteSpace: 'nowrap' }}>
                            {ev.eventType}
                          </td>
                          <td className="ellipsis-cell">{ev.summary}</td>
                          <td>
                            <AppStatusBadge tone={meta.tone} label={meta.label} />
                          </td>
                          <td className="tabular-nums" style={{ color: 'var(--ds-muted)', whiteSpace: 'nowrap' }}>
                            {ev.latencyMs !== undefined ? `${ev.latencyMs}ms` : '-'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </AppCard>

          <aside className="inspector-panel">
            <div className="inspector-header">
              <span className="app-card-title">详情追踪</span>
              {selected && <span className="mono-text" style={{ color: 'var(--ds-icon-muted)' }}>{selected.id}</span>}
            </div>
            <div className="inspector-body">
              {selected ? (
                <EventInspectorBody item={selected} />
              ) : (
                <AppEmptyState framed={false} title="选择一条事件" description="点击左侧记录查看详情。" />
              )}
            </div>
          </aside>
        </div>

        <AppDrawer open={drawerOpen && Boolean(selected)} title="事件详情" onClose={() => setDrawerOpen(false)}>
          {selected && <EventInspectorBody item={selected} />}
        </AppDrawer>
      </div>
    </>
  );
};

export default {
  navPages: {
    '/events': EventsPage,
  },
};
