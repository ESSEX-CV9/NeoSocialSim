import type { Entity } from '../../ecs/types.js';
import type { ReplyIntent } from '../../state/inner-state.js';
import type { EngineCtx } from './engine-ctx.js';
import type { WorldPost } from './world-view.js';
import { clamp, req } from './util.js';
import { rivalTopicFor } from './content.js';
import { decideReplyIntent, relevance, sentimentOfIntent } from './intent.js';
import { addMemory, repliedToRecently } from './memory.js';
import { affinityTo, applyInteraction, relationshipPull } from './relationship.js';
import { applyMoodEvent, energyCosts, spendEnergy } from './mood.js';
import { isOnline, setState, usesLlmContent } from './activity.js';
import { noteSceneSeen, topicSaturationMult } from './topic.js';
import { isRivalScene } from './faction-rivals.js';
import { commitPost } from './commit.js';
import { recordNpcEvent } from '../status-writeback-queue.js';
import { gainFollowers } from '../followers.js';
import { maybeFollowAfterInteraction } from './follow.js';

/**
 * ReplySystem：浏览真站时间线 → 按相关性/情绪/关系判定点赞与回复 → 回复语气由 intent 决策决定。
 * 回复落地后把效果作用到被回复的**驱动 NPC**（mood 事件/关系/记忆），并可能把对方拉进 InThread——
 * 这是「一来一回」的机制起点（撕逼升级 Beefing 属 Phase 3）。忠实移植自 sim-lab `systems/reply-system.ts`。
 */

function replyProb(entity: Entity, rel: number, tuning: TuningGet): number {
  const base = tuning.n('reaction.replyBaseProb');
  const ef = tuning.n('reaction.replyEnergyFactor');
  return base * (entity.mood.energy * ef) * Math.min(1, rel);
}

// 小包装：少写 req<number>(ctx.tuning, ...)。
interface TuningGet {
  n(path: string): number;
}
function tg(ctx: EngineCtx): TuningGet {
  return { n: (p: string) => req<number>(ctx.tuning, p) };
}

/**
 * 可见度倍率：帖越火越容易被更多人更快地回/赞（马太效应）。Phase 2 直接用真站**真实**曝光（viewCount）；
 * Phase 3 计数注水叠加于其上、自然反馈进可见度。对家帖封顶（敌意首接触，不放大）。
 */
function visibilityMult(entity: Entity, post: WorldPost, ctx: EngineCtx): number {
  const v = req<{ base: number; logSlope: number; clampLo: number; clampHi: number; hostileCap: number }>(
    ctx.tuning,
    'reaction.visibility',
  );
  let m = clamp(v.base + v.logSlope * Math.log10(1 + post.viewCount), v.clampLo, v.clampHi);
  if (isRivalScene(post.scene, entity.profile.factions, ctx.rivals)) m = Math.min(m, v.hostileCap);
  return m;
}

/** 点赞：写真站 → 被赞作者（若被驱动）mood +、关系刷新。（导出供 RP 回合的顺手赞复用。） */
export async function doLike(entity: Entity, post: WorldPost, ctx: EngineCtx): Promise<void> {
  if (entity.flags.liked.has(post.id)) return;
  const token = entity.auth?.token;
  if (!token) return;
  try {
    await ctx.api.likePost(token, post.id);
  } catch (err) {
    ctx.log(`点赞失败 @${entity.profile.handle}: ${String(err)}`);
    return;
  }
  entity.flags.liked.add(post.id);
  applyInteraction(entity, post.authorId, 'liked', ctx.simNow, ctx.tuning, 'friendly');
  await maybeFollowAfterInteraction(entity, post, ctx); // 处出感情即关注（阈值制，见 sm/follow.ts）
  const author = ctx.entityMap.get(post.authorId);
  if (author) {
    applyMoodEvent(author, 'ownPostLiked', ctx.tuning, ctx.simNow);
    gainFollowers(author, 'like', ctx.tuning); // 被赞小幅涨粉（合成盘子随互动变活）
    // 只进近身事件流水（forStatus=false）：赞量大，不值得逐条让 Status agent 判断。
    recordNpcEvent(author, {
      kind: 'like_received',
      simTime: ctx.simNow,
      description: `@${entity.profile.handle} 赞了你那条「${post.text}」`,
      fromUserId: entity.profile.userId,
      fromHandle: entity.profile.handle,
      postId: post.id,
    }, ctx.statusQueue, ctx.tuning, false);
  }
  ctx.trace.emit({
    at: Date.now(),
    simTime: ctx.simNow,
    entity: entity.profile.handle,
    action: 'like',
    activityState: entity.activity.state,
    targetPostId: post.id,
  });
  ctx.log(`👍 ${entity.profile.displayName} 赞了 ${author?.profile.displayName ?? post.authorId} 的帖`);
}

