import type { PoolShape } from '@socialsim/shared';
import type { PostTopic, ReplyIntent, Sentiment } from '../../state/inner-state.js';
import type { AttentionTier } from './attention.js';
import type { EngineCtx } from './engine-ctx.js';
import { req } from './util.js';

/**
 * 发帖落地（取代 sim-lab `world.addPost`）：写真站 → 拿真 id → 落引擎注解 sim_post_meta →
 * 给场景加热度 → 吐轨迹。返回 { id, rootId }（rootId：顶层帖=自身、回复=父帖串根）；失败/无 token 返回 null。
 */
export interface CommitSpec {
  text: string;
  shape: PoolShape;
  replyToId?: string;
  /** 引用帖：被引用帖 id（引用是顶层帖形式，rootId=自身）。与 replyToId 互斥，调用方保证。 */
  quoteOfId?: string;
  /** 回复必填=父帖 rootId；顶层帖/引用帖忽略（用产出的新 id）。 */
  rootId?: string;
  scene?: string;
  mode?: string;
  sentiment?: Sentiment;
  topic?: PostTopic;
  intent?: ReplyIntent;
  poolId?: string;
  grammar?: string;
  source?: 'pool' | 'llm' | 'inventory';
  /** 注意力档位（顶层帖发帖路径算好后传入；回复不带，回复不判档）。落 sim_post_meta 供级联/注水读。 */
  attentionTier?: AttentionTier;
  /** 已入库的附件媒体 id。挂载失败降级纯文本照发（设计 §6.3，降级只在此处实现、各来源共用）。 */
  mediaIds?: string[];
}

/** commitPost 实际用到的上下文子集（打包发布器等无完整 EngineCtx 的调用方按此构造）。 */
export type CommitCtx = Pick<EngineCtx, 'api' | 'tuning' | 'store' | 'trace' | 'runtime' | 'simNow' | 'log'>;

/**
 * 发布者最小接口：commitPost 只用 token / handle / userId / 活动态。
 * 完整 Entity 天然满足；"只有皮"的纯氛围号（无情绪/关系/FSM）也可当发布者（activityState 是宽松 string）。
 */
export interface Poster {
  auth?: { token: string };
  profile: { userId: string; handle: string; displayName: string };
  activity: { state: string };
}

export async function commitPost(
  entity: Poster,
  spec: CommitSpec,
  ctx: CommitCtx,
): Promise<{ id: string; rootId: string; mediaAttached: boolean } | null> {
  const token = entity.auth?.token;
  if (!token) return null;
  // 内容节奏护栏（设计 m5-llm-usage-budget.md §5）：真实时间令牌桶，时钟加速不放大产量。
  // 引擎全部发布动作必经此处（七个生产者都走 commitPost）；LLM 实时内容（source='llm'）记账不拦
  // （已花的调用费绝不白写，桶透支由后续便宜内容偿还）；免费模板内容（source='pool'）低优先级，
  // 桶紧张时让位给已付费内容（清单 #14）；桶空返回 null，各调用方本有跳过语义。
  if (!ctx.runtime.paceAllow(spec.shape === 'standalone' ? 'post' : 'reply', ctx.tuning, spec.source === 'llm', spec.source === 'pool')) {
    return null;
  }
  // 出生即定该场景当前热度（加热前捕获 = 它入场时的环境热度），供注水话题倍率用。
  const birthSceneHeat = ctx.runtime.sceneHeatOf(spec.scene);
  let id: string;
  let mediaAttached = false;
  try {
    if (spec.mediaIds?.length) {
      try {
        const res = await ctx.api.createPost(token, spec.text, spec.replyToId, spec.quoteOfId, spec.mediaIds);
        id = res.id;
        mediaAttached = true;
      } catch (err) {
        // 媒体挂载失败降级纯文本照发，不阻塞发布（设计 §6.3）
        ctx.log(`带图发帖失败 @${entity.profile.handle}（降级纯文本重发）: ${String(err)}`);
        const res = await ctx.api.createPost(token, spec.text, spec.replyToId, spec.quoteOfId);
        id = res.id;
      }
    } else {
      const res = await ctx.api.createPost(token, spec.text, spec.replyToId, spec.quoteOfId);
      id = res.id;
    }
  } catch (err) {
    ctx.log(`发帖失败 @${entity.profile.handle}: ${String(err)}`);
    return null;
  }
  // 顶层帖与引用帖都是顶层形式，串根=自身；只有回复沿父帖的 rootId。
  const rootId = spec.shape === 'reply' ? (spec.rootId ?? id) : id;

  ctx.store.putPostMeta({
    postId: id,
    authorId: entity.profile.userId,
    createdAtSim: ctx.simNow,
    rootId,
    ...(spec.scene !== undefined ? { scene: spec.scene } : {}),
    ...(spec.mode !== undefined ? { mode: spec.mode } : {}),
    ...(spec.sentiment !== undefined ? { sentiment: spec.sentiment } : {}),
    ...(spec.topic !== undefined ? { topic: spec.topic } : {}),
    ...(spec.source !== undefined ? { source: spec.source } : {}),
    ...(spec.attentionTier !== undefined ? { attentionTier: spec.attentionTier } : {}),
    birthSceneHeat,
  });

  if (spec.scene) {
    const bump = req<{ postBump: number; replyBump: number }>(ctx.tuning, 'sceneHeat');
    // 回复走 replyBump；顶层与引用（顶层形式）走 postBump
    ctx.runtime.bumpSceneHeat(spec.scene, spec.shape === 'reply' ? bump.replyBump : bump.postBump);
  }

  ctx.trace.emit({
    at: Date.now(),
    simTime: ctx.simNow,
    entity: entity.profile.handle,
    action: spec.shape === 'standalone' ? 'post' : spec.shape,
    activityState: entity.activity.state,
    shape: spec.shape,
    postId: id,
    ...(spec.intent !== undefined ? { intent: spec.intent } : {}),
    ...(mediaAttached ? { mediaAttached: true } : {}),
    ...(spec.poolId !== undefined ? { poolId: spec.poolId } : {}),
    ...(spec.grammar !== undefined ? { entryId: `${spec.grammar}｜${spec.mode ?? ''}` } : {}),
    ...(spec.replyToId !== undefined ? { targetPostId: spec.replyToId } : {}),
    ...(spec.quoteOfId !== undefined ? { targetPostId: spec.quoteOfId } : {}),
  });

  return { id, rootId, mediaAttached };
}
