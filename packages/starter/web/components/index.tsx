import React from 'react';
import { Search } from 'lucide-react';

export interface AppButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'default' | 'primary' | 'outline' | 'ghost' | 'text' | 'danger' | 'danger-text';
  size?: 'small' | 'medium' | 'large' | 'inline';
  iconOnly?: boolean;
  full?: boolean;
}

export const AppButton: React.FC<AppButtonProps> = ({
  variant = 'default',
  size = 'medium',
  iconOnly = false,
  full = false,
  className = '',
  type = 'button',
  ...rest
}) => {
  const classes = [
    'btn',
    variant !== 'default' ? variant : '',
    size !== 'medium' ? size : '',
    iconOnly ? 'icon-only' : '',
    full ? 'full' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');
  return <button type={type} className={classes} {...rest} />;
};

export interface AppCardProps {
  title?: string;
  description?: string;
  actions?: React.ReactNode;
  flush?: boolean;
  borderlessHeader?: boolean;
  children: React.ReactNode;
}

export const AppCard: React.FC<AppCardProps> = ({
  title,
  description,
  actions,
  flush = false,
  borderlessHeader = false,
  children,
}) => (
  <section className="app-card">
    {(title || description || actions) && (
      <div className={`app-card-header ${borderlessHeader ? 'borderless' : ''}`}>
        <div style={{ minWidth: 0 }}>
          {title && <h2 className="app-card-title">{title}</h2>}
          {description && <p className="app-card-desc">{description}</p>}
        </div>
        {actions && <div className="row-actions">{actions}</div>}
      </div>
    )}
    <div className={flush ? 'app-card-body flush' : 'app-card-body'}>{children}</div>
  </section>
);

export const TopBar: React.FC<{
  title: string;
  badge?: React.ReactNode;
  actions?: React.ReactNode;
}> = ({ title, badge, actions }) => (
  <header className="topbar">
    <div className="topbar-left">
      <h1 className="topbar-title">{title}</h1>
      {badge}
    </div>
    {actions && <div className="topbar-right">{actions}</div>}
  </header>
);

export const SearchInput: React.FC<{
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
}> = ({ value, onChange, placeholder = '搜索…' }) => (
  <div className="search-box">
    <Search size={14} className="search-icon" />
    <input
      type="text"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      aria-label={placeholder}
    />
  </div>
);

export interface PillTabOption<T extends string = string> {
  value: T;
  label: string;
}

export function AppPillTabs<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: PillTabOption<T>[];
  onChange: (next: T) => void;
}) {
  return (
    <div className="pill-tabs" role="tablist">
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          role="tab"
          aria-selected={opt.value === value}
          className={`pill-tab ${opt.value === value ? 'active' : ''}`}
          onClick={() => onChange(opt.value)}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

export const AppStatusBadge: React.FC<{
  tone: 'success' | 'warning' | 'error' | 'info' | 'neutral';
  label: string;
}> = ({ tone, label }) => (
  <span className={`status-pill ${tone}`}>
    <span className="status-dot" />
    {label}
  </span>
);

export const AppEmptyState: React.FC<{
  icon?: React.ReactNode;
  title: string;
  description?: string;
  action?: React.ReactNode;
  framed?: boolean;
}> = ({ icon, title, description, action, framed = true }) => (
  <div className={`empty-state ${framed ? '' : 'unframed'}`}>
    {icon && <div className="empty-state-icon">{icon}</div>}
    <div className="empty-state-title">{title}</div>
    {description && <div className="empty-state-desc">{description}</div>}
    {action && <div style={{ marginTop: 8 }}>{action}</div>}
  </div>
);

export const AppKpiGrid: React.FC<{
  items: Array<{ label: string; value: string | number; icon?: React.ReactNode }>;
}> = ({ items }) => (
  <div className="kpi-grid">
    {items.map((item) => (
      <div className="kpi-card" key={item.label}>
        <div className="kpi-top">
          <div className="kpi-label">{item.label}</div>
          {item.icon && <div className="kpi-icon">{item.icon}</div>}
        </div>
        <div className="kpi-value tabular-nums">{item.value}</div>
      </div>
    ))}
  </div>
);

export const AppSwitch: React.FC<{
  checked: boolean;
  onChange: (next: boolean) => void;
  ariaLabel: string;
  disabled?: boolean;
}> = ({ checked, onChange, ariaLabel, disabled = false }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={ariaLabel}
    disabled={disabled}
    className={`app-switch ${checked ? 'checked' : ''}`}
    onClick={() => onChange(!checked)}
  >
    <span className="app-switch-thumb" />
  </button>
);

export interface AppInputProps {
  id?: string;
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
  type?: 'text' | 'password' | 'time';
  maxLength?: number;
  showCounter?: boolean;
  disabled?: boolean;
  error?: string;
  ariaLabel?: string;
  autoComplete?: string;
}

export const AppInput: React.FC<AppInputProps> = ({
  id,
  value,
  onChange,
  placeholder,
  type = 'text',
  maxLength,
  showCounter = false,
  disabled = false,
  error,
  ariaLabel,
  autoComplete,
}) => {
  const over = typeof maxLength === 'number' && value.length > maxLength;
  const hasCounter = showCounter && typeof maxLength === 'number';
  return (
    <div className="field-group">
      <div className={`input-wrap ${over || error ? 'error' : ''} ${disabled ? 'disabled' : ''}`}>
        <input
          id={id}
          type={type}
          className={`input-el ${hasCounter ? 'with-counter' : ''}`}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          disabled={disabled}
          autoComplete={autoComplete}
          aria-label={ariaLabel}
          aria-invalid={over || Boolean(error)}
        />
        {hasCounter && (
          <span className={`input-counter single ${over ? 'over' : ''}`}>
            {value.length}/{maxLength}
          </span>
        )}
      </div>
      {(error || over) && (
        <span className="control-help error">{error ?? `最多 ${maxLength} 字`}</span>
      )}
    </div>
  );
};

export const AppTextarea: React.FC<{
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
  maxLength?: number;
  rows?: number;
  disabled?: boolean;
  error?: string;
  ariaLabel?: string;
}> = ({ value, onChange, placeholder, maxLength, rows = 4, disabled = false, error, ariaLabel }) => {
  const over = typeof maxLength === 'number' && value.length > maxLength;
  return (
    <div className="field-group">
      <div className={`input-wrap textarea-wrap ${over || error ? 'error' : ''} ${disabled ? 'disabled' : ''}`}>
        <textarea
          rows={rows}
          className="textarea-el"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          disabled={disabled}
          aria-label={ariaLabel}
          aria-invalid={over || Boolean(error)}
        />
        {typeof maxLength === 'number' && (
          <span className={`input-counter multi ${over ? 'over' : ''}`}>
            {value.length}/{maxLength}
          </span>
        )}
      </div>
      {(error || over) && (
        <span className="control-help error">{error ?? `最多 ${maxLength} 字`}</span>
      )}
    </div>
  );
};

export const SecretInput: React.FC<{
  value: string;
  onChange: (next: string) => void;
  configured: boolean;
  masked?: string;
  placeholder?: string;
  help?: string;
}> = ({ value, onChange, configured, masked, placeholder, help }) => (
  <div className="field-group">
    <AppInput
      type="password"
      value={value}
      onChange={onChange}
      placeholder={configured ? `已保存（${masked || '••••••'}），留空不变` : (placeholder ?? '粘贴密钥，仅存本地')}
    />
    {help && <span className="control-help">{help}</span>}
  </div>
);

export const AppDrawer: React.FC<{
  open: boolean;
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}> = ({ open, title, onClose, children }) => {
  if (!open) return null;
  return (
    <div
      className="drawer-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="drawer-panel">
        <div className="drawer-header">
          <h2 className="drawer-title">{title}</h2>
          <AppButton variant="ghost" size="small" onClick={onClose}>
            关闭
          </AppButton>
        </div>
        <div className="drawer-body">{children}</div>
      </div>
    </div>
  );
};

export {
  PluginSlotsProvider,
  usePluginSlots,
  type PluginSlotsContextValue,
  type PluginWidgetSlotItem,
} from './PluginSlotsContext';
