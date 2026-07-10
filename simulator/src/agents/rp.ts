import type { AgentPromptOverride } from '@socialsim/shared';
import type { ContentBlock, LLMProvider } from '../llm/types.js';
import type { LLMScheduler } from '../llm/scheduler.js';
import type { ToolExecutor, ToolContext } from '../llm/tools.js';
import { withEmbeds, type MediaSession } from '../llm/media-tools.js';
import { blk, renderXml, applyPromptOverrides, applyToolOverrides, type PromptBlock } from '../prompt/blocks.js';
import { AgentRuntime } from '../llm/agent-runtime.js';

/**
 * RP 生成 agent（设计 m5-llm-statemachine-bridge §2.2）：拿下行桥拼好的角色提示词 + CA 备的料，生成内容。
 * 两档同一实现（m5-context-assembly §6.1/§6.2）：差别只在注入哪些工具——调用方经注入闸给了媒体工具则走
 * 工具循环（写手可自行找图、attach_media 选定附件），没给则是单次调用、无从配图。
 * 生成与发布解耦——RP 只产文字 + 附件选择，发布由 commit 负责。
 */

/** 注入给写手的媒体工具面（llm-content-source 按 §6.2 注入闸构造；不注入传 undefined）。 */
export interface RpMediaTools {
  executor: ToolExecutor;
  /** 会话持有 编号→素材 映射与已选附件（循环结束后从这里取 mediaIds）。 */
  session: MediaSession;
  toolContext: ToolContext;
  /** 工具循环安全阀（tuning context.rp.maxSteps）。 */
  maxSteps: number;
}

export interface RpGenerated {
  text: string;
  /** 写手经 attach_media 选定的已入库附件（未注入媒体工具时恒空）。 */
  mediaIds: string[];
}

function textOf(content: ContentBlock[]): string {
  return content.filter((b): b is ContentBlock & { type: 'text' } => b.type === 'text').map((b) => b.text).join('\n').trim();
}

/** RP 收尾触发指令（输出规则已移入系统提示词的 <output_rules>；导出供作者覆盖面板列默认块）。 */
export const RP_INSTRUCTION = 'Write it now — as yourself, true to your current state above. Output the post text only.';

/**
 * 生成一段内容。systemPrompt = 下行桥组装的完整角色提示词（基础人设 + 各参数命中档模块 + 例帖 + 任务）。
 * material = CA 备的料（可空）。返回文本与附件选择，失败/空返回 null。
 */
export async function runRpGeneration(
  provider: LLMProvider,
  model: string,
  scheduler: LLMScheduler,
  systemPrompt: string,
  material: string,
  maxTokens = 512,
  media?: RpMediaTools,
  ov?: AgentPromptOverride,
): Promise<RpGenerated | null> {
  const blocks: PromptBlock[] = [];
  if (material.trim()) blocks.push(blk('context_material', '备料', 'dynamic', material.trim(), 'context_material'));
  blocks.push(blk('instructions', '收尾指令', 'static', RP_INSTRUCTION));
  const userMessage = renderXml(applyPromptOverrides('user', blocks, ov));

  if (!media) {
    const res = await scheduler.enqueue('normal', 'RP', () =>
      provider.chat({ system: systemPrompt, messages: [{ role: 'user', content: userMessage }], model, maxTokens }),
    );
    const text = textOf(res.content);
    return text ? { text, mediaIds: [] } : null;
  }

  const executor = ov ? { ...media.executor, definitions: applyToolOverrides(media.executor.definitions, ov) } : media.executor;
  const runtime = new AgentRuntime(provider, executor);
  const res = await scheduler.enqueue('normal', 'RP', () =>
    runtime.run({
      systemPrompt,
      userMessage,
      toolContext: media.toolContext,
      model,
      maxSteps: media.maxSteps,
      maxTokens,
    }),
  );
  const text = res.finalText.trim();
  // 嵌入视频（m5-behavior-parity §3）：选中的链接卡附在正文末尾，网站渲染成播放卡片（单点在此，两档共用）。
  return text ? { text: withEmbeds(text, media.session), mediaIds: media.session.attachedIds() } : null;
}