/**
 * 转发：写真站（幂等开关）→ 被转作者（若被驱动）心情 +、涨粉、关系刷新、进近身事件流水。
 * 转发在真实平台是高频行为（m5-behavior-parity §2）——量感由调用方的概率/占比管，这里只管执行与后果。
 */
export async function doRepost(entity: Entity, post: WorldPost, ctx: EngineCtx): Promise<boolean> {
  if (entity.flags.reposted.has(post.id) || post.authorId === entity.profile.userId) return false;
  const token = entity.auth?.token;
  if (!token) return false;
  try {
    await ctx.api.repost(token, post.id);
  } catch (err) {
    ctx.log(`转发失败 @${entity.profile.handle}: ${String(err)}`);
    return false;
  }
  entity.flags.reposted.add(post.id);
  applyInteraction(entity, post.authorId, 'reposted', ctx.simNow, ctx.tuning);
  await maybeFollowAfterInteraction(entity, post, ctx);
  const author = ctx.entityMap.get(post.authorId);
  if (author) {
    applyMoodEvent(author, 'ownPostReposted', ctx.tuning, ctx.simNow);
    gainFollowers(author, 'repost', ctx.tuning); // 被转发是最强的传播信号，涨粉比被赞多
    recordNpcEvent(author, {
      kind: 'repost_received',
      simTime: ctx.simNow,
      description: `${entity.profile.displayName} (@${entity.profile.handle}) 转发了你那条「${post.text}」`,
      fromUserId: entity.profile.userId,
      fromHandle: entity.profile.handle,
      postId: post.id,
    }, ctx.statusQueue, ctx.tuning, false);
  }
  ctx.trace.emit({
    at: Date.now(),
    simTime: ctx.simNow,
    entity: entity.profile.handle,
    action: 'repost',
    activityState: entity.activity.state,
    targetPostId: post.id,
  });
  ctx.log(`🔁 ${entity.profile.displayName} 转发了 ${author?.profile.displayName ?? post.authorId} 的帖`);
  return true;
}

/**
 * 级联位的转发尝试（cascade-scheduler 按 cascade.repostShare 混入）：转发≈背书，
 * 对家场景的帖或对作者好感为负不转（把反应位还给回复路径），其余直接转。
 */
export async function tryCascadeRepost(entity: Entity, post: WorldPost, ctx: EngineCtx): Promise<boolean> {
  if (isRivalScene(post.scene, entity.profile.factions, ctx.rivals)) return false;
  if (affinityTo(entity, post.authorId) < 0) return false;
  return doRepost(entity, post, ctx);
}

/**
 * 回复一条帖并落地，返回新回复的 { id, rootId, 实际 intent }（失败/无内容返回 null）。
 * 立场层（决意图/话题）→ 措辞层（内容来源产文字，按 drivingMode 路由）→ commit → 后果（精力/记忆/关系/
 * 被回复者 receiveReply）。级联调度器要拿到新回复 id 才能往下接楼中楼，故与"只判回没回"的 doReply 分开。
 * opts.forcedIntent：撕逼等指定立场；opts.poolOnly：级联的低档/深层填充位，强制只用模板（跳过 LLM/库存）。
 */
export async function renderAndCommitReply(
  entity: Entity,
  post: WorldPost,
  ctx: EngineCtx,
  rng: () => number,
  opts?: { forcedIntent?: ReplyIntent; poolOnly?: boolean },
): Promise<{ id: string; rootId: string; intent: ReplyIntent } | null> {
  const pools = ctx.pools();
  const tuning = ctx.tuning;
  // —— 立场层（确定性）：决定回复意图与话题，产出结构化动作请求 ——
  let intent = opts?.forcedIntent ?? decideReplyIntent(entity, post, rng, tuning, ctx.rivals);
  // 敌意回复骂"对手阵营的产品"（不继承本帖话题）；非敌意继承父帖话题接话。
  let topic = post.topic;
  if (sentimentOfIntent(intent) === 'hostile') {
    const opp = ctx.entityMap.get(post.authorId);
    const rt = opp ? rivalTopicFor(entity, opp, rng, pools, ctx.rivals) : null;
    if (rt) topic = rt;
    else intent = 'earnest'; // 找不到对家角度（队友/无对立）→ 不强行骂队友
  }
  const sentiment = sentimentOfIntent(intent);

  // —— 措辞层：交内容来源产文字（模板/库存/大模型，按 drivingMode 路由；poolOnly 强制模板）——
  const rc = await ctx.contentSource.render(
    { entity, shape: 'reply', intent, topic: topic ?? null, parentPost: post, ...(opts?.poolOnly ? { poolOnly: true } : {}) },
    ctx,
    rng,
  );
  if (!rc) return null;
  return commitReplyAndSettle(entity, post, intent, rc, ctx, rng);
}

