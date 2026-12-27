import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Coins, Download, Eye, FileText, Image as ImageIcon, Play, Users } from 'lucide-react';
import {
  AppButton,
  AppCard,
  AppDrawer,
  AppEmptyState,
  AppInput,
  AppKpiGrid,
  AppPillTabs,
  AppStatusBadge,
  AppSwitch,
  AppTextarea,
  SecretInput,
  TopBar,
} from '../../../../packages/starter/web/components/index';

interface SummaryOverview {
  groupCount: number;
  summaryCount: number;
  posterCount: number;
  totalTokens: number;
}

interface SummaryGroupItem {
  groupOpenid: string;
  name: string;
  active: boolean;
  recvScope: string;
  proactiveEnabled: boolean;
  bufferedMessages: number;
  summaryCount: number;
  scheduleEnabled: boolean;
  scheduleTime: string;
}

interface SummaryItem {
  id: string;
  groupOpenid: string;
  groupName: string;
  title: string;
  tldr: string;
  highlights: string[];
  mood: string;
  messageCount: number;
  participantCount: number;
  posterUrl: string;
  posterFilename: string;
  model: string;
  totalTokens: number;
  trigger: string;
  createdAt: string;
}

interface ModuleConfigState {
  systemPrompt: string;
  model: string;
  apiBaseUrl: string;
  posterTitlePrefix: string;
  maxMessagesPerSummary: number;
  apiKeyConfigured: boolean;
  apiKeyMasked: string;
}

const TABS = [
  { value: 'gallery', label: '海报画廊' },
  { value: 'groups', label: '群聊定时' },
  { value: 'config', label: '模型与 Prompt' },
] as const;

