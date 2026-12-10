import { Component, type ErrorInfo, type ReactNode } from 'react';

type PluginSurfaceErrorBoundaryProps = {
  readonly pluginId?: string;
  readonly fallbackMessage: string;
  readonly retryLabel: string;
  readonly children: ReactNode;
};

type PluginSurfaceErrorBoundaryState = {
  readonly hasError: boolean;
  readonly retryCount: number;
};

/**
 * Isolates runtime render errors inside plugin-provided UI surfaces so a
 * faulty plugin never crashes or freezes the main Serpent UI.
 */
export class PluginSurfaceErrorBoundary extends Component<
  PluginSurfaceErrorBoundaryProps,
  PluginSurfaceErrorBoundaryState
> {
  override state: PluginSurfaceErrorBoundaryState = {
    hasError: false,
    retryCount: 0,
  };

  static getDerivedStateFromError(): Partial<PluginSurfaceErrorBoundaryState> {
    return { hasError: true };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[plugin-surface-error-boundary]', {
      pluginId: this.props.pluginId,
      error,
      componentStack: info.componentStack,
    });
  }

  #handleRetry = (): void => {
    this.setState((prev) => ({
      hasError: false,
      retryCount: prev.retryCount + 1,
    }));
  };

  override render(): ReactNode {
    if (this.state.hasError) {
      return (
        <div className="plugin-view-host-crashed" role="alert">
          <span>{this.props.fallbackMessage}</span>
          <button onClick={this.#handleRetry} type="button">
            {this.props.retryLabel}
          </button>
        </div>
      );
    }
    return (
      <div className="plugin-surface-boundary-inner" key={this.state.retryCount}>
        {this.props.children}
      </div>
    );
  }
}
