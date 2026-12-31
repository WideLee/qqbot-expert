import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cloud,
  ExternalLink,
  KeyRound,
  Link2,
  Puzzle,
  QrCode,
  RefreshCw,
  Shield,
  Sparkles,
} from 'lucide-react';
import { AppButton, AppCard, AppInput, AppPillTabs, AppStatusBadge, SecretInput, TopBar } from '../components/index';
import { PluginErrorBoundary } from '../components/PluginErrorBoundary';
import { usePluginSlots } from '../components/PluginSlotsContext';

type TransportMode = 'mock' | 'websocket' | 'webhook';
type SectionTab = 'qq' | 'llm' | 'cloud' | 'security' | (string & {});
type QrState = 'idle' | 'loading' | 'waiting' | 'expired' | 'error';

interface SettingsState {
  appId: string;
  transportMode: TransportMode;
  llmBaseUrl: string;
  llmModel: string;
  webhookPath: string;
  appSecretConfigured: boolean;
  appSecretMasked: string;
}

const MODE_OPTIONS: Array<{ value: TransportMode; label: string }> = [
  { value: 'mock', label: 'Mock' },
  { value: 'websocket', label: 'WebSocket' },
  { value: 'webhook', label: 'Webhook' },
];

const NAV_ITEMS: Array<{ id: SectionTab; label: string; icon: React.ReactNode }> = [
  { id: 'qq', label: 'QQ 接入', icon: <Link2 size={14} /> },
  { id: 'llm', label: '模型服务', icon: <Sparkles size={14} /> },
  { id: 'cloud', label: 'CloudBase 上云', icon: <Cloud size={14} /> },
  { id: 'security', label: '安全与凭证', icon: <Shield size={14} /> },
];

