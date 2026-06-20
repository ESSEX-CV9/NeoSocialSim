import { get } from '../tuning';
import { assembleFrom, bindPoolToTopic, modeForIntent, rivalTopicFor, selectPool } from '../content';
import { decideReplyIntent, relevance, sentimentOfIntent } from '../intent';
import { addMemory, repliedToRecently } from './memory-system';
import { applyInteraction, affinityTo, relationshipPull } from './relationship-system';
import { applyMoodEvent, energyCosts, spendEnergy } from './mood-system';
import { isOnline, setState, shouldEscalateToBeef } from './activity-system';
import type { LabPost, NpcRuntime, ReplyIntent } from '../types';
import type { World } from '../world';

/**
 * ReplySystem：浏览时间线 → 按相关性/情绪/关系判定点赞与回复 → 回复语气由 intent 决策决定。
 * 回复落地后**立刻把效果作用到被回复者**（mood 事件 / 关系 / 记忆），并可能把对方激怒进 Beefing/InThread——
 * 这正是「一来一回升级成吵架」的机制起点。
 */

export interface ReactOutcome {
  /** 本 tick 回复了，且进入了这条串（供 FSM 切到 InThread 盯梢）。 */
  enteredThreadId?: string;
}

function replyProb(npc: NpcRuntime, rel: number): number {
  const base = get<number>('reaction.replyBaseProb');
  const ef = get<number>('reaction.replyEnergyFactor');
  return base * (npc.mood.energy * ef) * Math.min(1, rel);
}

/** 点赞：被赞者 mood +、关系 +；双方关系都刷新。 */
function doLike(world: World, npc: NpcRuntime, post: LabPost, log: (m: string) => void): void {
  if (post.likedBy.has(npc.profile.userId)) return;
  post.likedBy.add(npc.profile.userId);
  applyInteraction(npc, post.authorId, 'liked', world.simTime, 'friendly');
  const author = world.npcById(post.authorId);
  if (author) {
    applyMoodEvent(author, 'ownPostLiked');
    applyInteraction(author, npc.profile.userId, 'liked', world.simTime, 'friendly');
  }
  log(`👍 ${npc.displayName} 赞了 ${author?.displayName ?? post.authorId} 的帖`);
}

/**
 * 回复一条帖。forcedIntent 用于 Beefing（强制 attack/mock）；否则走 intent 决策。
 * 返回创建的回复帖（null = 无可用池等降级）。
 */
export function doReply(
  world: World,
  npc: NpcRuntime,
  post: LabPost,
  rng: () => number,
  log: (m: string) => void,
  forcedIntent?: ReplyIntent,
): LabPost | null {
  const intent = forcedIntent ?? decideReplyIntent(npc, post, rng);
  const mode = modeForIntent(intent);
  const pool = selectPool(world, npc, 'reply', mode, rng);
  if (!pool) return null;
  const sentiment = sentimentOfIntent(intent);
  // 话题绑定：敌意回复骂"对手阵营的产品"（不继承本帖话题，否则两边骂同一目标、变成同立场对吵）；
  // 非敌意则继承父帖话题接话。
  let topic = post.topic;
  if (sentiment === 'hostile') {
    const opp = world.npcById(post.authorId);
    const rt = opp ? rivalTopicFor(world, npc, opp, rng) : null;
    if (rt) topic = rt;
  }
  const content = assembleFrom(world, npc, bindPoolToTopic(pool, topic), rng);
  if (!content) return null;

  // 回复带领域（取自所用话题），使其能被对应阵营的人接着回（多层楼 / 对线延续）。
  const replyScene = topic?.scene ?? post.scene ?? content.scene;
  const reply = world.addPost({
    authorId: npc.profile.userId,
    text: content.text,
    shape: 'reply',
    createdAt: world.simTime,
    replyToId: post.id,
    rootId: post.rootId,
    sentiment,
    ...(replyScene !== undefined ? { scene: replyScene } : {}),
    ...(content.mode !== undefined ? { mode: content.mode } : {}),
    ...(topic ? { topic } : {}),
    trace: { poolId: content.poolId, grammar: content.grammar, intent },
  });

  // 发起方：耗精力 + 记忆 + 关系（攻击对方后自己对其好感也降）。
  spendEnergy(npc, energyCosts().reply);
  addMemory(npc, { type: 'replied_to', to: post.authorId, postId: reply.id, at: world.simTime });
  applyInteraction(npc, post.authorId, 'replied', world.simTime, sentiment);
  const author = world.npcById(post.authorId);
  const intentZh: Record<ReplyIntent, string> = { attack: '挑衅', mock: '阴阳', support: '夸夸', earnest: '正常' };
  log(`💬 ${npc.displayName} 回复 ${author?.displayName ?? post.authorId}（${intentZh[intent]}）：「${reply.text}」`);

  // 接收方：立刻吃事件，可能被激怒或被勾起接着聊。
  if (author) receiveReply(world, author, reply, npc, rng, log);
  return reply;
}

