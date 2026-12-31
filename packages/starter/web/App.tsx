import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Bot,
  Bug,
  Copy,
  Download,
  ExternalLink,
  KeyRound,
  LayoutDashboard,
  LifeBuoy,
  Lock,
  LogOut,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Puzzle,
  Settings,
  Sparkles,
  Sun,
} from 'lucide-react';
import { AppButton, AppCard, AppDrawer, AppInput, PluginSlotsProvider } from './components/index';
import { PluginErrorBoundary } from './components/PluginErrorBoundary';
import {
  REGISTERED_ANALYTICS_WIDGETS,
  REGISTERED_MESSAGE_RENDERER_ENTRIES,
  REGISTERED_MODULE_PAGES,
  REGISTERED_OVERVIEW_WIDGETS,
  REGISTERED_SETTINGS_TABS,
} from './modules/registry';
import { ModulesPage } from './pages/ModulesPage';
import { OverviewPage } from './pages/OverviewPage';
import { SettingsPage } from './pages/SettingsPage';

interface NavCounts {
  events: number;
  conversations: number;
  modules: number;
  connected: boolean;
  mode: string;
}

export const App: React.FC = () => {
  const [route, setRoute] = useState<string>('/');
  const [collapsed, setCollapsed] = useState(false);
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    const saved = localStorage.getItem('qqbot_theme');
    return saved === 'dark' ? 'dark' : 'light';
  });
  const [counts, setCounts] = useState<NavCounts>({
    events: 0,
    conversations: 0,
    modules: REGISTERED_MODULE_PAGES.filter((p) => p.kind !== 'system').length,
    connected: false,
    mode: 'mock',
  });
  const [disabledSystemPlugins, setDisabledSystemPlugins] = useState<Set<string>>(new Set());
  const [disabledFeaturePlugins, setDisabledFeaturePlugins] = useState<Set<string>>(new Set());
  const [authChecking, setAuthChecking] = useState(true);
  const [authEnabled, setAuthEnabled] = useState(true);
  const [authenticated, setAuthenticated] = useState(false);
  const [currentUser, setCurrentUser] = useState('admin');
  const [mustChangePassword, setMustChangePassword] = useState(false);
  const [supportsTokenHeader, setSupportsTokenHeader] = useState(false);
  const [authBlockedMessage, setAuthBlockedMessage] = useState('');
  const [loginUsername, setLoginUsername] = useState('admin');
  const [loginPassword, setLoginPassword] = useState('');
  const [loginError, setLoginError] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);
  const [adminTokenInput, setAdminTokenInput] = useState('');
  const [tokenError, setTokenError] = useState('');
  const [tokenBusy, setTokenBusy] = useState(false);
  const [passwordDrawerOpen, setPasswordDrawerOpen] = useState(false);
  const [curPwd, setCurPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');
  const [confirmPwd, setConfirmPwd] = useState('');
  const [newUsernameInput, setNewUsernameInput] = useState('');
  const [pwdError, setPwdError] = useState('');
  const [pwdSuccess, setPwdSuccess] = useState('');
  const [pwdBusy, setPwdBusy] = useState(false);
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const [communityOpen, setCommunityOpen] = useState(false);
  const [communityNotice, setCommunityNotice] = useState('');
  const [communityBusy, setCommunityBusy] = useState(false);
  const magicInitRef = useRef(false);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('qqbot_theme', theme);
  }, [theme]);

  const checkAuthStatus = () => {
    void fetch('/api/auth/status')
      .then(async (r) => {
        if (r.status === 403) {
          const errJson = (await r.json().catch(() => ({}))) as { error?: string };
          setAuthBlockedMessage(errJson.error || '当前控制台已关闭公网访问。');
          setAuthenticated(false);
          setAuthEnabled(true);
          setAuthChecking(false);
          return;
        }
        const d = (await r.json()) as {
          authEnabled?: boolean;
          authenticated?: boolean;
          username?: string;
          mustChangePassword?: boolean;
          supportsTokenHeader?: boolean;
        };
        setAuthBlockedMessage('');
        setAuthEnabled(d.authEnabled !== false);
        setAuthenticated(Boolean(d.authenticated));
        if (d.username) {
          setCurrentUser(d.username);
          setLoginUsername(d.username);
        }
        setMustChangePassword(Boolean(d.mustChangePassword));
        setSupportsTokenHeader(Boolean(d.supportsTokenHeader));
        setAuthChecking(false);
      })
      .catch(() => {
        setAuthChecking(false);
      });
  };

  useEffect(() => {
    const rawHash = window.location.hash.startsWith('#') ? window.location.hash.slice(1) : '';
    const magicToken = rawHash ? new URLSearchParams(rawHash).get('magic')?.trim() ?? '' : '';
    if (magicToken && /^[A-Za-z0-9._-]+$/.test(magicToken)) {
      if (!magicInitRef.current) {
        magicInitRef.current = true;
        window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
        void fetch('/api/auth/magic-login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: magicToken }),
        })
          .then(async (res) => {
            const data = (await res.json().catch(() => ({}))) as {
              ok?: boolean;
              authEnabled?: boolean;
              error?: string;
              username?: string;
              mustChangePassword?: boolean;
            };
            if (res.ok && data.ok) {
              setAuthBlockedMessage('');
              setAuthEnabled(data.authEnabled !== false);
              setAuthenticated(true);
              if (data.username) {
                setCurrentUser(data.username);
                setLoginUsername(data.username);
              }
              setMustChangePassword(Boolean(data.mustChangePassword));
              setLoginError('');
              setAuthChecking(false);
              return;
            }
            setLoginError(data.error || '一键登录链接已失效，请重新生成或输入密码登录。');
            checkAuthStatus();
          })
          .catch(() => {
            setLoginError('网络异常，请确认本地服务正在运行。');
            checkAuthStatus();
          });
      }
    } else if (!magicInitRef.current) {
      checkAuthStatus();
    }
    const onUnauthorized = () => {
      setAuthenticated(false);
      setLoginPassword('');
      setLoginError('登录已过期，请重新登录。');
    };
    window.addEventListener('qqbot:unauthorized', onUnauthorized);
    return () => window.removeEventListener('qqbot:unauthorized', onUnauthorized);
  }, []);

  const navigate = (nextPath: string) => {
    const normalized = nextPath === '/modules'
      ? '/plugins'
      : nextPath.startsWith('/modules/')
        ? `/plugins/${nextPath.slice('/modules/'.length)}`
        : nextPath;
    if (normalized !== '/events') {
      setSelectedEventId(null);
    }
    setRoute(normalized);
  };

  const refreshCounts = () => {
    if (authChecking || (authEnabled && !authenticated)) return;
    void fetch('/api/overview')
      .then((r) => {
        if (r.status === 401) {
          setAuthenticated(false);
          return null;
        }
        if (r.status === 403) {
          setAuthBlockedMessage('当前控制台已关闭公网访问。');
          setAuthenticated(false);
          return null;
        }
        return r.json();
      })
      .then((d: {
        eventCounts?: { total: number };
        conversationCount?: number;
        groupCount?: number;
        status?: { mountedModules?: unknown[]; connected?: boolean; mode?: string };
      } | null) => {
        if (!d) return;
        setCounts({
          events: d.eventCounts?.total ?? 0,
          conversations: d.conversationCount ?? d.groupCount ?? 0,
          modules: d.status?.mountedModules?.length ?? REGISTERED_MODULE_PAGES.filter((p) => p.kind !== 'system').length,
          connected: Boolean(d.status?.connected),
          mode: d.status?.mode ?? 'mock',
        });
      })
      .catch(() => {});

    void fetch('/api/plugins')
      .then((r) => (r.ok ? r.json() : null))
      .then((m: {
        items?: Array<{ id: string; enabled: boolean; loadState?: string }>;
        systemPlugins?: Array<{ id: string; enabled: boolean }>;
      } | null) => {
        if (m?.systemPlugins) {
          setDisabledSystemPlugins(new Set(m.systemPlugins.filter((sp) => !sp.enabled).map((sp) => sp.id)));
        }
        if (m?.items) {
          setDisabledFeaturePlugins(
            new Set(m.items.filter((it) => !it.enabled || it.loadState === 'error').map((it) => it.id)),
          );
        }
      })
      .catch(() => {});
  };

  useEffect(() => {
    refreshCounts();
  }, [route, authChecking, authEnabled, authenticated]);

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError('');
    setLoginBusy(true);
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: loginUsername.trim(), password: loginPassword }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        username?: string;
        mustChangePassword?: boolean;
      };
      if (!res.ok || !data.ok) {
        setLoginError(data.error || '登录失败，请检查用户名与密码');
        return;
      }
      setLoginPassword('');
      setCurrentUser(data.username || loginUsername.trim());
      setMustChangePassword(Boolean(data.mustChangePassword));
      setBannerDismissed(false);
      setAuthenticated(true);
    } catch {
      setLoginError('网络异常，请确认本地服务正在运行');
    } finally {
      setLoginBusy(false);
    }
  };

  const handleLogout = async () => {
    try {
      await fetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    localStorage.removeItem('qqbot_admin_token');
    setAuthenticated(false);
    setLoginPassword('');
    setLoginError('');
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwdError('');
    setPwdSuccess('');
    if (newPwd.length < 8) {
      setPwdError('新密码长度至少为 8 位');
      return;
    }
    if (newPwd !== confirmPwd) {
      setPwdError('两次输入的新密码不一致');
      return;
    }
    setPwdBusy(true);
    try {
      const res = await fetch('/api/auth/change-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          currentPassword: curPwd,
          newPassword: newPwd,
          newUsername: newUsernameInput.trim() || undefined,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; username?: string };
      if (!res.ok || !data.ok) {
        setPwdError(data.error || '修改密码失败');
        return;
      }
      if (data.username) {
        setCurrentUser(data.username);
        setLoginUsername(data.username);
      }
      setMustChangePassword(false);
      setCurPwd('');
      setNewPwd('');
      setConfirmPwd('');
      setNewUsernameInput('');
      setPwdSuccess('密码已更新，其他设备的旧会话已失效。');
    } catch {
      setPwdError('网络异常，请稍后重试');
    } finally {
      setPwdBusy(false);
    }
  };

  const GITHUB_REPO = 'https://github.com/WideLee/qqbot-expert';
  const MAX_ISSUE_URL_LEN = 4000;

  const redactClientText = (text: string): string =>
    text
      .replace(/(clientSecret|appSecret|qqbot_app_secret|api_?key|admin_?access_?token|authorization)["']?\s*[:=]\s*["']?[^\s"',}]+/gi, '$1=***REDACTED***')
      .replace(/sk-[a-zA-Z0-9_-]{10,}/g, 'sk-***REDACTED***')
      .replace(/QQBot\s+[a-zA-Z0-9._-]{12,}/gi, 'QQBot ***REDACTED***');

  const fetchRedactedIssueBundle = async (): Promise<{
    title: string;
    markdown: string;
    supportText: string;
  }> => {
    const res = await fetch('/api/diagnostics');
    const data = (await res.json()) as {
      runtime?: { mode?: string; connected?: boolean; llmMode?: string };
      eventCounts?: { total?: number; replied?: number; degraded?: number; failed?: number };
      recentIssues?: Array<{ decision?: string; eventType?: string; errCode?: string | null; summary?: string }>;
      autoHints?: string[];
      supportEscalation?: { readyToCopyText?: string };
    };
    const title = '[Bug] 请补充一句话现象';
    const seen = new Set<string>();
    const deduped = (data.recentIssues ?? [])
      .filter((item) => {
        const key = `${item.decision ?? ''}|${item.errCode ?? ''}|${item.eventType ?? ''}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .slice(0, 5);

    const lines = [
      '### 问题描述',
      '（请在这里用一两句话说明你遇到了什么问题、原本期望什么结果）',
      '',
      '### 复现步骤',
      '1. ',
      '2. ',
      '',
      '### 环境信息（已自动脱敏）',
      `- 模式 / 连接状态: ${data.runtime?.mode ?? 'unknown'} / connected=${Boolean(data.runtime?.connected)}`,
      `- LLM 模式: ${data.runtime?.llmMode ?? 'unknown'}`,
    ];
    if (data.eventCounts) {
      lines.push(
        `- 事件统计: total=${data.eventCounts.total ?? 0}, replied=${data.eventCounts.replied ?? 0}, degraded=${data.eventCounts.degraded ?? 0}, failed=${data.eventCounts.failed ?? 0}`,
      );
    }
    if (data.autoHints?.length) {
      lines.push('', '### 自动诊断提示');
      for (const hint of data.autoHints.slice(0, 5)) {
        lines.push(`- ${redactClientText(hint)}`);
      }
    }
    if (deduped.length > 0) {
      lines.push('', '### 最近异常/降级摘要（去重，最多 5 条）');
      for (const item of deduped) {
        lines.push(
          `- [${String(item.decision ?? '').toUpperCase()}] \`${item.eventType ?? '-'}\` err=\`${item.errCode ?? '-'}\`: ${redactClientText(item.summary ?? '')}`,
        );
      }
    }
    lines.push('', '> 已确认不包含 `AppSecret`、LLM API Key、`ADMIN_ACCESS_TOKEN` 或真实群聊正文。');
    return {
      title,
      markdown: lines.join('\n'),
      supportText: data.supportEscalation?.readyToCopyText ?? '',
    };
  };

  const handleTokenLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = adminTokenInput.trim();
    if (!trimmed) return;
    setTokenError('');
    setTokenBusy(true);
    try {
      const res = await fetch('/api/auth/token-login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: trimmed }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; username?: string };
      if (!res.ok || !data.ok) {
        setTokenError(data.error || 'ADMIN_ACCESS_TOKEN 验证失败');
        return;
      }
      setAdminTokenInput('');
      setCurrentUser(data.username || 'admin');
      setMustChangePassword(false);
      setAuthenticated(true);
    } catch {
      setTokenError('网络异常，请确认服务正在运行');
    } finally {
      setTokenBusy(false);
    }
  };

  const handleOpenBugIssue = async () => {
    setCommunityBusy(true);
    setCommunityNotice('');
    try {
      const { title, markdown } = await fetchRedactedIssueBundle();
      const buildUrl = (bodyText: string) =>
        `${GITHUB_REPO}/issues/new?${new URLSearchParams({
          template: 'bug_report.yml',
          labels: 'bug',
          title,
          diagnostics: bodyText,
        }).toString()}`;
      let url = buildUrl(markdown);
      if (url.length > MAX_ISSUE_URL_LEN) {
        try {
          await navigator.clipboard.writeText(markdown);
          setCommunityNotice('完整脱敏报告已复制到剪贴板，打开 GitHub 后按 Cmd+V / Ctrl+V 粘贴即可。');
        } catch {
          setCommunityNotice('报告较长，请先点击「下载 .md 报告」，打开 GitHub 后拖入编辑框上传。');
        }
        url = buildUrl(
          '<!-- 完整脱敏诊断报告已尝试复制到剪贴板，请直接粘贴或拖入 qqbot-issue-report.md -->\n请在此粘贴报告内容。',
        );
      }
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch {
      window.open(`${GITHUB_REPO}/issues/new?template=bug_report.yml`, '_blank', 'noopener,noreferrer');
    } finally {
      setCommunityBusy(false);
    }
  };

  const handleDownloadIssueReport = async () => {
    setCommunityBusy(true);
    setCommunityNotice('');
    try {
      const { title, markdown } = await fetchRedactedIssueBundle();
      const blob = new Blob([`# ${title}\n\n${markdown}\n`], { type: 'text/markdown;charset=utf-8' });
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = 'qqbot-issue-report.md';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(blobUrl);
      setCommunityNotice('已下载脱敏报告 qqbot-issue-report.md，可直接拖入 GitHub Issue 编辑框。');
    } catch {
      setCommunityNotice('获取诊断信息失败，请稍后重试或运行 npm run report:issue。');
    } finally {
      setCommunityBusy(false);
    }
  };

  const handleCopySupportTicket = async () => {
    setCommunityBusy(true);
    setCommunityNotice('');
    try {
      const { supportText } = await fetchRedactedIssueBundle();
      if (!supportText) {
        setCommunityNotice('暂未生成平台反馈单，请在终端运行 npm run doctor -- --ticket。');
        return;
      }
      await navigator.clipboard.writeText(supportText);
      setCommunityNotice('已复制给 QQ机器人开放平台小助手（3889000008）的脱敏反馈单。');
    } catch {
      setCommunityNotice('复制失败，请在终端运行 npm run doctor -- --ticket。');
    } finally {
      setCommunityBusy(false);
    }
  };

  if (authChecking) {
    return (
      <div
        style={{
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: 'var(--ds-muted)',
          background: 'var(--ds-page-bg)',
        }}
      >
        正在检查登录状态...
      </div>
    );
  }

  if (authBlockedMessage) {
    return (
      <div
        style={{
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 24,
          background: 'var(--ds-page-bg)',
        }}
      >
        <div style={{ width: '100%', maxWidth: 420 }}>
          <AppCard title="管理端已关闭公网访问">
            <div className="setting-row-help">{authBlockedMessage}</div>
          </AppCard>
        </div>
      </div>
    );
  }

  if (authEnabled && !authenticated) {
    return (
      <div
        style={{
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 24,
          background: 'var(--ds-page-bg)',
        }}
      >
        <div style={{ width: '100%', maxWidth: 400 }}>
          <AppCard
            title="QQBot 控制台登录"
            description="使用管理员账号登录本地或云端控制台。"
          >
            <form onSubmit={(e) => void handleLoginSubmit(e)} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <label className="setting-row-help" htmlFor="qqbot-login-user">用户名</label>
                <AppInput
                  id="qqbot-login-user"
                  value={loginUsername}
                  onChange={setLoginUsername}
                  placeholder="admin"
                  autoComplete="username"
                />
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <label className="setting-row-help" htmlFor="qqbot-login-pass">密码</label>
                <AppInput
                  id="qqbot-login-pass"
                  type="password"
                  value={loginPassword}
                  onChange={setLoginPassword}
                  placeholder="输入管理员密码"
                  autoComplete="current-password"
                />
              </div>
              {loginError && (
                <div
                  style={{
                    padding: '8px 10px',
                    borderRadius: 6,
                    fontSize: 12,
                    color: 'var(--ds-error)',
                    background: 'var(--ds-error-bg)',
                    border: '1px solid var(--ds-error-border)',
                  }}
                >
                  {loginError}
                </div>
              )}
              <AppButton type="submit" variant="primary" full disabled={loginBusy || !loginPassword}>
                <Lock size={14} />
                {loginBusy ? '登录中...' : '登录控制台'}
              </AppButton>
              <div className="setting-row-help">
                首次启动的随机初始密码已打印在终端启动日志中；忘记密码可运行 <code>npm run admin:reset</code> 重置。
              </div>
            </form>

            {supportsTokenHeader && (
              <form
                onSubmit={(e) => void handleTokenLogin(e)}
                style={{
                  marginTop: 14,
                  paddingTop: 12,
                  borderTop: '1px solid var(--ds-divider)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div className="setting-row-help">或使用环境变量 ADMIN_ACCESS_TOKEN 登录：</div>
                <AppInput
                  type="password"
                  value={adminTokenInput}
                  onChange={setAdminTokenInput}
                  placeholder="输入 ADMIN_ACCESS_TOKEN"
                  autoComplete="off"
                />
                {tokenError && (
                  <div
                    style={{
                      padding: '8px 10px',
                      borderRadius: 6,
                      fontSize: 12,
                      color: 'var(--ds-error)',
                      background: 'var(--ds-error-bg)',
                      border: '1px solid var(--ds-error-border)',
                    }}
                  >
                    {tokenError}
                  </div>
                )}
                <AppButton type="submit" variant="outline" size="small" disabled={tokenBusy || !adminTokenInput.trim()}>
                  {tokenBusy ? '验证中...' : '使用 Token 登录'}
                </AppButton>
              </form>
            )}
          </AppCard>
        </div>
      </div>
    );
  }

  const isPluginDisabled = (p: { id: string; kind: string }) =>
    p.kind === 'system' ? disabledSystemPlugins.has(p.id) : disabledFeaturePlugins.has(p.id);

  const coreNav: Array<{
    path: string;
    label: string;
    icon: React.ReactNode;
    count?: number;
    order: number;
  }> = [
    { path: '/', label: '仪表盘', icon: <LayoutDashboard size={15} />, order: 10 },
    ...REGISTERED_MODULE_PAGES.filter((p) => p.group === 'main' && !isPluginDisabled(p)).map((p) => ({
      path: p.path,
      label: p.label,
      icon: p.icon,
      count: p.path === '/conversations' ? counts.conversations : p.path === '/events' ? counts.events : undefined,
      order: p.order,
    })),
    { path: '/plugins', label: '插件中心', icon: <Puzzle size={15} />, count: counts.modules, order: 50 },
    { path: '/settings', label: '系统设置', icon: <Settings size={15} />, order: 70 },
  ].sort((a, b) => a.order - b.order);

  const appPluginNav = REGISTERED_MODULE_PAGES.filter(
    (p) => p.group !== 'main' && !isPluginDisabled(p),
  );

  const openEventDetail = (eventId: string) => {
    setSelectedEventId(eventId);
    setRoute('/events');
  };

  const activeModule = REGISTERED_MODULE_PAGES.find(
    (m) =>
      (m.path === route || m.path.replace(/^\/modules\//, '/plugins/') === route) &&
      !isPluginDisabled(m),
  );

  const visibleOverviewWidgets = REGISTERED_OVERVIEW_WIDGETS.filter(
    (w) => !isPluginDisabled({ id: w.pluginId, kind: w.pluginKind }),
  );
  const visibleAnalyticsWidgets = REGISTERED_ANALYTICS_WIDGETS.filter(
    (w) => !isPluginDisabled({ id: w.pluginId, kind: w.pluginKind }),
  );
  const visibleMessageRenderers = REGISTERED_MESSAGE_RENDERER_ENTRIES
    .filter((entry) => !isPluginDisabled({ id: entry.pluginId, kind: entry.pluginKind }))
    .map((entry) => entry.spec);
  const visibleSettingsTabs = REGISTERED_SETTINGS_TABS.filter(
    (t) => !isPluginDisabled({ id: t.pluginId, kind: t.pluginKind }),
  );

  const hasAnalytics = !disabledSystemPlugins.has('builtin-analytics');
  const hasEvents = !disabledSystemPlugins.has('builtin-events');

  const renderPage = () => {
    if (activeModule) {
      const ModComp = activeModule.component;
      return (
        <PluginErrorBoundary pluginId={activeModule.id}>
          <ModComp
            onNavigate={navigate}
            onChanged={refreshCounts}
            initialSelectedId={selectedEventId}
            onClearSelectedId={() => setSelectedEventId(null)}
          />
        </PluginErrorBoundary>
      );
    }
    if (route === '/plugins' || route === '/modules') return <ModulesPage onNavigate={navigate} onChanged={refreshCounts} />;
    if (route === '/settings') return <SettingsPage onChanged={refreshCounts} />;
    return (
      <OverviewPage
        onNavigate={navigate}
        onSelectEvent={openEventDetail}
        onChanged={refreshCounts}
        hasAnalytics={hasAnalytics}
        hasEvents={hasEvents}
      />
    );
  };

  return (
    <PluginSlotsProvider
      value={{
        overviewWidgets: visibleOverviewWidgets,
        analyticsWidgets: visibleAnalyticsWidgets,
        messageRenderers: visibleMessageRenderers,
        settingsTabs: visibleSettingsTabs,
      }}
    >
    <div className="app-shell">
      <aside className={`app-sidebar ${collapsed ? 'collapsed' : ''}`}>
        <div className="sidebar-brand">
          <div className="sidebar-brand-mark">
            <Bot size={15} />
          </div>
          {!collapsed && (
            <div className="sidebar-brand-text">
              <div className="sidebar-brand-title">QQBot 控制台</div>
              <div className="sidebar-brand-sub">本地工作台</div>
            </div>
          )}
        </div>

        <nav className="sidebar-nav" aria-label="主导航">
          {!collapsed && <div className="sidebar-group-label">控制台</div>}
          {coreNav.map((item) => (
            <button
              key={item.path}
              type="button"
              title={collapsed ? item.label : undefined}
              className={`sidebar-item ${route === item.path.replace(/^\/modules\//, '/plugins/') ? 'active' : ''}`}
              onClick={() => navigate(item.path)}
            >
              <span className="sidebar-item-left">
                {item.icon}
                {!collapsed && <span className="sidebar-item-label">{item.label}</span>}
              </span>
              {!collapsed && typeof item.count === 'number' && item.count > 0 && (
                <span className="sidebar-count">{item.count}</span>
              )}
            </button>
          ))}

          {appPluginNav.length > 0 && (
            <>
              {!collapsed && <div className="sidebar-group-label">业务应用</div>}
              {appPluginNav.map((mod) => (
                <button
                  key={mod.id}
                  type="button"
                  title={collapsed ? mod.label : undefined}
                  className={`sidebar-item ${route === mod.path.replace(/^\/modules\//, '/plugins/') ? 'active' : ''}`}
                  onClick={() => navigate(mod.path)}
                >
                  <span className="sidebar-item-left">
                    {mod.icon}
                    {!collapsed && <span className="sidebar-item-label">{mod.label}</span>}
                  </span>
                </button>
              ))}
            </>
          )}
        </nav>

        <div className="sidebar-footer">
          {!collapsed && (
            <div className="sidebar-status-line">
              <span
                className="status-dot"
                style={{
                  background: counts.connected ? 'var(--ds-presence-online)' : 'var(--ds-action-warning)',
                }}
              />
              <span>{counts.mode === 'mock' ? '模拟运行中' : counts.connected ? 'QQ 已连接' : '未连接 QQ'}</span>
            </div>
          )}
          <div className="sidebar-footer-row">
            {authEnabled && (
              <>
                <AppButton
                  variant="ghost"
                  size="small"
                  iconOnly
                  aria-label="修改密码"
                  title="修改密码"
                  onClick={() => {
                    setPwdError('');
                    setPwdSuccess('');
                    setNewUsernameInput(currentUser);
                    setPasswordDrawerOpen(true);
                  }}
                >
                  <KeyRound size={15} />
                </AppButton>
                <AppButton
                  variant="ghost"
                  size="small"
                  iconOnly
                  aria-label="退出登录"
                  title="退出登录"
                  onClick={() => void handleLogout()}
                >
                  <LogOut size={15} />
                </AppButton>
              </>
            )}
            <AppButton
              variant="ghost"
              size="small"
              iconOnly
              aria-label="社区与反馈"
              title="社区与反馈"
              onClick={() => {
                setCommunityNotice('');
                setCommunityOpen(true);
              }}
            >
              <LifeBuoy size={15} />
            </AppButton>
            <AppButton
              variant="ghost"
              size="small"
              iconOnly
              aria-label={theme === 'dark' ? '切换到浅色模式' : '切换到暗色模式'}
              title={theme === 'dark' ? '浅色模式' : '暗色模式'}
              onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            >
              {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
            </AppButton>
            <AppButton
              variant="ghost"
              size="small"
              iconOnly
              aria-label={collapsed ? '展开侧边栏' : '收起侧边栏'}
              title={collapsed ? '展开侧边栏' : '收起侧边栏'}
              onClick={() => setCollapsed((c) => !c)}
            >
              {collapsed ? <PanelLeftOpen size={15} /> : <PanelLeftClose size={15} />}
            </AppButton>
          </div>
        </div>
      </aside>

      <main className="app-main">
        {authEnabled && mustChangePassword && !bannerDismissed && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              padding: '10px 18px',
              fontSize: 12,
              color: 'var(--ds-accent)',
              background: 'var(--ds-brand-fill-subtle)',
              borderBottom: '1px solid var(--ds-border)',
            }}
          >
            <span>当前仍在使用首次启动生成的随机初始密码，建议尽快修改以保障安全。</span>
            <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
              <AppButton
                variant="primary"
                size="small"
                onClick={() => {
                  setPwdError('');
                  setPwdSuccess('');
                  setNewUsernameInput(currentUser);
                  setPasswordDrawerOpen(true);
                }}
              >
                立即修改
              </AppButton>
              <AppButton variant="ghost" size="small" onClick={() => setBannerDismissed(true)}>
                稍后
              </AppButton>
            </div>
          </div>
        )}
        {renderPage()}
      </main>

      <AppDrawer open={passwordDrawerOpen} title="修改管理员账号与密码" onClose={() => setPasswordDrawerOpen(false)}>
        <form onSubmit={(e) => void handleChangePassword(e)} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="setting-row-help">
            修改密码后，所有其他设备的登录会话会立即失效，当前浏览器会自动刷新凭证。
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <label className="setting-row-help" htmlFor="qqbot-pwd-user">用户名（可选）</label>
            <AppInput id="qqbot-pwd-user" value={newUsernameInput} onChange={setNewUsernameInput} placeholder={currentUser} />
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <label className="setting-row-help" htmlFor="qqbot-pwd-cur">当前密码</label>
            <AppInput
              id="qqbot-pwd-cur"
              type="password"
              value={curPwd}
              onChange={setCurPwd}
              placeholder="输入当前密码"
              autoComplete="current-password"
            />
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <label className="setting-row-help" htmlFor="qqbot-pwd-new">新密码（至少 8 位）</label>
            <AppInput
              id="qqbot-pwd-new"
              type="password"
              value={newPwd}
              onChange={setNewPwd}
              placeholder="输入新密码"
              autoComplete="new-password"
            />
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <label className="setting-row-help" htmlFor="qqbot-pwd-confirm">确认新密码</label>
            <AppInput
              id="qqbot-pwd-confirm"
              type="password"
              value={confirmPwd}
              onChange={setConfirmPwd}
              placeholder="再次输入新密码"
              autoComplete="new-password"
            />
          </div>
          {pwdError && (
            <div style={{ fontSize: 12, color: 'var(--ds-action-danger)' }}>{pwdError}</div>
          )}
          {pwdSuccess && (
            <div style={{ fontSize: 12, color: 'var(--ds-accent)' }}>{pwdSuccess}</div>
          )}
          <AppButton type="submit" variant="primary" disabled={pwdBusy || !curPwd || !newPwd || !confirmPwd}>
            {pwdBusy ? '保存中...' : '保存新密码'}
          </AppButton>
        </form>
      </AppDrawer>

      <AppDrawer open={communityOpen} title="社区与反馈" onClose={() => setCommunityOpen(false)}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {communityNotice && (
            <div
              style={{
                padding: '10px 12px',
                borderRadius: 8,
                fontSize: 12,
                color: 'var(--ds-accent)',
                background: 'var(--ds-brand-fill-subtle)',
                border: '1px solid var(--ds-border)',
              }}
            >
              {communityNotice}
            </div>
          )}

          <AppCard
            title="工具 Bug 与迭代建议（GitHub Issues）"
            description="报告底座、SDK、控制台或 Skill 文档问题；自动脱敏，不含密钥与聊天正文。"
          >
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              <AppButton variant="primary" size="small" disabled={communityBusy} onClick={() => void handleOpenBugIssue()}>
                <Bug size={14} />
                一键提 Bug
              </AppButton>
              <AppButton variant="outline" size="small" disabled={communityBusy} onClick={() => void handleDownloadIssueReport()}>
                <Download size={14} />
                下载 .md 报告
              </AppButton>
              <AppButton
                variant="outline"
                size="small"
                onClick={() =>
                  window.open(`${GITHUB_REPO}/issues/new?template=feature_request.yml`, '_blank', 'noopener,noreferrer')
                }
              >
                <Sparkles size={14} />
                提功能 / Skill 建议
              </AppButton>
            </div>
          </AppCard>

          <AppCard
            title="晒机器人与分享插件（GitHub Discussions）"
            description="在 Show & Tell 分类展示你做的机器人效果，或分享可复用的 plugins/<id> 插件。"
          >
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              <AppButton
                variant="outline"
                size="small"
                onClick={() =>
                  window.open(
                    `${GITHUB_REPO}/discussions/new?category=show-and-tell`,
                    '_blank',
                    'noopener,noreferrer',
                  )
                }
              >
                <ExternalLink size={14} />
                发布展示 / 分享插件
              </AppButton>
              <AppButton
                variant="ghost"
                size="small"
                onClick={() => window.open(`${GITHUB_REPO}/discussions`, '_blank', 'noopener,noreferrer')}
              >
                逛讨论区
              </AppButton>
            </div>
          </AppCard>

          <AppCard
            title="QQ 平台接口异常（官方小助手 3889000008）"
            description="持续 5xx、状态封禁（4914/4915）或权限同步问题，建议带脱敏反馈单联系平台小助手。"
          >
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              <AppButton variant="outline" size="small" disabled={communityBusy} onClick={() => void handleCopySupportTicket()}>
                <Copy size={14} />
                复制平台反馈单
              </AppButton>
              <AppButton
                variant="ghost"
                size="small"
                onClick={() => window.open('https://bot.q.qq.com/s/uckE84ipNe', '_blank', 'noopener,noreferrer')}
              >
                <ExternalLink size={14} />
                联系平台小助手
              </AppButton>
            </div>
          </AppCard>
        </div>
      </AppDrawer>
    </div>
    </PluginSlotsProvider>
  );
};