export const SettingsPage: React.FC<{ onChanged?: () => void }> = ({ onChanged }) => {
  const { settingsTabs } = usePluginSlots();
  const [section, setSection] = useState<SectionTab>('qq');
  const [state, setState] = useState<SettingsState | null>(null);
  const [appId, setAppId] = useState('');
  const [appSecret, setAppSecret] = useState('');
  const [mode, setMode] = useState<TransportMode>('mock');
  const [llmBaseUrl, setLlmBaseUrl] = useState('https://api.deepseek.com/v1');
  const [llmModel, setLlmModel] = useState('deepseek-chat');
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  const [qrState, setQrState] = useState<QrState>('idle');
  const [qrTaskId, setQrTaskId] = useState<string | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [qrConnectUrl, setQrConnectUrl] = useState<string | null>(null);
  const [qrError, setQrError] = useState<string | null>(null);
  const pollTimerRef = useRef<number | null>(null);

  const [expQr, setExpQr] = useState<{
    loading: boolean;
    botName?: string;
    shareUrl?: string;
    qrDataUrl?: string;
    mode?: string;
    error?: string;
  }>({ loading: false });

  const loadExperienceQr = async () => {
    setExpQr((prev) => ({ ...prev, loading: true, error: undefined }));
    try {
      const res = await fetch('/api/bot/share-qr');
      const data = (await res.json()) as {
        ok?: boolean;
        botName?: string;
        shareUrl?: string;
        qrDataUrl?: string;
        mode?: string;
        error?: string;
      };
      if (!res.ok || !data.ok || !data.qrDataUrl) {
        setExpQr({ loading: false, error: data.error || '暂时无法获取分享二维码' });
        return;
      }
      setExpQr({
        loading: false,
        botName: data.botName,
        shareUrl: data.shareUrl,
        qrDataUrl: data.qrDataUrl,
        mode: data.mode,
      });
    } catch (err) {
      setExpQr({
        loading: false,
        error: err instanceof Error ? err.message : '网络异常，无法获取体验二维码',
      });
    }
  };

  const clearPollTimer = () => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  };

  useEffect(() => {
    void fetch('/api/settings')
      .then((r) => r.json())
      .then((data: SettingsState) => {
        setState(data);
        setAppId(data.appId ?? '');
        setMode(data.transportMode ?? 'mock');
        setLlmBaseUrl(data.llmBaseUrl ?? 'https://api.deepseek.com/v1');
        setLlmModel(data.llmModel ?? 'deepseek-chat');
        if ((data.appId && data.appSecretConfigured) || data.transportMode === 'mock') {
          void loadExperienceQr();
        }
      })
      .catch(() => {});
    return () => clearPollTimer();
  }, []);

  const handleCancelQr = async () => {
    clearPollTimer();
    const taskId = qrTaskId;
    setQrState('idle');
    setQrTaskId(null);
    setQrDataUrl(null);
    setQrConnectUrl(null);
    setQrError(null);
    if (taskId) {
      void fetch('/api/auth/qr/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ taskId }),
      }).catch(() => {});
    }
  };

  const handleStartQr = async () => {
    clearPollTimer();
    setQrState('loading');
    setQrError(null);
    setSavedNotice(null);
    try {
      const res = await fetch('/api/auth/qr/start', { method: 'POST' });
      const data = (await res.json()) as {
        ok?: boolean;
        taskId?: string;
        connectUrl?: string;
        qrDataUrl?: string;
        error?: string;
      };
      if (!res.ok || !data.taskId || !data.qrDataUrl) {
        setQrState('error');
        setQrError(data.error || '生成绑定二维码失败，请稍后重试');
        return;
      }

      const taskId = data.taskId;
      setQrTaskId(taskId);
      setQrDataUrl(data.qrDataUrl);
      setQrConnectUrl(data.connectUrl ?? null);
      setQrState('waiting');

      pollTimerRef.current = window.setInterval(() => {
        void (async () => {
          try {
            const pRes = await fetch(`/api/auth/qr/poll?taskId=${encodeURIComponent(taskId)}`);
            const pData = (await pRes.json()) as {
              status: 'pending' | 'completed' | 'expired' | 'missing';
              appId?: string;
              appSecretMasked?: string;
              error?: string;
            };
            if (pData.status === 'completed' && pData.appId) {
              clearPollTimer();
              setQrState('idle');
              setQrTaskId(null);
              setQrDataUrl(null);
              setQrConnectUrl(null);
              setAppId(pData.appId);
              setMode('websocket');
              setState((prev) =>
                prev
                  ? {
                      ...prev,
                      appId: pData.appId!,
                      transportMode: 'websocket',
                      appSecretConfigured: true,
                      appSecretMasked: pData.appSecretMasked ?? prev.appSecretMasked,
                    }
                  : prev,
              );
              setSavedNotice(`扫码绑定成功（AppID: ${pData.appId}），已自动保存凭证并切换到 WebSocket 模式`);
              void loadExperienceQr();
              onChanged?.();
            } else if (pData.status === 'expired' || pData.status === 'missing') {
              clearPollTimer();
              setQrState('expired');
              setQrTaskId(null);
            }
          } catch {
            // Transient poll error; keep polling
          }
        })();
      }, 2000);
    } catch (err) {
      setQrState('error');
      setQrError(err instanceof Error ? err.message : '网络异常，无法连接扫码服务');
    }
  };

  const handleSave = async () => {
    setSaving(true);
    setSavedNotice(null);
    try {
      const res = await fetch('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          appId,
          appSecret: appSecret.trim() || undefined,
          transportMode: mode,
          llmBaseUrl,
          llmModel,
        }),
      });
      const json = (await res.json()) as SettingsState;
      setState(json);
      setAppSecret('');
      setSavedNotice('已保存并重新加载连接');
      onChanged?.();
    } finally {
      setSaving(false);
    }
  };

  const activePluginTab = settingsTabs.find((t) => `plugin:${t.pluginId}:${t.tabId}` === section) ?? null;

  useEffect(() => {
    const isCore = section === 'qq' || section === 'llm' || section === 'cloud' || section === 'security';
    if (!isCore && !activePluginTab) {
      setSection('qq');
    }
  }, [section, activePluginTab]);

  if (!state) return null;

  return (
    <>
      <TopBar
        title="系统设置"
        badge={
          <AppStatusBadge
            tone={state.appSecretConfigured && state.appId ? 'success' : 'neutral'}
            label={state.appSecretConfigured && state.appId ? '凭证已就绪' : '待配置'}
          />
        }
        actions={
          (section === 'qq' || section === 'llm') && (
            <AppButton variant="primary" size="small" disabled={saving} onClick={() => void handleSave()}>
              {saving ? '保存中…' : '保存更改'}
            </AppButton>
          )
        }
      />

      <div className="workspace-body">
        {savedNotice && (
          <div className="app-alert success">
            <CheckCircle2 size={15} style={{ marginTop: 1, flex: 'none' }} />
            <span>{savedNotice}</span>
          </div>
        )}

        <div className="settings-layout">
          <nav className="settings-nav" aria-label="设置分组">
            {NAV_ITEMS.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`sidebar-item ${section === item.id ? 'active' : ''}`}
                onClick={() => setSection(item.id)}
              >
                <span className="sidebar-item-left">
                  {item.icon}
                  <span>{item.label}</span>
                </span>
              </button>
            ))}
            {settingsTabs.length > 0 && (
              <div className="sidebar-group-label" style={{ marginTop: 8 }}>
                插件设置
              </div>
            )}
            {settingsTabs.map((tab) => {
              const tabKey = `plugin:${tab.pluginId}:${tab.tabId}`;
              return (
                <button
                  key={tabKey}
                  type="button"
                  className={`sidebar-item ${section === tabKey ? 'active' : ''}`}
                  onClick={() => setSection(tabKey)}
                >
                  <span className="sidebar-item-left">
                    <Puzzle size={14} />
                    <span>{tab.label}</span>
                  </span>
                </button>
              );
            })}
          </nav>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            {section === 'qq' && (
              <>
                <AppCard
                  title="手机 QQ 扫码一键授权"
                  actions={<AppStatusBadge tone="info" label="免手动复制密钥" />}
                >
                  {qrState === 'idle' && (
                    <div className="setting-row" style={{ borderBottom: 'none', paddingBottom: 4 }}>
                      <div className="setting-row-info">
                        <div className="setting-row-label">快速创建或绑定机器人</div>
                        <div className="setting-row-help">
                          手机 QQ 扫码后自动加密下发 AppID 与 AppSecret（也可在终端运行 npm run login）
                        </div>
                      </div>
                      <div className="setting-row-control">
                        <AppButton variant="primary" onClick={() => void handleStartQr()}>
                          <QrCode size={14} />
                          <span>生成绑定二维码</span>
                        </AppButton>
                      </div>
                    </div>
                  )}

                  {qrState === 'loading' && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '12px 0' }}>
                      <AppStatusBadge tone="info" label="正在申请二维码…" />
                    </div>
                  )}

                  {qrState === 'waiting' && qrDataUrl && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 18, padding: '6px 0' }}>
                      <div
                        style={{
                          padding: 8,
                          flex: 'none',
                          border: '1px solid var(--ds-border)',
                          borderRadius: 'var(--ds-group-radius)',
                          background: 'var(--ds-surface)',
                          lineHeight: 0,
                        }}
                      >
                        <img
                          src={qrDataUrl}
                          alt="QQ 扫码绑定二维码"
                          width={160}
                          height={160}
                          style={{ display: 'block', borderRadius: 'var(--ds-radius)' }}
                        />
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, flex: 1, minWidth: 180 }}>
                        <AppStatusBadge tone="warning" label="等待手机 QQ 扫码…" />
                        <div className="setting-row-help">
                          打开手机 QQ 扫一扫确认创建或选择机器人，完成后会自动保存并切换为 WebSocket 直连。
                        </div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                          {qrConnectUrl && (
                            <a
                              href={qrConnectUrl}
                              target="_blank"
                              rel="noreferrer"
                              style={{ textDecoration: 'none' }}
                            >
                              <AppButton variant="outline" size="small">
                                <ExternalLink size={13} />
                                <span>打开授权页</span>
                              </AppButton>
                            </a>
                          )}
                          <AppButton variant="outline" size="small" onClick={() => void handleStartQr()}>
                            <RefreshCw size={13} />
                            <span>刷新二维码</span>
                          </AppButton>
                          <AppButton variant="text" size="small" onClick={() => void handleCancelQr()}>
                            <span>取消</span>
                          </AppButton>
                        </div>
                      </div>
                    </div>
                  )}

                  {qrState === 'expired' && (
                    <div className="app-alert warning" style={{ alignItems: 'center', justifyContent: 'space-between' }}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        <AlertTriangle size={15} />
                        <span>二维码已过期，请重新生成后再扫码。</span>
                      </span>
                      <AppButton variant="outline" size="small" onClick={() => void handleStartQr()}>
                        <RefreshCw size={13} />
                        <span>重新生成</span>
                      </AppButton>
                    </div>
                  )}

                  {qrState === 'error' && (
                    <div className="app-alert warning" style={{ alignItems: 'center', justifyContent: 'space-between' }}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        <AlertTriangle size={15} />
                        <span>{qrError || '生成二维码失败'}</span>
                      </span>
                      <AppButton variant="outline" size="small" onClick={() => void handleStartQr()}>
                        <RefreshCw size={13} />
                        <span>重试</span>
                      </AppButton>
                    </div>
                  )}
                </AppCard>

                <AppCard
                  title="手机 QQ 扫码体验机器人"
                  actions={
                    <AppStatusBadge
                      tone={expQr.mode === 'mock' ? 'neutral' : expQr.qrDataUrl ? 'success' : 'info'}
                      label={expQr.mode === 'mock' ? '模拟预览链接' : expQr.qrDataUrl ? '扫码即聊/拉群' : '待生成'}
                    />
                  }
                >
                  {expQr.qrDataUrl ? (
                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 18, padding: '6px 0' }}>
                      <div
                        style={{
                          padding: 8,
                          flex: 'none',
                          border: '1px solid var(--ds-border)',
                          borderRadius: 'var(--ds-group-radius)',
                          background: 'var(--ds-surface)',
                          lineHeight: 0,
                        }}
                      >
                        <img
                          src={expQr.qrDataUrl}
                          alt="手机 QQ 扫码体验机器人"
                          width={160}
                          height={160}
                          style={{ display: 'block', borderRadius: 'var(--ds-radius)' }}
                        />
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, flex: 1, minWidth: 180 }}>
                        <div className="setting-row-label">{expQr.botName || state.appId || 'QQBot 演练助手'}</div>
                        <div className="setting-row-help">
                          手机 QQ 扫码即可私聊体验，或将机器人拉进你当群主的群。
                        </div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                          {expQr.shareUrl && (
                            <a
                              href={expQr.shareUrl}
                              target="_blank"
                              rel="noreferrer"
                              style={{ textDecoration: 'none' }}
                            >
                              <AppButton variant="outline" size="small">
                                <ExternalLink size={13} />
                                <span>打开分享页</span>
                              </AppButton>
                            </a>
                          )}
                          <AppButton
                            variant="outline"
                            size="small"
                            disabled={expQr.loading}
                            onClick={() => void loadExperienceQr()}
                          >
                            <RefreshCw size={13} />
                            <span>{expQr.loading ? '刷新中…' : '刷新'}</span>
                          </AppButton>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="setting-row" style={{ borderBottom: 'none', paddingBottom: 4 }}>
                      <div className="setting-row-info">
                        <div className="setting-row-label">获取机器人分享二维码</div>
                        <div className="setting-row-help">
                          {expQr.error || '拉取机器人分享链接并生成二维码，扫码直接进入私聊或拉群。'}
                        </div>
                      </div>
                      <div className="setting-row-control">
                        <AppButton
                          variant="outline"
                          disabled={expQr.loading}
                          onClick={() => void loadExperienceQr()}
                        >
                          <QrCode size={14} />
                          <span>{expQr.loading ? '获取中…' : '生成体验二维码'}</span>
                        </AppButton>
                      </div>
                    </div>
                  )}
                </AppCard>

                <AppCard title="手动配置 QQ 开放平台凭证">
                  <div className="app-alert warning" style={{ marginBottom: 14 }}>
                    <AlertTriangle size={15} style={{ marginTop: 1, flex: 'none' }} />
                    <span>AppSecret 二次查看会强制重置导致断线，首次复制后请直接保存于此。</span>
                  </div>

                  <div className="setting-row">
                    <div className="setting-row-info">
                      <div className="setting-row-label">运行通道</div>
                      <div className="setting-row-help">本机推荐 WebSocket，上云推荐 Webhook</div>
                    </div>
                    <div className="setting-row-control">
                      <AppPillTabs value={mode} options={MODE_OPTIONS} onChange={setMode} />
                    </div>
                  </div>

                  <div className="setting-row">
                    <div className="setting-row-info">
                      <div className="setting-row-label">AppID</div>
                      <div className="setting-row-help">q.qq.com/qqbot/dashboard → 开发设置</div>
                    </div>
                    <div className="setting-row-control">
                      <AppInput value={appId} onChange={setAppId} placeholder="例如 102030405" />
                    </div>
                  </div>

                  <div className="setting-row">
                    <div className="setting-row-info">
                      <div className="setting-row-label">AppSecret</div>
                      <div className="setting-row-help">留空保持现有密钥不变</div>
                    </div>
                    <div className="setting-row-control">
                      <SecretInput
                        value={appSecret}
                        onChange={setAppSecret}
                        configured={state.appSecretConfigured}
                        masked={state.appSecretMasked}
                      />
                    </div>
                  </div>
                </AppCard>
              </>
            )}

            {section === 'llm' && (
              <AppCard title="默认模型服务">
                <div className="setting-row">
                  <div className="setting-row-info">
                    <div className="setting-row-label">API Base URL</div>
                    <div className="setting-row-help">OpenAI 兼容接口地址</div>
                  </div>
                  <div className="setting-row-control">
                    <AppInput value={llmBaseUrl} onChange={setLlmBaseUrl} placeholder="https://api.deepseek.com/v1" />
                  </div>
                </div>

                <div className="setting-row">
                  <div className="setting-row-info">
                    <div className="setting-row-label">默认模型</div>
                    <div className="setting-row-help">模块未单独覆盖时生效</div>
                  </div>
                  <div className="setting-row-control">
                    <AppInput value={llmModel} onChange={setLlmModel} placeholder="deepseek-chat" />
                  </div>
                </div>
              </AppCard>
            )}

            {section === 'cloud' && (
              <AppCard
                title="CloudBase CloudRun 部署"
                actions={
                  <a
                    href="https://tcb.cloud.tencent.com/dev"
                    target="_blank"
                    rel="noreferrer"
                    style={{ textDecoration: 'none' }}
                  >
                    <AppButton variant="outline" size="small">
                      <ExternalLink size={13} />
                      <span>打开云开发控制台</span>
                    </AppButton>
                  </a>
                }
              >
                <div className="kv-list">
                  <div className="kv-row">
                    <span className="kv-key">第 1 步 · 注册与授权</span>
                    <span className="kv-val">实名认证后使用 MCP 或 tcb login 扫码授权</span>
                  </div>
                  <div className="kv-row">
                    <span className="kv-key">第 2 步 · 初始化云托管</span>
                    <span className="kv-val">新建环境并开通 CloudRun（监听端口 8080）</span>
                  </div>
                  <div className="kv-row">
                    <span className="kv-key">第 3 步 · 云端持久化</span>
                    <span className="kv-val">扩展占位：正式上云前需接入真实 PG / COS 适配器</span>
                  </div>
                  <div className="kv-row">
                    <span className="kv-key">第 4 步 · 公网安全保护</span>
                    <span className="kv-val mono-text">PUBLIC_ADMIN_UI=false / ADMIN_ACCESS_TOKEN</span>
                  </div>
                  <div className="kv-row">
                    <span className="kv-key">第 5 步 · 回填 Webhook</span>
                    <span className="kv-val mono-text">
                      https://&lt;云端域名&gt;{state.webhookPath || '/webhook/qqbot'}
                    </span>
                  </div>
                  <div className="kv-row">
                    <span className="kv-key">容器与清单文件</span>
                    <span className="kv-val mono-text">Dockerfile · cloudbaserc.json</span>
                  </div>
                </div>
              </AppCard>
            )}

            {section === 'security' && (
              <AppCard title="安全与本地凭证">
                <div className="kv-list">
                  <div className="kv-row">
                    <span className="kv-key" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <KeyRound size={14} />
                      密钥文件位置
                    </span>
                    <span className="kv-val mono-text">local/secrets.json</span>
                  </div>
                  <div className="kv-row">
                    <span className="kv-key">QQ AppSecret</span>
                    <AppStatusBadge
                      tone={state.appSecretConfigured ? 'success' : 'neutral'}
                      label={state.appSecretConfigured ? `已脱敏 (${state.appSecretMasked})` : '未配置'}
                    />
                  </div>
                  <div className="kv-row">
                    <span className="kv-key">明文回显保护</span>
                    <AppStatusBadge tone="success" label="已启用" />
                  </div>
                </div>
              </AppCard>
            )}

            {activePluginTab && (
              <PluginErrorBoundary pluginId={activePluginTab.pluginId}>
                <activePluginTab.component />
              </PluginErrorBoundary>
            )}
          </div>
        </div>
      </div>
    </>
  );
};
