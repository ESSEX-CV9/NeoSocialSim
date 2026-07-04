import type { TuningService } from '../../tuning/tuning-service.js';
import type { Entity } from '../../ecs/types.js';
import type { ReplyIntent, Sentiment } from '../../state/inner-state.js';
import type { WorldPost } from './world-view.js';
import { req } from './util.js';
import { affinityTo } from './relationship.js';
import { isRivalScene, isSameScene, type FactionRivals } from './faction-rivals.js';
import type { TopicRegistry } from './topic-registry.js';

/**
 * 回复意图决策——状态机最关键的一环：内态（情绪/关系/立场）决定**回不回、什么语气**。
 * 忠实移植自 sim-lab `engine/intent.ts`，改为操作 Entity + WorldPost。全部权重取自 tuning.intent / tuning.reaction。
 */

interface RelevanceWeights {
  interest: number;
  faction: number;
  rivalFaction: number;
  universal: number;
  baseline: number;
}

/**
 * 帖子对该 NPC 的相关性（越高越想互动）。
 * scene 是库存话题名（"出cos日常"）时账号兴趣词对不上它——经话题注册表的受众词（"coser"）再比一轮，
 * 否则库存帖对所有人相关性只剩 baseline、没人来回帖，回复库存永远消费不出去（口径定案「显式受众字段」）。
 */
export function relevance(entity: Entity, post: WorldPost, tuning: TuningService, rivals: FactionRivals, topics?: TopicRegistry): number {
  const w = req<RelevanceWeights>(tuning, 'reaction.relevanceWeights');
  let score = w.baseline;
  const scene = post.scene;
  const factions = entity.profile.factions;
  if (scene) {
    const words = [scene, ...(topics?.get(scene)?.audience ?? [])];
    if (words.some((x) => entity.profile.interests.includes(x))) score += w.interest;
    if (words.some((x) => factions.includes(x))) score += w.faction;
    if (words.some((x) => isRivalScene(x, factions, rivals))) score += w.rivalFaction;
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

/** 算「敌意」「亲善」两个分，决出回复意图（是否真回由 reply 的概率门控）。 */
export function decideReplyIntent(
  entity: Entity,
  post: WorldPost,
  rng: () => number,
  tuning: TuningService,
  rivals: FactionRivals,
): ReplyIntent {
  const h = req<HostilityWeights>(tuning, 'intent.hostility');
  const w = req<WarmthWeights>(tuning, 'intent.warmth');
  const aff = affinityTo(entity, post.authorId);
  const factions = entity.profile.factions;

  const modeByIntent = req<Record<string, string>>(tuning, 'intent.modeByIntent');
  const attackModes = [modeByIntent.attack, modeByIntent.mock];
  const bashing = post.sentiment === 'hostile' || (post.mode !== undefined && attackModes.includes(post.mode));
  const sceneIsMine = isSameScene(post.scene, factions);
  const sceneIsRival = isRivalScene(post.scene, factions, rivals);
  // 踩我阵营、或 挺我对家 → 敌意；踩我对家、或 挺我阵营 → 亲善附和。
  const stanceHostile = (bashing && sceneIsMine) || (!bashing && sceneIsRival);
  const stanceWarm = (bashing && sceneIsRival) || (!bashing && sceneIsMine);

  let hostility = h.base;
  if (stanceHostile) hostility += h.rivalFaction;
  if (aff < 0) hostility += -aff * h.affinityNeg;
  hostility += entity.mood.volatility * h.volatility;
  hostility += entity.profile.persona.combativeness * h.combativeness;
  if (entity.mood.valence < 0) hostility += -entity.mood.valence * h.negValence;

  let warmth = w.base;
  if (stanceWarm) warmth += w.sameFaction;
  if (aff > 0) warmth += aff * w.affinityPos;
  if (entity.mood.valence > 0) warmth += entity.mood.valence * w.posValence;

  if (hostility > warmth && hostility > req<number>(tuning, 'intent.hostilityThreshold')) {
    const split = req<number>(tuning, 'intent.attackVsMockVolatility');
    return entity.mood.volatility >= split ? 'attack' : 'mock';
  }
  if (warmth > 0) {
    return rng() < req<number>(tuning, 'intent.supportShareWhenWarm') ? 'support' : 'earnest';
  }
  return 'earnest';
}

/** 意图 → 语气（驱动被回复者的 mood 事件与关系增减）。 */
export function sentimentOfIntent(intent: ReplyIntent): Sentiment {
  return intent === 'attack' || intent === 'mock' ? 'hostile' : intent === 'support' ? 'friendly' : 'neutral';
}
