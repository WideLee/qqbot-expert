import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowUpRight,
  Download,
  ExternalLink,
  GitFork,
  Package,
  Puzzle,
  Search,
  ShieldAlert,
  Star,
} from 'lucide-react';
import {
  AppButton,
  AppCard,
  AppDrawer,
  AppEmptyState,
  AppInput,
  AppPillTabs,
  AppStatusBadge,
  AppSwitch,
  TopBar,
} from '../components/index';

interface ModuleItem {
  id: string;
  name: string;
  description: string;
  version: string;
  kind?: string;
  source?: string;
  loadState?: 'loaded' | 'error';
  loadError?: string;
  ejected?: boolean;
  enabled: boolean;
  scheduleCount: number;
  routeCount: number;
  permissions?: {
    fsWrite?: boolean;
    networkOutbound?: boolean;
    coreApi?: string[];
  };
  secrets?: string[];
  nav: { path: string; label: string };
}

interface SystemPluginItem {
  id: string;
  name: string;
  description: string;
  path: string;
  icon: string;
  enabled: boolean;
  source?: string;
  ejected?: boolean;
}

interface SearchResultItem {
  id: string;
  name: string;
  description: string;
  version: string;
  kind: string;
  source: 'official' | 'community';
  repo: string;
  subpath: string;
  installSpec: string;
  author: string;
  stars: number | null;
  updatedAt: string | null;
  homepage: string;
}

interface ExportPayload {
  manifest: Record<string, unknown>;
  files: string[];
  isolatedSecretsNote: string;
}

const SOURCE_META: Record<string, { label: string; tone: 'info' | 'success' | 'warning' | 'neutral' }> = {
  builtin: { label: '内置', tone: 'neutral' },
  official: { label: '官方', tone: 'info' },
  community: { label: '社区第三方', tone: 'warning' },
  local: { label: '本地源码', tone: 'success' },
};

const KIND_LABEL: Record<string, string> = {
  system: '系统插件',
  middleware: '中间件',
  provider: '能力服务',
  feature: '业务玩法',
};

