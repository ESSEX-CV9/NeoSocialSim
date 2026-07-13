import type { PanelProps } from './types.js';
import { LlmRolesPanel as SharedLlmRolesPanel, useI18n } from '@socialsim/ui';
import { useActiveWorld } from '../hooks/useActiveWorld.js';
import { editorLlmApi } from './llm-api.js';

/**
 * LLM「档位与调用环节」面板：从 LlmConfigPanel 拆出（模型档位 + 调用环节 + 看图），逻辑在共享包 @socialsim/ui。
 * 本文件只做编辑器侧适配（数据层连编辑器后端、语言跟随全局 i18n）。默认与「用量」同组两标签。
 */
export function LlmRolesPanel(_props: PanelProps) {
  const world = useActiveWorld();
  const { locale } = useI18n();
  return (
    <SharedLlmRolesPanel
      api={editorLlmApi}
      activeWorld={world.connected ? { id: world.id, name: world.name } : null}
      locale={locale}
    />
  );
}
