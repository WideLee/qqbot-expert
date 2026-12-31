import React, { useEffect, useState } from 'react';
import { Coins, Download, MessageSquare, UserPlus, Users } from 'lucide-react';
import {
  AppCard,
  AppEmptyState,
  AppKpiGrid,
  AppPillTabs,
  AppStatusBadge,
  TopBar,
  usePluginSlots,
} from '@/components/index';
import { PluginErrorBoundary } from '@/components/PluginErrorBoundary';

interface AnalyticsData {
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
  trend: Array<{ label: string; c2c: number; group: number; botReply: number }>;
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

const RANGE_TABS = [
  { value: '7', label: '近 7 天' },
  { value: '14', label: '近 14 天' },
  { value: '30', label: '近 30 天' },
] as const;

const MessageTrendChart: React.FC<{ data: AnalyticsData['trend'] }> = ({ data }) => {
  const maxVal = Math.max(4, ...data.map((d) => Math.max(d.c2c, d.group, d.botReply)));
  const w = 600;
  const h = 178;
  const padL = 28;
  const padR = 14;
  const padT = 16;
  const padB = 26;
  const innerW = w - padL - padR;
  const innerH = h - padT - padB;
  const slotW = innerW / Math.max(data.length, 1);
  const barW = Math.min(14, slotW * 0.24);

  return (
    <svg viewBox={`0 0 ${w} ${h}`} style={{ width: '100%', height: 178, display: 'block' }} role="img" aria-label="消息与回复趋势">
      {[0, 0.5, 1].map((r) => {
        const y = padT + innerH * (1 - r);
        return (
          <g key={r}>
            <line x1={padL} y1={y} x2={w - padR} y2={y} stroke="var(--ds-divider)" strokeDasharray={r === 0 ? undefined : '3 3'} />
            <text x={padL - 6} y={y + 4} textAnchor="end" fontSize="11" fill="var(--ds-icon-muted)">
              {Math.round(maxVal * r)}
            </text>
          </g>
        );
      })}
      {data.map((b, i) => {
        const cx = padL + slotW * i + slotW / 2;
        const gh = (b.group / maxVal) * innerH;
        const ch = (b.c2c / maxVal) * innerH;
        const bh = (b.botReply / maxVal) * innerH;
        return (
          <g key={b.label}>
            <rect
              x={cx - barW * 1.6}
              y={padT + innerH - gh}
              width={barW}
              height={Math.max(gh, 2)}
              rx="3"
              fill="var(--ds-accent)"
              opacity={b.group > 0 ? 0.92 : 0.14}
            />
            <rect
              x={cx - barW * 0.5}
              y={padT + innerH - ch}
              width={barW}
              height={Math.max(ch, 2)}
              rx="3"
              fill="var(--ds-action-warning)"
              opacity={b.c2c > 0 ? 0.9 : 0.14}
            />
            <rect
              x={cx + barW * 0.6}
              y={padT + innerH - bh}
              width={barW}
              height={Math.max(bh, 2)}
              rx="3"
              fill="var(--ds-action-success)"
              opacity={b.botReply > 0 ? 0.9 : 0.14}
            />
            <text x={cx} y={h - 6} textAnchor="middle" fontSize="11" fill="var(--ds-muted)">
              {b.label}
            </text>
          </g>
        );
      })}
    </svg>
  );
};

export const AnalyticsPage: React.FC = () => {
  const { analyticsWidgets } = usePluginSlots();
  const [range, setRange] = useState<(typeof RANGE_TABS)[number]['value']>('7');
  const [data, setData] = useState<AnalyticsData | null>(null);

  useEffect(() => {
    void fetch(`/api/analytics?days=${range}`)
      .then((r) => r.json())
      .then((d: AnalyticsData) => setData(d))
      .catch(() => {});
  }, [range]);

  const g = data?.growth;
  const m = data?.messages;
  const q = data?.quality;
  const c = data?.cost;

  return (
    <>
      <TopBar
        title="数据统计"
        actions={
          <>
            <AppPillTabs value={range} options={[...RANGE_TABS]} onChange={setRange} />
            <a
              href={`/api/analytics/export.csv?days=${range}`}
              className="btn outline small"
              style={{ textDecoration: 'none' }}
            >
              <Download size={13} />
              导出 CSV
            </a>
          </>
        }
      />

      <div className="workspace-body">
        <AppKpiGrid
          items={[
            {
              label: `好友净增（+${g?.friendAdd ?? 0} / -${g?.friendDel ?? 0}）`,
              value: `${(g?.friendNet ?? 0) >= 0 ? '+' : ''}${g?.friendNet ?? 0}`,
              icon: <UserPlus size={15} />,
            },
            {
              label: `群聊净增（+${g?.groupAdd ?? 0} / -${g?.groupDel ?? 0}）`,
              value: `${(g?.groupNet ?? 0) >= 0 ? '+' : ''}${g?.groupNet ?? 0}`,
              icon: <Users size={15} />,
            },
            {
              label: `消息吞吐（收 ${m?.totalInbound ?? 0} / 发 ${m?.totalOutbound ?? 0}）`,
              value: (m?.totalInbound ?? 0) + (m?.totalOutbound ?? 0),
              icon: <MessageSquare size={15} />,
            },
            {
              label: `Token 消耗（${c?.llmCalls ?? 0} 次调用）`,
              value: (c?.totalTokens ?? 0).toLocaleString('zh-CN'),
              icon: <Coins size={15} />,
            },
          ]}
        />

        <div className="dashboard-grid">
          <AppCard
            title="消息与互动趋势"
            actions={
              <div className="row-actions" style={{ fontSize: 12, color: 'var(--ds-muted)' }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <span className="status-dot" style={{ background: 'var(--ds-accent)' }} />
                  群聊
                </span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <span className="status-dot" style={{ background: 'var(--ds-action-warning)' }} />
                  单聊
                </span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <span className="status-dot" style={{ background: 'var(--ds-action-success)' }} />
                  Bot 回复
                </span>
              </div>
            }
          >
            <MessageTrendChart
              data={
                data?.trend ??
                Array.from({ length: 7 }, (_, i) => ({ label: `T-${6 - i}`, c2c: 0, group: 0, botReply: 0 }))
              }
            />
          </AppCard>

          <AppCard title="互动质量与异常分布">
            <div className="kv-list">
              <div className="kv-row">
                <span className="kv-key">应答成功率</span>
                <span className="kv-val">{q?.replyRate ?? 100}%</span>
              </div>
              <div className="kv-row">
                <span className="kv-key">平均 / P50 耗时</span>
                <span className="kv-val">
                  {q?.avgLatencyMs ?? 0}ms / {q?.p50LatencyMs ?? 0}ms
                </span>
              </div>
              <div className="kv-row">
                <span className="kv-key">按钮交互触发</span>
                <span className="kv-val">{m?.interactions ?? 0} 次</span>
              </div>
              <div className="kv-row">
                <span className="kv-key">群成员进 / 退</span>
                <span className="kv-val">
                  +{g?.memberJoin ?? 0} / -{g?.memberLeave ?? 0}
                </span>
              </div>
              <div className="kv-row">
                <span className="kv-key">降级 / 失败</span>
                <span className="kv-val">
                  {q?.degradedCount ?? 0} / {q?.failedCount ?? 0}
                </span>
              </div>
            </div>

            {q && q.topErrors.length > 0 && (
              <div style={{ marginTop: 12, paddingTop: 10, borderTop: '1px solid var(--ds-divider)' }}>
                <div className="field-label" style={{ marginBottom: 6 }}>
                  高频错误码
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {q.topErrors.map((err) => (
                    <div key={err.errCode} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12 }}>
                      <span className="mono-text" style={{ color: 'var(--ds-error)' }}>
                        {err.errCode} · {err.title}
                      </span>
                      <AppStatusBadge tone="warning" label={`${err.count} 次`} />
                    </div>
                  ))}
                </div>
              </div>
            )}
          </AppCard>
        </div>

        <div className="dashboard-grid">
          <AppCard title="消息构成明细">
            <div className="kv-list">
              <div className="kv-row">
                <span className="kv-key">单聊消息（C2C）</span>
                <span className="kv-val">{m?.c2cInbound ?? 0}</span>
              </div>
              <div className="kv-row">
                <span className="kv-key">群内 @ 机器人</span>
                <span className="kv-val">{m?.groupAtInbound ?? 0}</span>
              </div>
              <div className="kv-row">
                <span className="kv-key">群内普通消息</span>
                <span className="kv-val">{m?.groupNormalInbound ?? 0}</span>
              </div>
              <div className="kv-row">
                <span className="kv-key">机器人发出消息</span>
                <span className="kv-val">{m?.totalOutbound ?? 0}</span>
              </div>
              <div className="kv-row">
                <span className="kv-key">Prompt / Completion Token</span>
                <span className="kv-val">
                  {(c?.promptTokens ?? 0).toLocaleString('zh-CN')} / {(c?.completionTokens ?? 0).toLocaleString('zh-CN')}
                </span>
              </div>
            </div>
          </AppCard>

          <AppCard title="活跃群聊 Top 5" flush={Boolean(data && data.topGroups.length > 0)}>
            {!data || data.topGroups.length === 0 ? (
              <AppEmptyState framed={false} title="暂无群聊数据" />
            ) : (
              <div className="app-table-wrap">
                <table className="app-table">
                  <thead>
                    <tr>
                      <th>群聊</th>
                      <th>消息数</th>
                      <th>总结</th>
                      <th>主动</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.topGroups.map((tg) => (
                      <tr key={tg.groupOpenid}>
                        <td style={{ fontWeight: 500 }}>{tg.name}</td>
                        <td className="tabular-nums">{tg.messageCount}</td>
                        <td className="tabular-nums">{tg.summaryCount}</td>
                        <td>
                          <AppStatusBadge
                            tone={tg.proactiveEnabled ? 'success' : 'warning'}
                            label={tg.proactiveEnabled ? '已开' : '未开'}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </AppCard>
        </div>

        <AppCard title="活跃用户 Top 5（单聊）" flush={Boolean(data && data.topUsers.length > 0)}>
          {!data || data.topUsers.length === 0 ? (
            <AppEmptyState framed={false} title="暂无单聊用户数据" />
          ) : (
            <div className="app-table-wrap">
              <table className="app-table">
                <thead>
                  <tr>
                    <th>用户</th>
                    <th>OpenID</th>
                    <th>消息数</th>
                    <th>最近活跃</th>
                  </tr>
                </thead>
                <tbody>
                  {data.topUsers.map((u) => (
                    <tr key={u.userOpenid}>
                      <td style={{ fontWeight: 500 }}>{u.nickname}</td>
                      <td className="mono-text" style={{ color: 'var(--ds-icon-muted)' }}>
                        {u.userOpenid}
                      </td>
                      <td className="tabular-nums">{u.messageCount}</td>
                      <td className="tabular-nums" style={{ color: 'var(--ds-muted)', whiteSpace: 'nowrap' }}>
                        {new Date(u.lastActiveAt).toLocaleString('zh-CN')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </AppCard>

        {analyticsWidgets.map((w) => {
          const WidgetComp = w.component;
          return (
            <PluginErrorBoundary key={`${w.pluginId}:${w.widgetId}`} pluginId={w.pluginId}>
              <WidgetComp />
            </PluginErrorBoundary>
          );
        })}
      </div>
    </>
  );
};

export default {
  navPages: {
    '/analytics': AnalyticsPage,
  },
};
