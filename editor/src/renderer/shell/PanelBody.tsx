import { panelById } from '../panels/registry.js';

/** 按注册表 id 渲染一个面板（工作区栏与搭世界枢纽共用）。 */
export function PanelBody({ type, params }: { type: string; params?: Record<string, unknown> | undefined }) {
  const def = panelById[type];
  if (!def) return <div className="p-3 text-xs text-(--dim)">未知面板：{type}</div>;
  const C = def.component;
  return <C params={params} />;
}
