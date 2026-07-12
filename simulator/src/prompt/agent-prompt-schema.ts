import type { AgentPromptBlockMeta, AgentPromptSchema, AgentPromptToolMeta } from '@socialsim/shared';
import { isCoreTool } from '@socialsim/shared';
import { caSystemBlocks, caToolDefs } from '../agents/ca.js';
import { statusSystemBlocks, statusToolDefs } from '../agents/status.js';
import { lifeSystemBlocks, lifeToolDefs } from '../agents/life.js';
import { batchSystemBlocks, batchToolDefs } from '../agents/batch.js';
import { replyBatchSystemBlocks, replyBatchToolDefs } from '../agents/reply-batch.js';
import { storySystemBlocks, storyResearchBlocks, storyToolDefs } from '../agents/story.js';
import { RP_INSTRUCTION } from '../agents/rp.js';
import { ROUND_MECHANICS, roundToolDefs } from '../systems/rp-round.js';
import { DM_MECHANICS, dmToolDefs } from '../systems/dm-round.js';
import { mediaToolDefs } from '../llm/media-tools.js';
import { RP_IDENTITY, RP_OUTPUT_RULES } from './persona-prompt.js';
import type { ToolDefinition } from '../llm/types.js';
import type { PromptBlock } from './blocks.js';

/**
 * 全部 agent 上下文的块结构（设计 docs/llm-layer/m5-agent-prompt-authoring.md §5）：
 * 供作者覆盖面板列「默认」列与知道有哪些键可覆盖/前后插入。功能 agent（ca/status/life/batch）的系统块
 * 取自各 agent 的真块函数（唯一真源、不漂）；RP 系统提示词多为数值/上下文动态拼、仅框架前言与输出规则可整块覆盖、
 * 其余为动态块作前后插入锚点。含运行时数字插值的 instr.* 用户块本轮不列；工具面板亦属后续，tools 暂空。
 */

function metasFrom(blocks: PromptBlock[], stream: 'system' | 'user'): AgentPromptBlockMeta[] {
  return blocks.map((b) => ({ key: b.key, label: b.label, kind: b.kind, stream, defaultText: b.text }));
}

function anchor(key: string, label: string, stream: 'system' | 'user'): AgentPromptBlockMeta {
  return { key, label, kind: 'dynamic', stream, defaultText: '' };
}

function staticBlock(key: string, label: string, stream: 'system' | 'user', defaultText: string): AgentPromptBlockMeta {
  return { key, label, kind: 'static', stream, defaultText };
}

function toolMetas(defs: ToolDefinition[], agentId: string): AgentPromptToolMeta[] {
  return defs.map((d) => ({ name: d.name, description: d.description, ...(isCoreTool(agentId, d.name) ? { core: true } : {}) }));
}

export function describeAgentPrompts(): AgentPromptSchema {
  const rpDynamicAnchors: AgentPromptBlockMeta[] = [
    ['rp.persona', '基础人设'],
    ['rp.live.lifelines', '你最近的日子'],
    ['rp.live.selfPosts', '你最近发过的'],
    ['rp.live.events', '最近发生在你身上的'],
    ['rp.live.thread', '这串对话的来龙去脉'],
    ['rp.live.now', '当下'],
    ['rp.examples', '例帖库'],
    ['rp.extra', '补充说明'],
    ['rp.task', '任务'],
  ].map(([k, l]) => anchor(k!, l!, 'system'));

  return {
    agents: [
      { id: 'ca', label: 'CA 备料', tools: toolMetas(caToolDefs(), 'ca'), blocks: metasFrom(caSystemBlocks(), 'system') },
      {
        id: 'rp',
        label: 'RP·半 LLM 生成',
        note: '系统提示词由角色人设/数值/上下文动态拼；可整块覆盖的静态块只有「框架前言」和「输出规则」，其余为动态块（只能前后插入）。媒体工具仅在配图/配视频注入闸开时给（search_video 只在抽中视频帖时进面）。',
        tools: toolMetas(mediaToolDefs(true), 'rp'),
        blocks: [
          staticBlock('sys.preamble', '框架前言', 'system', ''),
          staticBlock('rp.identity', '身份', 'system', RP_IDENTITY),
          ...rpDynamicAnchors,
          staticBlock('rp.output_rules', '输出规则', 'system', RP_OUTPUT_RULES),
          anchor('context_material', '备料', 'user'),
          staticBlock('instructions', '收尾指令', 'user', RP_INSTRUCTION),
        ],
      },
      {
        id: 'rp_round',
        label: 'RP·纯 LLM 回合',
        note: '系统提示词与「RP·半 LLM 生成」共用 rp 覆盖，此处只列回合独有的用户块。',
        tools: toolMetas([...roundToolDefs(), ...mediaToolDefs(true)], 'rp_round'),
        blocks: [
          anchor('context_material', '备料', 'user'),
          staticBlock('mechanics', '回合玩法', 'user', ROUND_MECHANICS),
        ],
      },
      {
        id: 'dm_round',
        label: '私聊回合',
        note: '系统提示词与 RP 共用 rp 覆盖（人设卡走既有下行桥，genre=私信）；此处只列私聊独有的用户块与工具。',
        tools: toolMetas(dmToolDefs(), 'dm_round'),
        blocks: [
          anchor('context_material', '备料', 'user'),
          anchor('conversation', '会话记录', 'user'),
          staticBlock('mechanics', '私聊玩法', 'user', DM_MECHANICS),
        ],
      },
      {
        id: 'status',
        label: 'Status 回写',
        tools: toolMetas(statusToolDefs(), 'status'),
        blocks: [
          ...metasFrom(statusSystemBlocks(), 'system'),
          staticBlock('tools_hint', '工具引导', 'user', ''),
          staticBlock('instructions', '收尾指令', 'user',
            'Report your judgement through emit_param_ops. If nothing meaningfully changed, submit an empty ops list.'),
        ],
      },
      { id: 'life', label: '生活推演', tools: toolMetas(lifeToolDefs(), 'life'), blocks: metasFrom(lifeSystemBlocks(), 'system') },
      { id: 'batch', label: '批量生成', tools: toolMetas(batchToolDefs(), 'batch'), blocks: metasFrom(batchSystemBlocks(), 'system') },
      { id: 'reply_batch', label: '回复现写批', tools: toolMetas(replyBatchToolDefs(), 'reply_batch'), blocks: metasFrom(replyBatchSystemBlocks(), 'system') },
      {
        id: 'story',
        label: '剧情推演',
        note: 'research.* 块是它派出的研究助理子循环的系统提示词（同一覆盖配置生效）。',
        tools: toolMetas(storyToolDefs(), 'story'),
        blocks: [...metasFrom(storySystemBlocks(), 'system'), ...metasFrom(storyResearchBlocks(), 'system')],
      },
    ],
  };
}
