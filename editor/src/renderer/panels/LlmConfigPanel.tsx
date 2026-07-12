import type { PanelProps } from './types.js';
import { LlmConfigPanel as SharedLlmConfigPanel } from '@socialsim/ui';
import { useActiveWorld } from '../hooks/useActiveWorld.js';
import { editorLlmApi } from './llm-api.js';

/**
 * LLM 配置面板：逻辑已抽到共享包 @socialsim/ui（与 studio 共用），本文件只做编辑器侧适配——
 * 数据层连编辑器后端（见 llm-api.ts），语言固定中文（编辑器暂未 i18n）。
 */
export function LlmConfigPanel(_props: PanelProps) {
  const world = useActiveWorld();
  return (
    <SharedLlmConfigPanel
      api={editorLlmApi}
      activeWorld={world.connected ? { id: world.id, name: world.name } : null}
      locale="zh-CN"
    />
  );
}