/**
 * 提交一条已有措辞的回复并结算后果（精力/记忆/关系/被回复者 receiveReply）。
 * renderAndCommitReply（措辞来自内容来源）与现写批（措辞来自批量调用）共用——后果单点。
 */
export async function commitReplyAndSettle(
  entity: Entity,
  post: WorldPost,
  intent: ReplyIntent,
  rc: { text: string; source?: 'pool' | 'llm' | 'inventory'; scene?: string; mode?: string; topic?: { scene: string; bindings: Record<string, string> } | null; poolId?: string; grammar?: string; mediaIds?: string[] },
  ctx: EngineCtx,
  rng: () => number,
): Promise<{ id: string; rootId: string; intent: ReplyIntent } | null> {
  const tuning = ctx.tuning;
  const sentiment = sentimentOfIntent(intent);
  const r = await commitPost(
    entity,
    {
      text: rc.text,
      shape: 'reply',
      replyToId: post.id,
      rootId: post.rootId,
      sentiment,
      ...(rc.scene !== undefined ? { scene: rc.scene } : {}),
      ...(rc.mode !== undefined ? { mode: rc.mode } : {}),
      ...(rc.topic ? { topic: rc.topic } : {}),
      intent,
      ...(rc.poolId !== undefined ? { poolId: rc.poolId } : {}),
      ...(rc.grammar !== undefined ? { grammar: rc.grammar } : {}),
      ...(rc.source !== undefined ? { source: rc.source } : {}),
      ...(rc.mediaIds?.length ? { mediaIds: rc.mediaIds } : {}),
    },
    ctx,
  );
  if (!r) return null;

  spendEnergy(entity, energyCosts(tuning).reply);
  addMemory(entity, { type: 'replied_to', to: post.authorId, postId: r.id, at: ctx.simNow }, tuning);
  applyInteraction(entity, post.authorId, 'replied', ctx.simNow, tuning, sentiment);
  await maybeFollowAfterInteraction(entity, post, ctx); // 处出感情即关注（阈值制，见 sm/follow.ts）
  const author = ctx.entityMap.get(post.authorId);
  ctx.log(`💬 ${entity.profile.displayName} 回复 ${author?.profile.displayName ?? post.authorId}（${intent}）：「${rc.text}」`);
  // 自己发出的回复也是「发生在自己身上的事」（吵完架自己火气也变了），进流水 + 待回写列表。
  recordNpcEvent(entity, {
    kind: 'own_reply_sent',
    simTime: ctx.simNow,
    description: `你回复了 @${author?.profile.handle ?? post.authorId} 的帖「${post.text}」：「${rc.text}」`,
    postId: r.id,
  }, ctx.statusQueue, tuning);
  if (author) receiveReply(author, { id: r.id, rootId: r.rootId, replyToId: post.id, sentiment, text: rc.text, ...(rc.source !== undefined ? { source: rc.source } : {}) }, entity, ctx, rng);
  return { id: r.id, rootId: r.rootId, intent };
}

/**
 * 回复一条帖。forcedIntent 指定立场（撕逼）；否则走 intent 决策。返回 true=回了。
 * 定向接话（watchThread）用；顶层帖下的常规回复量已改由推送级联配给（见 cascade-scheduler）。
 */
export async function doReply(
  entity: Entity,
  post: WorldPost,
  ctx: EngineCtx,
  rng: () => number,
  forcedIntent?: ReplyIntent,
): Promise<boolean> {
  const r = await renderAndCommitReply(entity, post, ctx, rng, forcedIntent !== undefined ? { forcedIntent } : undefined);
  return r !== null;
}

