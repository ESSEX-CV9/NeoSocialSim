import type { FunctionComponent } from 'react';

/**
 * 面板 prop 契约（自建外壳，取代 dockview 的 IDockviewPanelProps）。
 * 面板是普通 React 组件；工作区容器把该栏的静态参数经 params 传入（如内容池默认 tab）。
 * 跨面板联动（当前选中实体等）不走 props，走模块级 store（state/focus-store 等）。
 */
export interface PanelProps {
  /** 该栏的静态参数（工作区定义里给定，如 { tab: 'grammar' }）。 */
  params?: Record<string, unknown> | undefined;
}

export type PanelComponent = FunctionComponent<PanelProps>;
