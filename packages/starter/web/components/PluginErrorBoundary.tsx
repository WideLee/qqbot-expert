import React from 'react';
import { AppCard } from './index';

interface PluginErrorBoundaryProps {
  pluginId: string;
  children: React.ReactNode;
}

interface PluginErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class PluginErrorBoundary extends React.Component<
  PluginErrorBoundaryProps,
  PluginErrorBoundaryState
> {
  constructor(props: PluginErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: Error): PluginErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || '插件页面渲染异常',
    };
  }

  override render() {
    if (this.state.hasError) {
      return (
        <div className="workspace-body">
          <AppCard
            title={`插件「${this.props.pluginId}」渲染异常（已隔离）`}
            description="该插件的前端组件发生错误，不影响其他功能与控制台使用。"
          >
            <div className="app-alert warning">{this.state.errorMessage}</div>
          </AppCard>
        </div>
      );
    }
    return this.props.children;
  }
}
