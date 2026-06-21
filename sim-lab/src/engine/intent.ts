import { get } from './tuning';
import { isRivalScene, isSameScene } from '../fixtures/cast';
import { affinityTo } from './systems/relationship-system';
import type { LabPost, NpcRuntime, ReplyIntent, Sentiment } from './types';

/**
 * 回复意图决策——状态机最关键的一环：内态（情绪 / 关系 / 立场）决定**回不回、什么语气**。
 * 全部权重取自 tuning.intent / tuning.reaction，可现场调。
 */

interface RelevanceWeights {
  interest: number;
  faction: number;
  rivalFaction: number;
  universal: number;
  baseline: number;
}

/** 帖子对该 NPC 的相关性（越高越想互动）。 */
export function relevance(npc: NpcRuntime, post: LabPost): number {
  const w = get<RelevanceWeights>('reaction.relevanceWeights');
  let score = w.baseline;
  const scene = post.scene;
  if (scene) {
    if (npc.profile.interests.includes(scene)) score += w.interest;
    if (npc.profile.factions.includes(scene)) score += w.faction;
    if (isRivalScene(scene, npc.profile.factions)) score += w.rivalFaction;
  } else {
    score += w.universal; // 灌水 / 无场景帖
  }
  return score;
}

interface HostilityWeights {
  base: number;
  rivalFaction: number;
  affinityNeg: number;
  volatility: number;
  combativeness: number;
  negValence: number;
}
interface WarmthWeights {
  base: number;
  sameFaction: number;
  affinityPos: number;
  posValence: number;
}

/** 算「敌意」「亲善」两个分，决出回复意图。返回意图（总会回点什么——是否真回由 reply-system 的概率门控）。 */
export function decideReplyIntent(npc: NpcRuntime, post: LabPost, rng: () => number): ReplyIntent {
  const h = get<HostilityWeights>('intent.hostility');
  const w = get<WarmthWeights>('intent.warmth');
  const aff = affinityTo(npc, post.authorId);

  // 按「这条发言的立场」判，而非按关键字/作者身份：一条帖 = 聊哪个圈(scene) + 方向(挺/踩)。
  // 方向由 mode/sentiment 给：挑衅·贬低 或 hostile = 踩那个圈；其余 = 挺/中性讨论那个圈。
  // 我对它的反应取决于「它挺谁/踩谁」对我是友是敌——而不是它提没提我的对家关键字。
  const modeByIntent = get<Record<string, string>>('intent.modeByIntent');
  const attackModes = [modeByIntent.attack, modeByIntent.mock];
  const bashing =
    post.sentiment === 'hostile' || (post.mode !== undefined && attackModes.includes(post.mode));
  const sceneIsMine = isSameScene(post.scene, npc.profile.factions); // 这帖聊的是我自己阵营的圈
  const sceneIsRival = isRivalScene(post.scene, npc.profile.factions); // ……还是我的对家的圈
  // 踩我阵营、或 挺我对家 → 敌意；踩我对家、或 挺我阵营 → 亲善附和。
  const stanceHostile = (bashing && sceneIsMine) || (!bashing && sceneIsRival);
  const stanceWarm = (bashing && sceneIsRival) || (!bashing && sceneIsMine);

  let hostility = h.base;
  if (stanceHostile) hostility += h.rivalFaction;
  if (aff < 0) hostility += -aff * h.affinityNeg; // 越仇越呛（连续）
  hostility += npc.mood.volatility * h.volatility;
  hostility += npc.persona.combativeness * h.combativeness;
  if (npc.mood.valence < 0) hostility += -npc.mood.valence * h.negValence;

  let warmth = w.base;
  if (stanceWarm) warmth += w.sameFaction;
  if (aff > 0) warmth += aff * w.affinityPos; // 越亲越暖（连续）
  if (npc.mood.valence > 0) warmth += npc.mood.valence * w.posValence;

  // 敌意要过门槛才开撕——温和的人即便面对对家也只是正常讨论，只有够好战/够易燃的才升级到攻击。
  if (hostility > warmth && hostility > get<number>('intent.hostilityThreshold')) {
    const split = get<number>('intent.attackVsMockVolatility');
    return npc.mood.volatility >= split ? 'attack' : 'mock';
  }
  // 非敌意：附和(support) 与 补观点(earnest) 混着来，避免一串全是夸夸。
  if (warmth > 0) {
    return rng() < get<number>('intent.supportShareWhenWarm') ? 'support' : 'earnest';
  }
  return 'earnest';
}

/** 意图 → 语气（驱动被回复者的 mood 事件与关系增减）。 */
export function sentimentOfIntent(intent: ReplyIntent): Sentiment {
  return intent === 'attack' || intent === 'mock' ? 'hostile' : intent === 'support' ? 'friendly' : 'neutral';
}
