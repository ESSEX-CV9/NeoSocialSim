import type { AgentPromptOverride } from '@socialsim/shared';
import type { ContentBlock, LLMProvider, ToolDefinition } from '../llm/types.js';
import type { LLMScheduler } from '../llm/scheduler.js';
import type { TuningService } from '../tuning/tuning-service.js';
import type { Entity } from '../ecs/types.js';
import { blk, renderStream, applyPromptOverrides, applyToolOverrides, type PromptBlock } from '../prompt/blocks.js';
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

/** Status 系统提示词块（设计 §2）。 */
function statusSystemBlocks(): PromptBlock[] {
  return [
    blk('sys.role', '角色', 'static', `你负责回写一个社交平台角色的内心状态。看刚发生在 ta 身上的事，结合 ta 的人设与各参数当前值，
判断对 ta 的情绪/自信等意味着什么，调用 emit_param_ops 调整相关参数。你不直接填数字，只用粗粒度档位：`),
    blk('sys.levels', '档位说明', 'static', `- 增量(kind=delta)：direction=up/down + level=幅度档（尊重历史，日常默认）；
- 状态(kind=state)：anchor=极端档（覆盖历史，仅用于彻底打到底/捧上天）。`),
    blk('sys.discipline', '纪律', 'static', `一次可同时调多个参数；没什么变化就别调。只动给出的可调参数。`),
  ];
}

/** 拼 Status 系统提示词（静态块按行连接，与旧单串逐字节一致）。 */
export function buildStatusSystem(ov?: AgentPromptOverride): string {
  return renderStream(applyPromptOverrides('system', statusSystemBlocks(), ov), { sep: '\n' });
}

function buildEmitTool(options: UpBridgeOption[]): ToolDefinition {
  const levels = [...new Set(options.flatMap((o) => o.levels))];
  const anchors = [...new Set(options.flatMap((o) => o.anchors))];
  return {
    name: 'emit_param_ops',
    description: '对角色参数发出粗粒度调整（增量或状态档）。一次可含多条。',
    input_schema: {
      type: 'object',
      properties: {
        ops: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              param: { type: 'string', enum: options.map((o) => o.param) },
              kind: { type: 'string', enum: ['delta', 'state'] },
              level: { type: 'string', enum: levels, description: '增量幅度档（kind=delta 时）' },
              direction: { type: 'string', enum: ['up', 'down'], description: '增量方向（kind=delta 时）' },
              anchor: { type: 'string', enum: anchors, description: '极端状态档（kind=state 时）' },
            },
            required: ['param', 'kind'],
          },
        },
      },
      required: ['ops'],
    },
  };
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
  const params = tuning.params();
  const paramLines = options.map((o) => {
    const def = params.get(o.param);
    const zh = def?.displayName ?? o.param;
    const cur = entity.mood[o.param];
    const range = def?.range ? `，范围 ${def.range[0]}..${def.range[1]}` : '';
    const curDesc = typeof cur === 'number' ? `当前 ${cur.toFixed(1)}${range}` : '当前值未知';
    return `- ${zh}（${o.param}）：${curDesc}；增量档 ${o.levels.join('/')}；状态档 ${o.anchors.join('/')}`;
  });
  const blocks: PromptBlock[] = [];
  if (input.personaText) blocks.push(blk('data.persona', '这个角色是谁', 'dynamic', `【这个角色是谁】\n${input.personaText}`));
  if (input.lifeLinesDesc) blocks.push(blk('data.lifelines', 'ta 最近的日子', 'dynamic', `【ta 最近的日子】\n${input.lifeLinesDesc}`));
  blocks.push(blk('data.event', '发生的事', 'dynamic', `【发生在 @${entity.profile.handle} 身上的事】\n${input.eventDesc}`));
  if (input.relationsDesc) blocks.push(blk('data.relations', '关系现状', 'dynamic', `【ta 与事件相关人的关系现状】\n${input.relationsDesc}`));
  blocks.push(blk('data.params', '可调参数', 'dynamic', `【可调参数（含当前值）】\n${paramLines.join('\n')}`));
  blocks.push(blk('sys.tools', '工具引导', 'static', '')); // 默认空，作者可填 emit_param_ops 用法
  blocks.push(blk('instr.emit', '收尾指令', 'static', '用 emit_param_ops 给出调整（没变化就发空 ops）。'));
  let msg = renderStream(applyPromptOverrides('user', blocks, ov));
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
  const options = upBridgeOptions(tuning);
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
