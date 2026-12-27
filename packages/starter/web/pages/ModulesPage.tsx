import React, { useCallback, useEffect, useState } from 'react';
import { ArrowUpRight, Package, Puzzle } from 'lucide-react';
import {
  AppButton,
  AppDrawer,
  AppEmptyState,
  AppStatusBadge,
  AppSwitch,
  TopBar,
} from '../components/index';

interface ModuleItem {
  id: string;
  name: string;
  description: string;
  version: string;
  enabled: boolean;
  scheduleCount: number;
  routeCount: number;
  nav: { path: string; label: string };
}

interface ExportPayload {
  manifest: Record<string, unknown>;
  files: string[];
  isolatedSecretsNote: string;
}

export const ModulesPage: React.FC<{ onNavigate: (path: string) => void }> = ({ onNavigate }) => {
  const [modules, setModules] = useState<ModuleItem[]>([]);
  const [exporting, setExporting] = useState<{ mod: ModuleItem; data: ExportPayload } | null>(null);

  const load = useCallback(() => {
    void fetch('/api/modules')
      .then((r) => r.json())
      .then((j: { items: ModuleItem[] }) => setModules(j.items ?? []))
      .catch(() => {});
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const toggle = async (id: string, enabled: boolean) => {
    await fetch(`/api/modules/${encodeURIComponent(id)}/toggle`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled }),
    });
    load();
  };

  const openExport = async (mod: ModuleItem) => {
    const res = await fetch(`/api/modules/${encodeURIComponent(mod.id)}/export`);
    const data = (await res.json()) as ExportPayload;
    setExporting({ mod, data });
  };

  return (
    <>
      <TopBar
        title="模块中心"
        badge={<AppStatusBadge tone="neutral" label={`${modules.length} 个模块`} />}
      />

      <div className="workspace-body">
        {modules.length === 0 ? (
          <AppEmptyState
            icon={<Puzzle size={22} />}
            title="暂无已挂载模块"
            description="在对话中告诉 AI 你想要的功能，新模块会自动挂载到这里。"
          />
        ) : (
          <div className="modules-grid">
            {modules.map((mod) => (
              <div key={mod.id} className="module-card">
                <div className="module-card-head">
                  <div className="module-card-identity">
                    <div className="module-icon-box">
                      <Puzzle size={16} />
                    </div>
                    <div style={{ minWidth: 0 }}>
                      <div className="module-title">
                        <span>{mod.name}</span>
                        <span className="mono-text" style={{ fontWeight: 400, color: 'var(--ds-icon-muted)' }}>
                          v{mod.version}
                        </span>
                      </div>
                      <div className="module-meta">
                        {mod.routeCount} 接口 · {mod.scheduleCount} 定时
                      </div>
                    </div>
                  </div>
                  <AppSwitch
                    checked={mod.enabled}
                    ariaLabel={`启用 ${mod.name}`}
                    onChange={(next) => void toggle(mod.id, next)}
                  />
                </div>

                <div className="module-desc">{mod.description}</div>

                <div className="module-card-foot">
                  <AppStatusBadge tone={mod.enabled ? 'success' : 'neutral'} label={mod.enabled ? '已启用' : '已停用'} />
                  <div className="row-actions">
                    <AppButton variant="ghost" size="small" onClick={() => void openExport(mod)}>
                      <Package size={13} />
                      导出清单
                    </AppButton>
                    <AppButton variant="outline" size="small" onClick={() => onNavigate(mod.nav.path)}>
                      管理页
                      <ArrowUpRight size={13} />
                    </AppButton>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}

        <AppDrawer
          open={Boolean(exporting)}
          title={`导出模块：${exporting?.mod.name ?? ''}`}
          onClose={() => setExporting(null)}
        >
          {exporting && (
            <>
              <div className="app-alert info">{exporting.data.isolatedSecretsNote}</div>
              <div>
                <div className="field-label" style={{ marginBottom: 6 }}>
                  模块契约（module.json）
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