/** 被回复者收到回复的后果：mood/关系/记忆 + 非戏剧态下进 InThread（敌意升级 Beefing 属 Phase 3）。 */
function receiveReply(
  target: Entity,
  reply: { id: string; rootId: string; replyToId?: string; sentiment: 'friendly' | 'hostile' | 'neutral'; text: string; source?: 'pool' | 'llm' | 'inventory' },
  from: Entity,
  ctx: EngineCtx,
  rng: () => number,
): void {
  const sentiment = reply.sentiment;
  applyMoodEvent(target, `ownPostReplied_${sentiment}`, ctx.tuning, ctx.simNow);
  applyInteraction(target, from.profile.userId, 'replied', ctx.simNow, ctx.tuning, sentiment);
  addMemory(target, { type: 'reply_received', from: from.profile.userId, postId: reply.id, sentiment, at: ctx.simNow }, ctx.tuning);
  if (sentiment === 'friendly') gainFollowers(target, 'friendlyReply', ctx.tuning); // 被友好回复小幅涨粉

  // 收到的回复进流水 + 待回写（过滤模板来源的氛围回复，不值得 LLM 判断也不值得进近身事件）。
  if (reply.source !== 'pool') {
    const sentimentLabel = sentiment === 'hostile' ? '语气：敌意' : sentiment === 'friendly' ? '语气：友善' : '语气：中性';
    const ev = {
      kind: 'reply_received' as const,
      simTime: ctx.simNow,
      description: `@${from.profile.handle} 回复了你：「${reply.text}」（${sentimentLabel}）`,
      fromUserId: from.profile.userId,
      fromHandle: from.profile.handle,
      postId: reply.id,
    };
    recordNpcEvent(target, ev, ctx.statusQueue, ctx.tuning);
    // 纯 LLM：事件送达可即时唤起她的 RP 回合（理不理她自决）；她不走下面的确定性追串。
    if (target.profile.drivingMode === 'pure_llm') {
      const parent: WorldPost = {
        id: reply.id,
        authorId: from.profile.userId,
        authorHandle: from.profile.handle,
        authorName: from.profile.displayName,
        text: reply.text,
        shape: 'reply',
        createdAt: ctx.simNow,
        rootId: reply.rootId,
        ...(reply.replyToId !== undefined ? { replyToId: reply.replyToId } : {}),
        likeCount: 0, replyCount: 0, viewCount: 0,
      };
      ctx.rpRounds?.maybeRunReact(target, ev, parent, ctx);
      return;
    }
  } else if (target.profile.drivingMode === 'pure_llm') {
    return; // 模板氛围回复对纯 LLM 只是噪声：不唤起、不进确定性追串。
  }

  // 名人效应 / 撕逼升级属 Phase 3。
  if (!isOnline(target, ctx.simNow, ctx.tuning)) return;
  if (target.activity.state === 'Beefing' || target.activity.state === 'Tilted') return;

  if (sentiment === 'hostile') {
    // Phase 2：敌意只盯串（Beefing 升级 Phase 3）。
    setState(target, 'InThread', ctx.simNow, { targetPostId: reply.rootId });
    return;
  }
  // 非敌意：有概率进入该串接着聊；已在盯这条串就不重复切换。
  const alreadyHere = target.activity.state === 'InThread' && target.activity.targetPostId === reply.rootId;
  if (!alreadyHere && rng() < req<number>(ctx.tuning, 'reaction.followUpOnReplyProb')) {
    setState(target, 'InThread', ctx.simNow, { targetPostId: reply.rootId });
  }
}

/**
 * Browsing 一拍：只瞥一小批新帖、顺手点一个赞。
 * **顶层帖下的回复量已改由推送级联按注意力档位配给**（见 cascade-scheduler）——浏览不再自发回帖，
 * 免得回复平摊到所有帖上、把 LLM/库存成本花在没人看的位置。赞仍走浏览（高频、跨 tick 细水长流）。
 * 被回复而进串接话（定向环）由 receiveReply→InThread→watchThread 保留，不经此。
 */
