import type { ContentBlock, LLMProvider, ToolDefinition } from '../llm/types.js';
import type { LLMScheduler } from '../llm/scheduler.js';
import type { TuningService } from '../tuning/tuning-service.js';
import type { Entity } from '../ecs/types.js';
import { upBridgeOptions, type ParamOp, type UpBridgeOption } from '../prompt/up-bridge.js';

/**
 * Status 回写 agent（设计 m5-llm-statemachine-bridge §2.3 / §3.2）：看发生的事，判断它对角色内心意味着什么，
 * 经 tool 对参数发粗粒度操作（增量/状态档），不直接填数字。tool 的 schema 即上行桥的可调参数闭集。
 * 产出 ParamOp[]，交上行桥 applyParamOps 落数值。
 */

const STATUS_SYSTEM = `你负责回写一个社交平台角色的内心状态。看刚发生在 ta 身上的事，判断对 ta 的情绪/自信等意味着什么，
调用 emit_param_ops 调整相关参数。你不直接填数字，只用粗粒度档位：
- 增量(kind=delta)：direction=up/down + level=幅度档（尊重历史，日常默认）；
- 状态(kind=state)：anchor=极端档（覆盖历史，仅用于彻底打到底/捧上天）。
一次可同时调多个参数；没什么变化就别调。只动给出的可调参数。`;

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

/** 跑一次回写判断：给定「发生了什么」，让 agent 产出参数操作（上行桥再落数值）。 */
export async function runStatusManage(
  provider: LLMProvider,
  model: string,
  scheduler: LLMScheduler,
  tuning: TuningService,
  entity: Entity,
  eventDesc: string,
): Promise<ParamOp[]> {
  const options = upBridgeOptions(tuning);
  if (!options.length) return [];
  const tool = buildEmitTool(options);
  const optDesc = options.map((o) => `${o.param}（增量档 ${o.levels.join('/')}；状态档 ${o.anchors.join('/')}）`).join('\n');
  const res = await scheduler.enqueue('normal', `Status:${entity.profile.handle}`, () =>
    provider.chat({
      system: STATUS_SYSTEM,
      messages: [{ role: 'user', content: `角色 @${entity.profile.handle} 身上发生：${eventDesc}\n\n可调参数：\n${optDesc}\n\n用 emit_param_ops 给出调整（没变化就发空 ops）。` }],
      tools: [tool],
      model,
    }),
  );
  return parseParamOps(res.content);
}