export const ModulesPage: React.FC<{
  onNavigate: (path: string) => void;
  onChanged?: () => void;
}> = ({ onNavigate, onChanged }) => {
  const [tab, setTab] = useState<'installed' | 'discover'>('installed');
  const [modules, setModules] = useState<ModuleItem[]>([]);
  const [systemPlugins, setSystemPlugins] = useState<SystemPluginItem[]>([]);
  const [exporting, setExporting] = useState<{ mod: ModuleItem; data: ExportPayload } | null>(null);

  const [query, setQuery] = useState('');
  const [searchResults, setSearchResults] = useState<SearchResultItem[]>([]);
  const [searchMeta, setSearchMeta] = useState<{ offline?: boolean; rateLimited?: boolean }>({});
  const [searching, setSearching] = useState(false);
  const [customSpec, setCustomSpec] = useState('');
  const [actionMsg, setActionMsg] = useState<{ tone: 'info' | 'warning' | 'error'; text: string } | null>(null);
  const [busySpec, setBusySpec] = useState<string | null>(null);

  const load = useCallback(() => {
    void fetch('/api/plugins')
      .then((r) => r.json())
      .then((j: { items?: ModuleItem[]; systemPlugins?: SystemPluginItem[] }) => {
        setModules(j.items ?? []);
        setSystemPlugins(j.systemPlugins ?? []);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const runSearch = useCallback((qText: string) => {
    setSearching(true);
    void fetch(`/api/plugins/search?q=${encodeURIComponent(qText.trim())}`)
      .then((r) => r.json())
      .then((j: { items?: SearchResultItem[]; offline?: boolean; rateLimited?: boolean }) => {
        setSearchResults(j.items ?? []);
        setSearchMeta({ offline: j.offline, rateLimited: j.rateLimited });
      })
      .catch(() => {
        setSearchMeta({ offline: true });
      })
      .finally(() => setSearching(false));
  }, []);

  useEffect(() => {
    if (tab === 'discover' && searchResults.length === 0 && !searching) {
      runSearch('');
    }
  }, [tab, searchResults.length, searching, runSearch]);

  const toggle = async (id: string, enabled: boolean) => {
    await fetch(`/api/plugins/${encodeURIComponent(id)}/toggle`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled }),
    });
    load();
    onChanged?.();
  };

  const toggleSystem = async (id: string, enabled: boolean) => {
    await fetch(`/api/plugins/system/${encodeURIComponent(id)}/toggle`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled }),
    });
    load();
    onChanged?.();
  };

  const handleInstall = async (spec: string) => {
    const trimmed = spec.trim();
    if (!trimmed) return;
    setBusySpec(trimmed);
    setActionMsg(null);
    try {
      const res = await fetch('/api/plugins/install', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ spec: trimmed }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; message?: string };
      if (!res.ok || !data.ok) {
        setActionMsg({ tone: 'error', text: data.error || '安装失败，可在终端运行 npm run plugin:add 查看详情。' });
      } else {
        setActionMsg({
          tone: 'info',
          text: data.message || `已安装 ${trimmed}。请重启服务（npm run bot:restart -w @qqbot/starter）并刷新页面生效；启停开关无需重启。`,
        });
        setCustomSpec('');
        load();
        onChanged?.();
      }
    } catch {
      setActionMsg({ tone: 'error', text: '网络异常，安装请求失败。' });
    } finally {
      setBusySpec(null);
    }
  };

  const handleEject = async (id: string) => {
    setBusySpec(id);
    setActionMsg(null);
    try {
      const res = await fetch(`/api/plugins/${encodeURIComponent(id)}/eject`, {
        method: 'POST',
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; ejectedTo?: string };
      if (!res.ok || !data.ok) {
        setActionMsg({ tone: 'error', text: data.error || 'Eject 失败。' });
      } else {
        setActionMsg({
          tone: 'info',
          text: `已迁出至 ${data.ejectedTo ?? `plugins/${id}`}，请重启服务（npm run bot:restart -w @qqbot/starter）生效；此后可自由魔改且部署上云自动保留。`,
        });
        load();
        onChanged?.();
      }
    } catch {
      setActionMsg({ tone: 'error', text: '网络异常，Eject 请求失败。' });
    } finally {
      setBusySpec(null);
    }
  };

  const openExport = async (mod: { id: string; name: string }) => {
    const res = await fetch(`/api/plugins/${encodeURIComponent(mod.id)}/export`);
    const data = (await res.json()) as ExportPayload;
    setExporting({ mod: mod as ModuleItem, data });
  };

  return (
    <>
      <TopBar
        title="插件中心"
        badge={<AppStatusBadge tone="neutral" label={`${modules.length} 个插件`} />}
      />

      <div className="workspace-body">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
          <AppPillTabs
            value={tab}
            options={[
              { value: 'installed', label: '已安装' },
              { value: 'discover', label: '发现插件' },
            ]}
            onChange={(v) => setTab(v as 'installed' | 'discover')}
          />
        </div>

        {actionMsg && (
          <div className={`app-alert ${actionMsg.tone === 'error' ? 'warning' : 'info'}`} style={{ marginBottom: 14 }}>
            {actionMsg.text}
          </div>
        )}

        {tab === 'installed' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
            <section>
              <div className="field-label" style={{ marginBottom: 10 }}>
                业务与扩展插件
              </div>
              {modules.length === 0 ? (
                <AppEmptyState
                  icon={<Puzzle size={22} />}
                  title="暂无已安装插件"
                  description="切换到「发现插件」安装现成玩法，或在对话中告诉 AI 你的想法直接定制。"
                />
              ) : (
                <div className="modules-grid">
                  {modules.map((mod) => {
                    const srcMeta = SOURCE_META[mod.source ?? 'local'] ?? SOURCE_META.local;
                    const isError = mod.loadState === 'error';
                    const canEject =
                      !isError && (mod.source === 'official' || mod.source === 'community') && !mod.ejected;
                    return (
                      <div key={mod.id} className="module-card">
                        <div className="module-card-head">
                          <div className="module-card-identity">
                            <div className="module-icon-box">
                              {isError ? <ShieldAlert size={16} /> : <Puzzle size={16} />}
                            </div>
                            <div style={{ minWidth: 0 }}>
                              <div className="module-title">
                                <span>{mod.name}</span>
                                <span className="mono-text" style={{ fontWeight: 400, color: 'var(--ds-icon-muted)' }}>
                                  v{mod.version}
                                </span>
                              </div>
                              <div className="module-meta">
                                {KIND_LABEL[mod.kind ?? 'feature'] ?? '业务玩法'} · {mod.routeCount} 接口 · {mod.scheduleCount} 定时
                              </div>
                            </div>
                          </div>
                          <AppSwitch
                            checked={mod.enabled}
                            disabled={isError}
                            ariaLabel={`启用 ${mod.name}`}
                            onChange={(next) => void toggle(mod.id, next)}
                          />
                        </div>

                        <div className="module-desc">
                          {isError ? `加载失败：${mod.loadError || '请检查插件配置'}` : mod.description}
                        </div>

                        <div className="module-card-foot">
                          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                            <AppStatusBadge tone={srcMeta.tone} label={mod.ejected ? `${srcMeta.label} · 已Eject` : srcMeta.label} />
                            <AppStatusBadge
                              tone={isError ? 'error' : mod.enabled ? 'success' : 'neutral'}
                              label={isError ? '异常隔离' : mod.enabled ? '已启用' : '已停用'}
                            />
                          </div>
                          <div className="row-actions">
                            {canEject && (
                              <AppButton
                                variant="ghost"
                                size="small"
                                disabled={busySpec === mod.id}
                                onClick={() => void handleEject(mod.id)}
                              >
                                <GitFork size={13} />
                                Eject
                              </AppButton>
                            )}
                            <AppButton variant="ghost" size="small" onClick={() => void openExport(mod)}>
                              <Package size={13} />
                              清单
                            </AppButton>
                            {!isError && (
                              <AppButton variant="outline" size="small" onClick={() => onNavigate(mod.nav.path)}>
                                管理页
                                <ArrowUpRight size={13} />
                              </AppButton>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            {systemPlugins.length > 0 && (
              <section>
                <div className="field-label" style={{ marginBottom: 4 }}>
                  内置系统插件（按需开关）
                </div>
                <div className="setting-row-help" style={{ marginBottom: 10 }}>
                  关闭后仅隐藏对应导航页；连接设置、管理员登录、插件中心与诊断能力始终保留在内核中。
                </div>
                <div className="modules-grid">
                  {systemPlugins.map((sp) => {
                    const spSrcMeta = SOURCE_META[sp.source ?? 'builtin'] ?? SOURCE_META.builtin;
                    return (
                    <div key={sp.id} className="module-card">
                      <div className="module-card-head">
                        <div className="module-card-identity">
                          <div className="module-icon-box">
                            <Puzzle size={16} />
                          </div>
                          <div style={{ minWidth: 0 }}>
                            <div className="module-title">
                              <span>{sp.name}</span>
                            </div>
                            <div className="module-meta">系统插件 · {sp.id}</div>
                          </div>
                        </div>
                        <AppSwitch
                          checked={sp.enabled}
                          ariaLabel={`启用 ${sp.name}`}
                          onChange={(next) => void toggleSystem(sp.id, next)}
                        />
                      </div>
                      <div className="module-desc">{sp.description}</div>
                      <div className="module-card-foot">
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                          <AppStatusBadge
                            tone={sp.ejected ? 'success' : spSrcMeta.tone}
                            label={sp.ejected ? `${spSrcMeta.label} · 已Eject` : spSrcMeta.label}
                          />
                          <AppStatusBadge tone={sp.enabled ? 'success' : 'neutral'} label={sp.enabled ? '已启用' : '已隐藏'} />
                        </div>
                        <div className="row-actions">
                          {!sp.ejected && sp.source !== 'local' && (
                            <AppButton
                              variant="ghost"
                              size="small"
                              disabled={busySpec === sp.id}
                              onClick={() => void handleEject(sp.id)}
                            >
                              <GitFork size={13} />
                              Eject
                            </AppButton>
                          )}
                          <AppButton variant="ghost" size="small" onClick={() => void openExport(sp)}>
                            <Package size={13} />
                            清单
                          </AppButton>
                          {sp.enabled && (
                            <AppButton variant="outline" size="small" onClick={() => onNavigate(sp.path)}>
                              打开
                              <ArrowUpRight size={13} />
                            </AppButton>
                          )}
                        </div>
                      </div>
                    </div>
                    );
                  })}
                </div>
              </section>
            )}
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <AppCard
              title="搜索官方与 GitHub 社区插件"
              description="去中心化发现：官方插件来自 WideLee/qqbot-expert-plugins，社区插件来自带 topic:qqbot-expert-plugin（单插件）或 topic:qqbot-expert-registry（插件合集仓）的 GitHub 仓库。"
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    runSearch(query);
                  }}
                  style={{ display: 'flex', gap: 8 }}
                >
                  <div style={{ flex: 1 }}>
                    <AppInput
                      value={query}
                      onChange={setQuery}
                      placeholder="搜关键词，例如：总结、记账、投票、行情"
                    />
                  </div>
                  <AppButton type="submit" variant="primary" disabled={searching}>
                    <Search size={14} />
                    {searching ? '搜索中…' : '搜索'}
                  </AppButton>
                </form>

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleInstall(customSpec);
                  }}
                  style={{ display: 'flex', gap: 8, alignItems: 'center' }}
                >
                  <div style={{ flex: 1 }}>
                    <AppInput
                      value={customSpec}
                      onChange={setCustomSpec}
                      placeholder="直接输入安装地址（如 group-summary 或 owner/repo@v1.0.0）"
                    />
                  </div>
                  <AppButton type="submit" variant="outline" disabled={!customSpec.trim() || busySpec === customSpec.trim()}>
                    <Download size={14} />
                    {busySpec === customSpec.trim() ? '安装中…' : '安装'}
                  </AppButton>
                </form>

                {searchMeta.rateLimited && (
                  <div className="setting-row-help">提示：GitHub 匿名搜索已触发限流，本机登录 gh CLI 后可自动提升配额。</div>
                )}
                {searchMeta.offline && (
                  <div className="setting-row-help">提示：当前无法连接 GitHub，仅展示本地/官方结果。</div>
                )}
              </div>
            </AppCard>

            {searchResults.length === 0 && !searching ? (
              <AppEmptyState
                icon={<Search size={22} />}
                title="暂无匹配插件"
                description="换个关键词试试，或直接在上方输入任意 GitHub 仓库地址安装。"
              />
            ) : (
              <div className="modules-grid">
                {searchResults.map((item) => {
                  const srcMeta = SOURCE_META[item.source] ?? SOURCE_META.community;
                  const installed = modules.some((m) => m.id === item.id);
                  return (
                    <div key={`${item.source}:${item.repo}:${item.subpath || item.id}`} className="module-card">
                      <div className="module-card-head">
                        <div className="module-card-identity">
                          <div className="module-icon-box">
                            <Puzzle size={16} />
                          </div>
                          <div style={{ minWidth: 0 }}>
                            <div className="module-title">
                              <span>{item.name}</span>
                            </div>
                            <div className="module-meta">
                              {item.author || item.repo}
                              {typeof item.stars === 'number' ? ` · ★ ${item.stars}` : ''}
                            </div>
                          </div>
                        </div>
                        <AppStatusBadge tone={srcMeta.tone} label={srcMeta.label} />
                      </div>
                      <div className="module-desc">{item.description || '暂无简介'}</div>
                      <div className="module-card-foot">
                        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                          {item.homepage && (
                            <a
                              href={item.homepage}
                              target="_blank"
                              rel="noreferrer"
                              className="mono-text"
                              style={{ color: 'var(--ds-muted)', display: 'inline-flex', alignItems: 'center', gap: 3, textDecoration: 'none' }}
                            >
                              {item.source === 'community' ? <Star size={11} /> : null}
                              仓库
                              <ExternalLink size={11} />
                            </a>
                          )}
                        </div>
                        <AppButton
                          variant={installed ? 'outline' : 'primary'}
                          size="small"
                          disabled={busySpec === item.installSpec}
                          onClick={() => void handleInstall(item.installSpec)}
                        >
                          <Download size={13} />
                          {busySpec === item.installSpec ? '安装中…' : installed ? '重新安装' : '安装'}
                        </AppButton>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        <AppDrawer
          open={Boolean(exporting)}
          title={`插件清单：${exporting?.mod.name ?? ''}`}
          onClose={() => setExporting(null)}
        >
          {exporting && (
            <>
              <div className="app-alert info">{exporting.data.isolatedSecretsNote}</div>
              <div>
                <div className="field-label" style={{ marginBottom: 6 }}>
                  清单契约（qqbot-plugin.json / module.json）
                </div>
                <pre className="code-block">{JSON.stringify(exporting.data.manifest, null, 2)}</pre>
              </div>
              <div>
                <div className="field-label" style={{ marginBottom: 6 }}>
                  包含文件（{exporting.data.files.length}）
                </div>
                <pre className="code-block">{exporting.data.files.join('\n') || '（无本地源码列表）'}</pre>
              </div>
            </>
          )}
        </AppDrawer>
      </div>
    </>
  );
};
