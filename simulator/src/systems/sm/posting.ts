import type { Entity } from '../../ecs/types.js';
import type { ContentRequest } from '../../content-source/types.js';
import type { EngineCtx } from './engine-ctx.js';
import { commitPost } from './commit.js';
import { usesLlmContent } from './activity.js';
import { recordFormUse, samplePostForm } from './forms.js';
import { recordNpcEvent } from '../status-writeback-queue.js';
import { resolveTopPostTier, scheduleCascadeForPost } from './cascade.js';

/**
 * 发顶层帖（standalone）的**调度**：状态机判定「该发了」后，把动作请求交给内容来源产文字、再落地发帖。
 * 「措辞」（选池/话题/体裁/组装，或大模型生成）已抽到内容来源接口背后（content-source/）。
 * 半 LLM 的动作请求带引擎抽样的形态指令（类别/篇幅进任务块、配图张数开媒体工具注入闸，见 sm/forms.ts）。
 * 返回 true=发了、false=无内容（无可用池 / 大模型未接等）跳过。精力/无聊由调用方（Composing 态）结算。
 */
export async function composeTopPost(entity: Entity, ctx: EngineCtx, rng: () => number): Promise<boolean> {
  let request: ContentRequest = { entity, shape: 'standalone' };
  let sampledCategory: string | null = null;
  if (usesLlmContent(entity)) {
    const form = samplePostForm(entity, rng, ctx.tuning, ctx.dataDir);
    if (form) {
      sampledCategory = form.category;
      request = {
        ...request,
        form: { category: form.category, desc: form.desc, lengthTier: form.lengthTier },
        ...(form.mediaCount > 0 ? { media: { count: form.mediaCount, ...(form.mediaKind === 'video' ? { kind: 'video' as const } : {}) } } : {}),
      };
    }
  }
  const rc = await ctx.contentSource.render(request, ctx, rng);
  if (!rc) return false;

  // 注意力判档（发帖前算，此刻 sceneHeatOf = 加热前的环境热度）：档位决定级联给它配几条回复。
  const topicName = rc.topic?.scene;
  const tier = resolveTopPostTier({
    drivingMode: entity.profile.drivingMode,
    ...(topicName !== undefined ? { topicName } : {}),
    ...(rc.scene !== undefined ? { scene: rc.scene } : {}),
    ...(ctx.topics ? { topics: ctx.topics } : {}),
    runtime: ctx.runtime,
    tuning: ctx.tuning,
  });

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
      attentionTier: tier,
      ...(rc.mediaIds?.length ? { mediaIds: rc.mediaIds } : {}),
    },
    ctx,
  );
  if (!r) return false;

  // 按档位给这条帖排级联回复（延迟反应陆续到达；低档 0~1、中档 1~2、高档 3~6，见 tuning.cascade）。
  scheduleCascadeForPost({
    store: ctx.store,
    tuning: ctx.tuning,
    rng,
    simNow: ctx.simNow,
    tier,
    rootPostId: r.id,
    ...(topicName !== undefined ? { topic: topicName } : {}),
    ...(entity.profile.language ? { language: entity.profile.language } : ctx.worldLanguage ? { language: ctx.worldLanguage } : {}),
  });
  const mediaNote = r.mediaAttached ? `（配图 ${rc.mediaIds!.length} 张）` : '';
  entity.flags.lastPostAt = ctx.simNow;
  // 只有 LLM 真按形态指令产出时才记近期形态（降级落模板的不算——模板有自己的体裁挑选）。
  if (sampledCategory && rc.source === 'llm') recordFormUse(entity, sampledCategory, ctx.tuning);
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
