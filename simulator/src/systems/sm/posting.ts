import type { Entity } from '../../ecs/types.js';
import type { EngineCtx } from './engine-ctx.js';
import { commitPost } from './commit.js';
import { recordNpcEvent } from '../status-writeback-queue.js';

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
      ...(rc.mediaIds?.length ? { mediaIds: rc.mediaIds } : {}),
    },
    ctx,
  );
  if (!r) return false;
  const mediaNote = r.mediaAttached ? `（配图 ${rc.mediaIds!.length} 张）` : '';
  entity.flags.lastPostAt = ctx.simNow;
  ctx.log(`📝 ${entity.profile.displayName} 发帖：「${rc.text}」${mediaNote}`);

  // 闭环收尾：自己发的帖也是「发生在自己身上的事」，进流水 + 待回写列表、由统一打包触发（CA→RP→Status）。
  recordNpcEvent(entity, {
    kind: 'own_post_published',
    simTime: ctx.simNow,
    description: `你发了一条帖：「${rc.text}」${mediaNote}`,
    postId: r.id,
  }, ctx.statusQueue, ctx.tuning);

  return true;
}
