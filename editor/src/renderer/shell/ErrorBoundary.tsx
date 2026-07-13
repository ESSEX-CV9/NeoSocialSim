import { Component, type ReactNode } from 'react';

/**
 * 面板区错误边界：某个面板渲染抛异常时，只在此区域显示可读错误 + 「重试」，其余外壳（rail/顶栏/状态条）保持可用，
 * 而不是整棵 React 树卸载、只剩背景图。文案从外部传入（保持组件与 i18n 解耦，且不依赖可能已坏的上下文）。
 */
interface Props {
  children: ReactNode;
  title: string;
  hint: string;
  retryLabel: string;
}
interface State {
  error: Error | null;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: unknown): void {
    console.error('[renderer] 面板崩溃：', error, info);
  }

  private reset = (): void => this.setState({ error: null });

  render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="h-full w-full flex items-center justify-center p-8 text-(--text) overflow-auto">
        <div className="max-w-xl rounded-xl border border-(--crit) bg-(--surface) p-5">
          <div className="flex items-center gap-2 font-semibold text-(--crit)">
            <i className="ri-error-warning-line" /> {this.props.title}
          </div>
          <p className="mt-2 mb-0 text-xs text-(--text-dim)">{this.props.hint}</p>
          <pre className="mt-3 max-h-48 overflow-auto rounded-lg bg-(--card) p-2.5 text-[11px] text-(--crit) whitespace-pre-wrap break-all">
            {String(error.stack || error.message || error)}
          </pre>
          <button onClick={this.reset} className="mt-3 rounded-lg px-3 py-1.5 text-xs border border-(--border) bg-(--card)">
            {this.props.retryLabel}
          </button>
        </div>
      </div>
    );
  }
}
