import { useI18n } from '@socialsim/ui';
import { panelById } from '../panels/registry.js';

/** 按注册表 id 渲染一个面板（工作区栏与搭世界枢纽共用）。 */
export function PanelBody({ type, params }: { type: string; params?: Record<string, unknown> | undefined }) {
  const { t } = useI18n();
  const def = panelById[type];
  if (!def) return <div className="p-3 text-xs text-(--text-dim)">{t('shell.unknownPanel', { type })}</div>;
  const C = def.component;
  return <C params={params} />;
}
