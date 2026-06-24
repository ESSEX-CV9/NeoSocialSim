import { get } from '../tuning';
import { clamp } from '../util';
import { assembleFrom, bindPoolToTopic, modeForIntent, rivalTopicFor, selectPool } from '../content';
import { decideReplyIntent, relevance, sentimentOfIntent } from '../intent';
import { addMemory, repliedToRecently } from './memory-system';
import { applyInteraction, affinityTo, relationshipPull } from './relationship-system';
import { applyMoodEvent, energyCosts, spendEnergy } from './mood-system';
import { isOnline, setState, shouldEscalateToBeef, usesLlmContent } from './activity-system';
import { displayedCounts } from './counts-system';
import { noteSceneSeen, topicSaturationMult } from './topic-system';
import { isRivalScene } from '../../fixtures/cast';
import type { ContentSpec } from '../../agent-protocol';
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

/** 动态涨粉：被赞/被友好回复时作者小幅涨粉（让粉丝量在模拟中是活的，不只是静态盘子）。 */
function gainFollowers(npc: NpcRuntime, kind: 'like' | 'friendlyReply'): void {
  const g = get<{ perLike: number; perFriendlyReply: number }>('counts.followerGain');
  npc.followers += kind === 'like' ? g.perLike : g.perFriendlyReply;
}

/** 回我的人是不是相对我的"大V"：粉丝远多于我（比例）且自身够大（绝对门槛，免两个小号互相"名人"）。 */
function isCelebrityReplier(from: NpcRuntime, target: NpcRuntime): boolean {
  const c = get<{ followerRatio: number; minFollowers: number }>('celebrity');
  return from.followers >= c.minFollowers && from.followers >= target.followers * c.followerRatio;
}

/**
 * 可见度倍率：一条帖越火/发帖人盘子越大→越容易被更多人更快地回/赞（真实平台的马太效应）。
 * 直接用注水曝光量（= 粉丝×话题热×帖龄×互动速度）当"现在多显眼"，log+上下限钳制防正反馈失控。
 * **对家帖封顶**：回敌对阵营的帖是敌意首接触=撕逼火星，不让热度放大它（防回复爆炸/双稳态被点燃）。
 */
function visibilityMult(world: World, npc: NpcRuntime, post: LabPost): number {
  const v = get<{ base: number; logSlope: number; clampLo: number; clampHi: number; hostileCap: number }>(
    'reaction.visibility',
  );
  const author = world.npcById(post.authorId);
  const views = displayedCounts(post, author, world.simTime).views;
  let m = clamp(v.base + v.logSlope * Math.log10(1 + views), v.clampLo, v.clampHi);
  if (isRivalScene(post.scene, npc.profile.factions)) m = Math.min(m, v.hostileCap);
  return m;
}

/** 点赞：被赞者 mood +、关系 +；双方关系都刷新。 */
function doLike(world: World, npc: NpcRuntime, post: LabPost, log: (m: string) => void): void {
  if (post.likedBy.has(npc.profile.userId)) return;
  post.likedBy.add(npc.profile.userId);
  applyInteraction(npc, post.authorId, 'liked', world.simTime, 'friendly');
  const author = world.npcById(post.authorId);
  if (author) {
    applyMoodEvent(author, 'ownPostLiked');
    // 点赞是单向认同：只有点赞者→作者涨好感，作者不因被路人赞而对其涨好感（现实里你都没注意是谁赞的）。
    gainFollowers(author, 'like');
  }
  log(`👍 ${npc.displayName} 赞了 ${author?.displayName ?? post.authorId} 的帖`);
}

/**
 * 回复一条帖。forcedIntent 用于 Beefing（强制 attack/mock）；否则走 intent 决策。
 * 返回 true=回了/已排期、false=无可用池等跳过。
 * **half_llm**：状态机决定 intent/目标/语气，但**先不建帖**——入队等 LLM 文本回来由 commit 建帖 + 触发连锁
 * （建帖与连锁都在 commit 里，故晚几拍才发生，可接受；失败用确定性兜底 = degrade）。
 */