export async function browseAndReact(entity: Entity, ctx: EngineCtx, rng: () => number): Promise<void> {
  const limit = req<number>(ctx.tuning, 'reaction.browseScanLimit');
  const ignore = req<number>(ctx.tuning, 'reaction.ignoreBelowRelevance');
  const likeBase = req<number>(ctx.tuning, 'reaction.likeBaseProb');

  const candidates = ctx.view
    .recentPosts(limit)
    .filter((p) => p.authorId !== entity.profile.userId)
    .map((post) => ({
      post,
      rel: relevance(entity, post, ctx.tuning, ctx.rivals, ctx.topics),
      vis: visibilityMult(entity, post, ctx),
      sat: topicSaturationMult(entity, post.scene, ctx.tuning),
    }))
    .filter((x) => x.rel >= ignore)
    .sort((a, b) => b.rel * b.vis * b.sat - a.rel * a.vis * a.sat);
  if (!candidates.length) return;

  // 撞到这些话题就记一笔厌倦（同场景一拍只记一次）。
  const seenScenes = new Set<string>();
  for (const x of candidates) {
    if (x.post.scene && !seenScenes.has(x.post.scene)) {
      seenScenes.add(x.post.scene);
      noteSceneSeen(entity, x.post.scene, ctx.simNow, ctx.tuning);
    }
  }

  // 点赞（至多一个）：取最相关、我还没赞过的帖。
  const likeCand = candidates.find((x) => !entity.flags.liked.has(x.post.id));
  if (likeCand && rng() < likeBase * Math.min(1, likeCand.rel) * likeCand.vis * likeCand.sat) {
    await doLike(entity, likeCand.post, ctx);
  }

  // 顺手转（至多一转）：转发≈背书，门槛比赞高（更相关、非对家、对作者好感非负），
  // 概率=基准 × 好感加成——同圈子熟人互转的常态从加成里涌现（m5-behavior-parity §2，不人为压罕见）。
  const repostMin = req<number>(ctx.tuning, 'reaction.repostMinRelevance');
  const repostCand = candidates.find(
    (x) =>
      x.rel >= repostMin &&
      !entity.flags.reposted.has(x.post.id) &&
      !isRivalScene(x.post.scene, entity.profile.factions, ctx.rivals) &&
      affinityTo(entity, x.post.authorId) >= 0,
  );
  if (repostCand) {
    const boost = req<number>(ctx.tuning, 'reaction.repostAffinityBoost');
    const aff = Math.max(0, affinityTo(entity, repostCand.post.authorId));
    const p = req<number>(ctx.tuning, 'reaction.repostBaseProb')
      * Math.min(1, repostCand.rel) * repostCand.vis * repostCand.sat * (1 + (aff / 100) * boost);
    if (rng() < p) await doRepost(entity, repostCand.post, ctx);
  }
}

/** InThread：只盯本串新回复，相关就接话。返回是否还有动静。 */
export async function watchThread(entity: Entity, ctx: EngineCtx, rng: () => number): Promise<boolean> {
  const threadId = entity.activity.targetPostId;
  if (!threadId) return false;
  const ignore = req<number>(ctx.tuning, 'reaction.ignoreBelowRelevance');
  const t = tg(ctx);
  const replies = await ctx.view.threadReplies(threadId, req<number>(ctx.tuning, 'reaction.browseScanLimit'));
  let acted = false;
  for (const post of replies) {
    if (post.authorId === entity.profile.userId || entity.flags.seen.has(post.id)) continue;
    entity.flags.seen.add(post.id);
    acted = true;
    if (!post.topic && !usesLlmContent(entity)) continue; // 模板措辞需要 topic；半 LLM 读父帖原文不需要
    const rel = relevance(entity, post, ctx.tuning, ctx.rivals, ctx.topics);
    if (rel < ignore) continue;
    let p = replyProb(entity, rel, t) * relationshipPull(entity, post.authorId, ctx.tuning);
    if (repliedToRecently(entity, post.authorId, ctx.simNow, ctx.tuning)) p *= req<number>(ctx.tuning, 'memory.replyNoveltyPenalty');
    if (rng() < p) {
      if (usesLlmContent(entity)) {
        if (!entity.flags.agentBusy) {
          void doReply(entity, post, ctx, rng).catch((err) =>
            ctx.log(`半 LLM 追串回复失败 @${entity.profile.handle}：${String(err)}`),
          );
        }
      } else if (ctx.replyBatch?.hasLlm()) {
        // v2 §5.4：撕逼/定向接话等 pure_sim 的零散便宜回复并入当 tick 现写批（看着父帖写）。
        const intent = decideReplyIntent(entity, post, rng, ctx.tuning, ctx.rivals);
        ctx.replyBatch.collectSim(entity, post, intent, ctx);
      } else {
        await doReply(entity, post, ctx, rng); // 无批量模型：确定性老路（模板兜底）
      }
      break;
    }
  }
  return acted;
}
