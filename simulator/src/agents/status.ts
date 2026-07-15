import type { AgentPromptOverride } from '@socialsim/shared';
import type { ContentBlock, LLMProvider, ToolDefinition } from '../llm/types.js';
import type { LLMScheduler } from '../llm/scheduler.js';
import type { TuningService } from '../tuning/tuning-service.js';
import type { Entity } from '../ecs/types.js';
import { blk, renderXml, applyPromptOverrides, applyToolOverrides, type PromptBlock } from '../prompt/blocks.js';
import { resolveAgentOverride } from '../prompt/agent-prompt-config.js';
import { upBridgeOptions, type ParamOp, type UpBridgeOption } from '../prompt/up-bridge.js';
import { req } from '../systems/sm/util.js';
import { logger } from '../logger.js';

/**
 * Status 回写 agent（设计 m5-llm-statemachine-bridge §2.3 / §3.2）：看发生的事，判断它对角色内心意味着什么，
 * 经 tool 对参数发粗粒度操作（增量/状态档），不直接填数字。tool 的 schema 即上行桥的可调参数闭集。
 *
 * 输入按 docs/llm-layer/m5-context-assembly.md §3.3 组装：判断需要知道她是什么人、现在什么状态——
 * 人设全文（玻璃心和钝感的人同一句嘲讽伤害不同）+ 可调参数**当前值**（不知道自信是 80 还是 20，
 * "小幅还是大幅"没有基准）+ 事件相关人的好感现值 + 事件批原文。
 * 参数当前值直接给数字——"裸数值不进提示词"只约束喂 RP 的表演材料；Status 是操作数值的技师，必须见表读数。
 *
 * 产出 ParamOp[]，交上行桥 applyParamOps 落数值。
 */

/** Status 系统提示词块（设计 m5-agent-prompt-defaults §6：英文脚手架；导出供覆盖面板）。 */
export function statusSystemBlocks(): PromptBlock[] {
  return [
    blk('role', '角色', 'static',
      `You are the state-writeback agent of a character simulation. Something
just happened to a character. Your goal: judge what it means for their
inner state — given who they are and where each parameter stands now —
and apply the adjustments with emit_param_ops.`, 'role'),
    blk('how_to_adjust', '调整方式', 'static',
      `You never set raw numbers; you nudge:
- delta: move a parameter up or down by a coarse step (level) from its
  current value — the default for everyday events.
- state: anchor a parameter to a named extreme, overwriting history —
  reserve this for events that truly crush or elate.
- set: for text-state parameters (e.g. what she is currently wearing),
  set the value directly. Each such parameter lists its allowed values
  and an author-written rule for when to update; follow that rule, and
  when unsure, leave it unchanged.`, 'how_to_adjust'),
    blk('rules', '规则', 'static',
      `- One call may adjust several parameters when the event touches several.
- Small events leave small traces, and most ordinary interactions change
  nothing — when in doubt, do not adjust.
- Only touch the parameters listed in the request.`, 'rules'),
    blk('examples', '好坏例', 'static',
      `<example>
Event: a stranger's mildly mocking reply. The persona is thick-skinned;
confidence currently reads 72.
Good: one small delta down on mood — or an empty ops list.
Bad: state-anchoring confidence to rock-bottom over one snide comment.
</example>`, 'examples'),
  ];
}

/** 拼 Status 系统提示词（XML 分区）。 */
export function buildStatusSystem(ov?: AgentPromptOverride): string {
  return renderXml(applyPromptOverrides('system', statusSystemBlocks(), ov));
}

function buildEmitTool(options: UpBridgeOption[]): ToolDefinition {
  const levels = [...new Set(options.flatMap((o) => o.levels))];
  const anchors = [...new Set(options.flatMap((o) => o.anchors))];
  const hasEnum = options.some((o) => o.setValues);
  // 空枚举数组不进 schema（只有文本参数的世界没有档位；只有数值参数的世界没有 set）。
  const props: Record<string, unknown> = {
    param: { type: 'string', enum: options.map((o) => o.param) },
    kind: { type: 'string', enum: ['delta', 'state', ...(hasEnum ? ['set'] : [])] },
  };
  if (levels.length) {
    props.level = { type: 'string', enum: levels, description: 'step size (when kind=delta)' };
    props.direction = { type: 'string', enum: ['up', 'down'], description: 'which way to move (when kind=delta)' };
  }
  if (anchors.length) props.anchor = { type: 'string', enum: anchors, description: 'named extreme (when kind=state)' };
  if (hasEnum) {
    props.value = {
      type: 'string',
      description: 'target value (when kind=set); must be one of the values listed for that text-state parameter',
    };
  }
  return {
    name: 'emit_param_ops',
    description:
      'Apply coarse adjustments to the character\'s parameters; one call may carry several ops. delta: direction + level, steps from the current value. state: anchor, overwrites to a named extreme. set: assign a text-state parameter to one of its listed values.',
    input_schema: {
      type: 'object',
      properties: {
        ops: {
          type: 'array',
          items: {
            type: 'object',
            properties: props,
            required: ['param', 'kind'],
          },
        },
      },
      required: ['ops'],
    },
  };
}

/** Status 工具集（emit_param_ops；导出供覆盖面板列默认说明，档位枚举与具体可调参数无关，空 options 即可）。 */
export function statusToolDefs(): ToolDefinition[] {
  return [buildEmitTool([])];
}