export function doReply(
  world: World,
  npc: NpcRuntime,
  post: LabPost,
  rng: () => number,
  log: (m: string) => void,
  forcedIntent?: ReplyIntent,
): boolean {
  // half_llm 已有待生成内容在跑 → 跳过本次，避免堆积。
  if (usesLlmContent(npc) && npc.agentBusy) return false;

  let intent = forcedIntent ?? decideReplyIntent(npc, post, rng);
  // 话题绑定：敌意回复骂"对手阵营的产品"（不继承本帖话题）；非敌意继承父帖话题接话。
  let topic = post.topic;
  if (sentimentOfIntent(intent) === 'hostile') {
    const opp = world.npcById(post.authorId);
    const rt = opp ? rivalTopicFor(world, npc, opp, rng) : null;
    if (rt) topic = rt;
    else intent = 'earnest'; // 找不到对家角度（队友/无对立）→ 不强行骂队友，降级正常讨论
  }
  const mode = modeForIntent(intent);
  const pool = selectPool(world, npc, 'reply', mode, rng);
  if (!pool) return false;
  const sentiment = sentimentOfIntent(intent);
  const content = assembleFrom(world, npc, bindPoolToTopic(pool, topic), rng);
  if (!content) return false;

  // 回复带领域（取自所用话题），使其能被对应阵营的人接着回（多层楼 / 对线延续）。
  const replyScene = topic?.scene ?? post.scene ?? content.scene;
  const llm = usesLlmContent(npc);
  const intentZh: Record<ReplyIntent, string> = { attack: '挑衅', mock: '阴阳', support: '夸夸', earnest: '正常' };

  // 建帖闭包：拿到文本时才建回复帖 + 触发全部连锁（耗精力/记忆/关系/接收方激怒）。
  const commit = (text: string | null) => {
    const finalText = text ?? content.text;
    const reply = world.addPost({
      authorId: npc.profile.userId,
      text: finalText,
      shape: 'reply',
      createdAt: world.simTime,
      replyToId: post.id,
      rootId: post.rootId,
      sentiment,
      ...(replyScene !== undefined ? { scene: replyScene } : {}),
      ...(content.mode !== undefined ? { mode: content.mode } : {}),
      ...(topic ? { topic } : {}),
      trace: { poolId: content.poolId, grammar: text ? 'agent' : content.grammar, intent, source: llm ? 'llm' : 'pool' },
    });
    spendEnergy(npc, energyCosts().reply);
    addMemory(npc, { type: 'replied_to', to: post.authorId, postId: reply.id, at: world.simTime });
    applyInteraction(npc, post.authorId, 'replied', world.simTime, sentiment);
    const author = world.npcById(post.authorId);
    log(`💬 ${npc.displayName} 回复 ${author?.displayName ?? post.authorId}（${intentZh[intent]}）：「${finalText}」`);
    if (author) receiveReply(world, author, reply, npc, rng, log);
    if (llm) npc.agentBusy = false;
  };

  if (llm) {
    npc.agentBusy = true;
    const spec: ContentSpec = {
      kind: 'reply',
      intent,
      targetPostId: post.id,
      ...(replyScene !== undefined ? { scene: replyScene } : {}),
    };
    world.contentQueue.push({ npcId: npc.profile.userId, spec, commit });
    return true;
  }
  commit(null);
  return true;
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
  if (sentiment === 'friendly') gainFollowers(target, 'friendlyReply');
  addMemory(target, {
    type: 'reply_received',
    from: from.profile.userId,
    postId: reply.id,
    sentiment,
    at: world.simTime,
  });

  // 名人效应：被相对自己的大V回复是大事件。友好/中性=受宠若惊(情绪大涨)，敌意=被大V挂(破防)。
  const celeb = isCelebrityReplier(from, target);
  if (celeb) {
    if (sentiment === 'hostile') {
      // 被大V怼"看人"：自信高/好战的人不虚反来劲（敢刚+蹭流量），脸皮薄/不自信的才破防。
      // 打不打回去由后面的敌意升级闸按易燃度决定，这里只定情绪结果。
      const c = get<{ dunkThickSkinConfidence: number; dunkCombativeThreshold: number }>('celebrity');
      const thickSkin =
        target.mood.confidence >= c.dunkThickSkinConfidence ||
        target.persona.combativeness >= c.dunkCombativeThreshold;
      applyMoodEvent(target, thickSkin ? 'celebrityDunkShrug' : 'celebrityDunkHurt');
      log(
        thickSkin
          ? `😏 ${from.displayName}(大V) 怼了 ${target.displayName}，没虚反倒来劲`
          : `💢 ${from.displayName}(大V) 怼了 ${target.displayName}，破防`,
      );
    } else {
      applyMoodEvent(target, 'celebrityRepliedToMe');
      log(`✨ ${from.displayName}(大V) 翻牌了 ${target.displayName}，激动`);
    }
  }

  if (!isOnline(target, world.simTime)) return;
  if (target.activity.state === 'Beefing' || target.activity.state === 'Tilted') return;

  // 被大V友好翻牌→受宠若惊话痨，直接进 Hyped（贴 FSM「被名人回→Hyped」）。
  if (celeb && sentiment !== 'hostile' && rng() < get<number>('celebrity.hypedProb')) {
    setState(target, 'Hyped', world.simTime);
    return;
  }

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

/**
 * Browsing 状态：一拍**只瞥一小批新帖、最多做一件事**（点一个赞 *或* 回一条），做完即止。
 * 真人是零散刷——看几条、动一下、过会儿再来；绝不"一拍连点一串赞 / 同一时刻多动作"。
 * 赞是浏览时的廉价高频默认动作，靠跨很多 tick 细水长流累积；回复中频、需话题、被关系拉动。
 * 浏览推进靠把这批帖标 seen——看过就过去了，不在后续 tick 反复回看同一批。
 */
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

  // 候选 = 最近窗口里与我相关的帖（非自己发的）。可见度(火/大V)越高排越前→热帖更快被看到、被回；
  // 话题厌倦 sat 越腻排越后（看烂的话题懒得理）。
  const candidates = world
    .recentPosts(limit)
    .filter((p) => p.authorId !== npc.profile.userId)
    .map((post) => ({
      post,
      rel: relevance(npc, post),
      vis: visibilityMult(world, npc, post),
      sat: topicSaturationMult(npc, post.scene),
    }))
    .filter((x) => x.rel >= ignore)
    .sort((a, b) => b.rel * b.vis * b.sat - a.rel * a.vis * a.sat);
  if (!candidates.length) return outcome;

  // 撞到这些话题就记一笔厌倦（同场景一拍只记一次）——看多了会腻。
  const seenScenes = new Set<string>();
  for (const x of candidates) {
    if (x.post.scene && !seenScenes.has(x.post.scene)) {
      seenScenes.add(x.post.scene);
      noteSceneSeen(npc, x.post.scene, world.simTime);
    }
  }

  // ① 回复（一拍至多一条、对每帖一次性印象）：取最相关、有话题、还没考虑过回复的帖。
  // 看过这帖的回复时机就过了（标 seen，不再二次评估回复）——回复是「第一眼反应」，不反复纠结。
  // 概率乘可见度 × 话题厌倦：热帖/大V 帖被更多人更快地回；刷烂的话题则懒得接。
  const replyCand = candidates.find((x) => x.post.topic && !npc.seen.has(x.post.id));
  if (replyCand) {
    npc.seen.add(replyCand.post.id);
    let p = replyProb(npc, replyCand.rel) * relationshipPull(npc, replyCand.post.authorId) * replyCand.vis * replyCand.sat;
    if (repliedToRecently(npc, replyCand.post.authorId, world.simTime)) p *= novPenalty;
    if (rng() < p) {
      const reply = doReply(world, npc, replyCand.post, rng, log);
      if (reply) {
        outcome.enteredThreadId = replyCand.post.rootId;
        return outcome;
      }
    }
  }

  // ② 点赞（一拍至多一个、随浏览逐条铺开）：取最相关、我还没赞过的帖。
  // 赞是高频默认动作——不一拍点一串，而是每 tick 顺手点一个。概率同样乘可见度 × 话题厌倦。
  const likeCand = candidates.find((x) => !x.post.likedBy.has(npc.profile.userId));
  if (likeCand && rng() < likeBase * Math.min(1, likeCand.rel) * likeCand.vis * likeCand.sat) {
    doLike(world, npc, likeCand.post, log);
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
