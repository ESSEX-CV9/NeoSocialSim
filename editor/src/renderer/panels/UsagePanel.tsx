import type { PanelProps } from './types.js';
import { UsagePanel as SharedUsagePanel } from '@socialsim/ui';
import { useActiveWorld } from '../hooks/useActiveWorld.js';
import { editorLlmApi } from './llm-api.js';

/** LLM 用量面板：逻辑已抽到共享包 @socialsim/ui（与 studio 共用），本文件只做编辑器侧适配。 */
export function UsagePanel(_props: PanelProps) {
  const world = useActiveWorld();
  return (
    <SharedUsagePanel
      api={editorLlmApi}
      activeWorld={world.connected ? { id: world.id, name: world.name } : null}
      locale="zh-CN"
    />
  );
}
