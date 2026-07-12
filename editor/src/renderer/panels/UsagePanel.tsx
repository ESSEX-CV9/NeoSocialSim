import type { PanelProps } from './types.js';
import { UsagePanel as SharedUsagePanel, useI18n } from '@socialsim/ui';
import { useActiveWorld } from '../hooks/useActiveWorld.js';
import { editorLlmApi } from './llm-api.js';

/** LLM 用量面板：逻辑已抽到共享包 @socialsim/ui（与 studio 共用），本文件只做编辑器侧适配。语言跟随全局 i18n。 */
export function UsagePanel(_props: PanelProps) {
  const world = useActiveWorld();
  const { locale } = useI18n();
  return (
    <SharedUsagePanel
      api={editorLlmApi}
      activeWorld={world.connected ? { id: world.id, name: world.name } : null}
      locale={locale}
    />
  );
}
