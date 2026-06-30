import type { Entity } from '../../ecs/types.js';
import type { EngineCtx } from './engine-ctx.js';
import { commitPost } from './commit.js';
import type { StatusEvent } from '@socialsim/shared';

/**
 * 发顶层帖（standalone）的**调度**：状态机判定「该发了」后，把动作请求交给内容来源产文字、再落地发帖。
 * 「措辞」（选池/话题/体裁/组装，或大模型生成）已抽到内容来源接口背后（content-source/）。
 * 返回 true=发了、false=无内容（无可用池 / 大模型未接等）跳过。精力/无聊由调用方（Composing 态）结算。
 */
export async function composeTopPost(entity: Entity, ctx: EngineCtx, rng: () => number): Promise<boolean> {
  const rc = await ctx.contentSource.render({ entity, shape: 'standalone' }, ctx, rng);
  if (!rc) return false;

  const r = await commitPost(
    entity,
    {
      text: rc.text,
      shape: 'standalone',
      ...(rc.scene !== undefined ? { scene: rc.scene } : {}),
      ...(rc.mode !== undefined ? { mode: rc.mode } : {}),
      ...(rc.topic ? { topic: rc.topic } : {}),
      ...(rc.poolId !== undefined ? { poolId: rc.poolId } : {}),
      ...(rc.grammar !== undefined ? { grammar: rc.grammar } : {}),
      source: rc.source,
    },
    ctx,
  );
  if (!r) return false;
  entity.flags.lastPostAt = ctx.simNow;
  ctx.log(`📝 ${entity.profile.displayName} 发帖：「${rc.text}」`);

  // 闭环收尾：pure_llm 账号发帖后立即入队 Status 回写（CA→RP→Status 一条闭环的自然组成）。
  if (entity.profile.drivingMode === 'pure_llm' && ctx.statusQueue) {
    ctx.statusQueue.enqueue({
      entity,
      eventDesc: `你刚发了一条帖：「${rc.text}」`,
      simTime: ctx.simNow,
    });
  }

  return true;
}