export const GroupSummaryPage: React.FC = () => {
  const [tab, setTab] = useState<(typeof TABS)[number]['value']>('gallery');
  const [overview, setOverview] = useState<SummaryOverview>({
    groupCount: 0,
    summaryCount: 0,
    posterCount: 0,
    totalTokens: 0,
  });
  const [groups, setGroups] = useState<SummaryGroupItem[]>([]);
  const [summaries, setSummaries] = useState<SummaryItem[]>([]);
  const [selectedSummary, setSelectedSummary] = useState<SummaryItem | null>(null);
  const [config, setConfig] = useState<ModuleConfigState | null>(null);
  const [apiKeyDraft, setApiKeyDraft] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [busyGroup, setBusyGroup] = useState<string | null>(null);

  const loadAll = useCallback(() => {
    void fetch('/api/modules/group-summary/overview')
      .then((r) => r.json())
      .then(setOverview)
      .catch(() => {});
    void fetch('/api/modules/group-summary/groups')
      .then((r) => r.json())
      .then((j: { items: SummaryGroupItem[] }) => setGroups(j.items ?? []))
      .catch(() => {});
    void fetch('/api/modules/group-summary/summaries')
      .then((r) => r.json())
      .then((j: { items: SummaryItem[] }) => setSummaries(j.items ?? []))
      .catch(() => {});
    void fetch('/api/modules/group-summary/config')
      .then((r) => r.json())
      .then(setConfig)
      .catch(() => {});
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const triggerManual = async (groupOpenid: string) => {
    setBusyGroup(groupOpenid);
    setNotice(null);
    try {
      await fetch('/api/modules/group-summary/trigger', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ groupOpenid, sendToQQ: false }),
      });
      setNotice('已生成新总结与海报');
      loadAll();
    } finally {
      setBusyGroup(null);
    }
  };

  const toggleSchedule = async (group: SummaryGroupItem) => {
    await fetch(`/api/modules/group-summary/groups/${encodeURIComponent(group.groupOpenid)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scheduleEnabled: !group.scheduleEnabled,
        scheduleTime: group.scheduleTime,
      }),
    });
    loadAll();
  };

  const saveConfig = async () => {
    if (!config) return;
    const res = await fetch('/api/modules/group-summary/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemPrompt: config.systemPrompt,
        model: config.model,
        apiBaseUrl: config.apiBaseUrl,
        posterTitlePrefix: config.posterTitlePrefix,
        apiKey: apiKeyDraft.trim() || undefined,
      }),
    });
    const updated = (await res.json()) as ModuleConfigState;
    setConfig(updated);
    setApiKeyDraft('');
    setNotice('模型与 Prompt 已保存');
  };

  return (
    <>
      <TopBar
        title="群聊总结与海报"
        badge={<AppStatusBadge tone="info" label="v0.1.0" />}
        actions={
          tab === 'config' ? (
            <AppButton variant="primary" size="small" onClick={() => void saveConfig()}>
              保存配置
            </AppButton>
          ) : (
            <AppPillTabs value={tab} options={[...TABS]} onChange={setTab} />
          )
        }
      />

      <div className="workspace-body">
        {tab === 'config' && (
          <div className="toolbar">
            <AppPillTabs value={tab} options={[...TABS]} onChange={setTab} />
          </div>
        )}

        {notice && (
          <div className="app-alert success">
            <CheckCircle2 size={15} style={{ marginTop: 1, flex: 'none' }} />
            <span>{notice}</span>
          </div>
        )}

        <AppKpiGrid
          items={[
            { label: '接入群聊', value: overview.groupCount, icon: <Users size={15} /> },
            { label: '总结次数', value: overview.summaryCount, icon: <FileText size={15} /> },
            { label: 'Token 消耗', value: overview.totalTokens.toLocaleString('zh-CN'), icon: <Coins size={15} /> },
            { label: '生成海报', value: overview.posterCount, icon: <ImageIcon size={15} /> },
          ]}
        />

        {tab === 'gallery' && (
          <AppCard title="历史海报" borderlessHeader={summaries.length === 0}>
            {summaries.length === 0 ? (
              <AppEmptyState
                framed={false}
                icon={<ImageIcon size={22} />}
                title="暂无海报"
                description="绑定 QQ 机器人并拉进群后，在群内 @机器人 发送「总结」即可生成第一张海报。"
              />
            ) : (
              <div className="poster-grid">
                {summaries.map((item) => (
                  <div key={item.id} className="poster-card">
                    <img
                      src={item.posterUrl}
                      alt={item.title}
                      className="poster-thumb"
                      onClick={() => setSelectedSummary(item)}
                    />
                    <div className="poster-meta">
                      <div className="poster-title">{item.title}</div>
                      <div className="poster-sub">
                        {item.groupName} · {item.messageCount} 条 · {item.totalTokens} tok
                      </div>
                      <div className="poster-actions">
                        <AppButton size="small" onClick={() => setSelectedSummary(item)}>
                          <Eye size={12} />
                          预览
                        </AppButton>
                        <a
                          href={item.posterUrl}
                          download={item.posterFilename}
                          className="btn outline small"
                          style={{ textDecoration: 'none' }}
                        >
                          <Download size={12} />
                          下载
                        </a>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </AppCard>
        )}

        {tab === 'groups' && (
          <AppCard flush>
            {groups.length === 0 ? (
              <div style={{ padding: 20 }}>
                <AppEmptyState framed={false} title="暂无群聊" description="机器人入群后自动出现在这里。" />
              </div>
            ) : (
              <div className="app-table-wrap">
                <table className="app-table">
                  <thead>
                    <tr>
                      <th>群聊</th>
                      <th>已收录</th>
                      <th>总结数</th>
                      <th>主动发言</th>
                      <th>每日定时</th>
                      <th>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {groups.map((g) => (
                      <tr key={g.groupOpenid}>
                        <td>
                          <div style={{ fontWeight: 500 }}>{g.name}</div>
                          <div className="mono-text" style={{ color: 'var(--ds-icon-muted)' }}>
                            {g.groupOpenid}
                          </div>
                        </td>
                        <td className="tabular-nums">{g.bufferedMessages}</td>
                        <td className="tabular-nums">{g.summaryCount}</td>
                        <td>
                          <AppStatusBadge
                            tone={g.proactiveEnabled ? 'success' : 'warning'}
                            label={g.proactiveEnabled ? '已开启' : '未开启'}
                          />
                        </td>
                        <td>
                          <div className="row-actions">
                            <AppSwitch
                              checked={g.scheduleEnabled}
                              ariaLabel={`${g.name} 每日定时`}
                              onChange={() => void toggleSchedule(g)}
                            />
                            <span className="tabular-nums" style={{ fontSize: 12, color: 'var(--ds-muted)' }}>
                              {g.scheduleTime}
                            </span>
                          </div>
                        </td>
                        <td>
                          <AppButton
                            size="small"
                            disabled={busyGroup === g.groupOpenid}
                            onClick={() => void triggerManual(g.groupOpenid)}
                          >
                            <Play size={12} />
                            立即总结
                          </AppButton>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </AppCard>
        )}

        {tab === 'config' && config && (
          <AppCard title="模型与 Prompt">
            <div className="setting-row">
              <div className="setting-row-info">
                <div className="setting-row-label">海报标题</div>
                <div className="setting-row-help">左上角主标</div>
              </div>
              <div className="setting-row-control">
                <AppInput
                  value={config.posterTitlePrefix}
                  maxLength={16}
                  showCounter
                  onChange={(v) => setConfig({ ...config, posterTitlePrefix: v })}
                />
              </div>
            </div>

            <div className="setting-row">
              <div className="setting-row-info">
                <div className="setting-row-label">接口与模型</div>
                <div className="setting-row-help">支持 OpenAI 兼容接口</div>
              </div>
              <div className="setting-row-control" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <AppInput
                  value={config.apiBaseUrl}
                  onChange={(v) => setConfig({ ...config, apiBaseUrl: v })}
                  placeholder="https://api.deepseek.com/v1"
                />
                <AppInput
                  value={config.model}
                  onChange={(v) => setConfig({ ...config, model: v })}
                  placeholder="deepseek-chat"
                />
              </div>
            </div>

            <div className="setting-row">
              <div className="setting-row-info">
                <div className="setting-row-label">API Key</div>
                <div className="setting-row-help">未填时使用离线 Mock 摘要</div>
              </div>
              <div className="setting-row-control">
                <SecretInput
                  value={apiKeyDraft}
                  onChange={setApiKeyDraft}
                  configured={config.apiKeyConfigured}
                  masked={config.apiKeyMasked}
                />
              </div>
            </div>

            <div className="setting-row">
              <div className="setting-row-info">
                <div className="setting-row-label">系统 Prompt</div>
                <div className="setting-row-help">下一次总结生效</div>
              </div>
              <div className="setting-row-control">
                <AppTextarea
                  rows={5}
                  maxLength={600}
                  value={config.systemPrompt}
                  onChange={(v) => setConfig({ ...config, systemPrompt: v })}
                />
              </div>
            </div>
          </AppCard>
        )}

        <AppDrawer
          open={Boolean(selectedSummary)}
          title={selectedSummary?.title ?? '海报详情'}
          onClose={() => setSelectedSummary(null)}
        >
          {selectedSummary && (
            <>
              <img
                src={selectedSummary.posterUrl}
                alt={selectedSummary.title}
                style={{
                  width: '100%',
                  borderRadius: 'var(--ds-dialog-content-radius)',
                  border: '1px solid var(--ds-divider)',
                }}
              />
              <div className="row-actions">
                <a
                  href={selectedSummary.posterUrl}
                  download={selectedSummary.posterFilename}
                  className="btn primary"
                  style={{ textDecoration: 'none' }}
                >
                  <Download size={14} />
                  下载 PNG
                </a>
              </div>
              <div>
                <div className="field-label" style={{ marginBottom: 4 }}>
                  摘要
                </div>
                <p style={{ fontSize: 13, color: 'var(--ds-muted)' }}>{selectedSummary.tldr}</p>
              </div>
              <div>
                <div className="field-label" style={{ marginBottom: 4 }}>
                  核心要点
                </div>
                <ul style={{ paddingLeft: 18, fontSize: 13, display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {selectedSummary.highlights.map((h, i) => (
                    <li key={i}>{h}</li>
                  ))}
                </ul>
              </div>
            </>
          )}
        </AppDrawer>
      </div>
    </>
  );
};