/** 被回复者收到一条回复的全部后果：mood 事件 / 关系 / 记忆 / 敌意进 Beefing / 非敌意概率跟进。 */
function receiveReply(
  world: World,
  target: NpcRuntime,
  reply: LabPost,
  from: NpcRuntime,
  rng: () => number,
  log: (m: string) => void,
): void {
  const sentiment = reply.sentiment ?? 'neutral';
  applyMoodEvent(target, `ownPostReplied_${sentiment}`);
  applyInteraction(target, from.profile.userId, 'replied', world.simTime, sentiment);
  addMemory(target, {
    type: 'reply_received',
    from: from.profile.userId,
    postId: reply.id,
    sentiment,
    at: world.simTime,
  });

  if (!isOnline(target, world.simTime)) return;
  if (target.activity.state === 'Beefing' || target.activity.state === 'Tilted') return;

  if (sentiment === 'hostile') {
    // 升级到对线要三关：易燃够高 + 不在撕逼冷却里 + 掷概率过——否则只是盯串/普通回应，让撕逼偶发不刷屏。
    // 宿敌加成：对方好感越低，升级概率越高（撕过的老对头一点就着）。
    const inCooldown = world.simTime - target.lastBeefEndAt < get<number>('activity.beef.cooldownMs');
    const nemesis = Math.max(0, -affinityTo(target, from.profile.userId)) / 100;
    const escProb =
      get<number>('activity.beef.escalateProb') + nemesis * get<number>('activity.beef.nemesisEscalateBonus');
    const escalate = shouldEscalateToBeef(target) && !inCooldown && rng() < escProb;
    if (escalate) {
      setState(target, 'Beefing', world.simTime, { targetUserId: from.profile.userId, targetPostId: reply.rootId });
      const ttl = world.simTime + get<Record<string, number>>('activity.stateMaxDuration').Beefing!;
      target.attention = { kind: 'user', id: String(from.profile.userId), ttl };
      log(`🔥 ${target.displayName} 被 ${from.displayName} 激怒，进入对线！`);
    } else {
      setState(target, 'InThread', world.simTime, { targetPostId: reply.rootId });
    }
    return;
  }

  // 非敌意：有概率进入该串接着聊（楼主回应、讨论延续成多层）；已在盯着这条串就不重复切换。
  const alreadyHere = target.activity.state === 'InThread' && target.activity.targetPostId === reply.rootId;
  if (!alreadyHere && rng() < get<number>('reaction.followUpOnReplyProb')) {
    setState(target, 'InThread', world.simTime, { targetPostId: reply.rootId });
  }
}

/** Browsing 状态：扫最近帖，逐条判定点赞/回复。回复成功则返回所进入的串。 */
export function browseAndReact(
  world: World,
  npc: NpcRuntime,
  rng: () => number,
  log: (m: string) => void,
): ReactOutcome {
  const limit = get<number>('reaction.browseScanLimit');
  const ignore = get<number>('reaction.ignoreBelowRelevance');
  const likeBase = get<number>('reaction.likeBaseProb');
  const novPenalty = get<number>('memory.replyNoveltyPenalty');
  const outcome: ReactOutcome = {};

  for (const post of world.recentPosts(limit)) {
    if (post.authorId === npc.profile.userId || npc.seen.has(post.id)) continue;
    npc.seen.add(post.id);
    const rel = relevance(npc, post);
    if (rel < ignore) continue;

    if (rng() < likeBase * Math.min(1, rel)) doLike(world, npc, post, log);

    // 只对「有话题」的帖回复（顶层讨论帖才带话题）；水贴等无话题帖只点赞、不接话以免答非所问。
    if (!post.topic) continue;
    let p = replyProb(npc, rel) * relationshipPull(npc, post.authorId); // 熟人/恩怨更爱回
    if (repliedToRecently(npc, post.authorId, world.simTime)) p *= novPenalty;
    if (rng() < p) {
      const reply = doReply(world, npc, post, rng, log);
      if (reply) {
        outcome.enteredThreadId = post.rootId;
        break; // 一次浏览只主动回一条
      }
    }
  }
  return outcome;
}

/** InThread：只盯本串新回复，相关就接话；被怼会在 receiveReply 里被激怒升级。返回是否还有动静。 */
export function watchThread(world: World, npc: NpcRuntime, rng: () => number, log: (m: string) => void): boolean {
  const threadId = npc.activity.targetPostId;
  if (!threadId) return false;
  const ignore = get<number>('reaction.ignoreBelowRelevance');
  let acted = false;
  for (const post of world.posts) {
    if (post.rootId !== threadId) continue;
    if (post.authorId === npc.profile.userId || npc.seen.has(post.id)) continue;
    npc.seen.add(post.id);
    acted = true;
    if (!post.topic) continue;
    const rel = relevance(npc, post);
    if (rel < ignore) continue;
    let p = replyProb(npc, rel) * relationshipPull(npc, post.authorId);
    if (repliedToRecently(npc, post.authorId, world.simTime)) p *= get<number>('memory.replyNoveltyPenalty');
    if (rng() < p) {
      doReply(world, npc, post, rng, log);
      break;
    }
  }
  return acted;
}

/** Beefing：找对手最近一条帖，强制 attack/mock 回怼。 */
export function beefReply(
  world: World,
  npc: NpcRuntime,
  opponentId: number,
  rng: () => number,
  log: (m: string) => void,
): void {
  // 对手最近一条帖（优先本串）。
  let target: LabPost | undefined;
  for (let i = world.posts.length - 1; i >= 0; i--) {
    const p = world.posts[i]!;
    if (p.authorId !== opponentId) continue;
    if (npc.seen.has(p.id) && p.id !== target?.id) continue;
    target = p;
    break;
  }
  if (!target) return;
  npc.seen.add(target.id);
  const split = get<number>('intent.attackVsMockVolatility');
  const intent: ReplyIntent = npc.mood.volatility >= split ? 'attack' : 'mock';
  doReply(world, npc, target, rng, log, intent);
}