/** 从一次 chat 响应里抽出 emit_param_ops 的操作（容错：丢弃形态不合法的条目）。 */
export function parseParamOps(content: ContentBlock[]): ParamOp[] {
  const ops: ParamOp[] = [];
  for (const b of content) {
    if (b.type !== 'tool_use' || b.name !== 'emit_param_ops') continue;
    const raw = (b.input as { ops?: unknown }).ops;
    if (!Array.isArray(raw)) continue;
    for (const o of raw as Array<Record<string, unknown>>) {
      if (!o || typeof o.param !== 'string') continue;
      if (o.kind === 'delta' && typeof o.level === 'string') {
        ops.push({ param: o.param, kind: 'delta', level: o.level, direction: o.direction === 'down' ? 'down' : 'up' });
      } else if (o.kind === 'state' && typeof o.anchor === 'string') {
        ops.push({ param: o.param, kind: 'state', anchor: o.anchor });
      } else if (o.kind === 'set' && typeof o.value === 'string') {
        ops.push({ param: o.param, kind: 'set', value: o.value });
      }
    }
  }
  return ops;
}

/** Status agent 的完整输入材料。eventDesc 必有；其余按可得性给（预览路径可能只有事件文本）。 */
export interface StatusInput {
  /** 发生的事（批量时含编号列表）。 */
  eventDesc: string;
  /** 角色人设全文（character.yaml，宏展开）。 */
  personaText?: string;
  /** 事件相关人的好感现值描述（逐人一行）。 */
  relationsDesc?: string;
  /** 进行中生活线摘要（赶工期被催稿和闲期被催稿，心理冲击不同）。 */
  lifeLinesDesc?: string;
}

/**
 * 组装 Status agent 的用户消息（导出供冒烟断言）。
 * 可调参数逐个带**当前值**与范围、增量档、状态档；超出 context.status.contextCharCap 截尾并告警（总闸只防失控）。
 */
export function buildStatusUserMessage(
  entity: Entity,
  tuning: TuningService,
  options: UpBridgeOption[],
  input: StatusInput,
  ov?: AgentPromptOverride,
): string {
  const view = tuning.viewFor(entity.profile.handle);
  const paramLines = options.map((o) => {
    const def = view.get(o.param);
    const zh = def?.displayName ?? o.param;
    const hint = def?.updateHint ? `; when to update: ${def.updateHint}` : '';
    // 文本卡行：现值 + set 候选值 + 作者更新规则（docs/m5-enum-params.md §5）。无候选值 = 开放文本。
    if (o.setValues) {
      const curV = entity.vars[o.param] ?? def?.enumDefault ?? '';
      const pool = o.setValues.length
        ? (o.freeText ? `${o.setValues.join('/')} (free text also allowed)` : o.setValues.join('/'))
        : 'free text';
      return `- ${zh} (${o.param}): current "${curV}"; set ${o.setValues.length ? 'one of' : 'to'}: ${pool}${hint}`;
    }
    // 数值卡行：现值 + 档位闭集 + 作者更新规则（docs/m5-variable-cards.md §三：更新规则对所有可调卡开放）。
    const cur = entity.mood[o.param];
    const range = def?.range ? ` (range ${def.range[0]}..${def.range[1]})` : '';
    const curDesc = typeof cur === 'number' ? `current ${cur.toFixed(1)}${range}` : 'current value unknown';
    return `- ${zh} (${o.param}): ${curDesc}; delta levels: ${o.levels.join('/')}; state anchors: ${o.anchors.join('/')}${hint}`;
  });
  const blocks: PromptBlock[] = [];
  if (input.personaText) blocks.push(blk('subject', '这个角色是谁', 'dynamic', input.personaText, 'subject'));
  if (input.lifeLinesDesc) blocks.push(blk('recent_life', 'ta 最近的日子', 'dynamic', input.lifeLinesDesc, 'recent_life'));
  blocks.push(blk('what_happened', '发生的事', 'dynamic', input.eventDesc, 'what_happened'));
  if (input.relationsDesc) blocks.push(blk('relationships', '关系现状', 'dynamic', input.relationsDesc, 'relationships'));
  blocks.push(blk('adjustable_params', '可调参数', 'dynamic', paramLines.join('\n'), 'adjustable_params'));
  blocks.push(blk('tools_hint', '工具引导', 'static', '', 'tools_hint')); // 默认空，作者可填 emit_param_ops 用法
  blocks.push(blk('instructions', '收尾指令', 'static',
    'Report your judgement through emit_param_ops. If nothing meaningfully changed, submit an empty ops list.'));
  let msg = renderXml(applyPromptOverrides('user', blocks, ov));
  const cap = req<number>(tuning, 'context.status.contextCharCap');
  if (msg.length > cap) {
    logger.warn(`Status 输入超上下文总闸（${msg.length} > ${cap} 字符），已截尾 @${entity.profile.handle}`);
    msg = msg.slice(0, cap);
  }
  return msg;
}

/** 跑一次回写判断：给定输入材料，让 agent 产出参数操作（上行桥再落数值）。 */
export async function runStatusManage(
  provider: LLMProvider,
  model: string,
  scheduler: LLMScheduler,
  tuning: TuningService,
  entity: Entity,
  input: StatusInput,
  ov?: AgentPromptOverride,
): Promise<ParamOp[]> {
  const options = upBridgeOptions(tuning.viewFor(entity.profile.handle));
  if (!options.length) return [];
  const eff = ov ?? (tuning.worldId ? resolveAgentOverride(tuning.root, tuning.worldId, 'status') : undefined);
  const tool = buildEmitTool(options);
  const userMessage = buildStatusUserMessage(entity, tuning, options, input, eff);
  const maxTokens = req<number>(tuning, 'context.status.maxOutputTokens');
  const res = await scheduler.enqueue('normal', `Status:${entity.profile.handle}`, () =>
    provider.chat({
      system: buildStatusSystem(eff),
      messages: [{ role: 'user', content: userMessage }],
      tools: applyToolOverrides([tool], eff),
      model,
      maxTokens,
    }),
  );
  return parseParamOps(res.content);
}
