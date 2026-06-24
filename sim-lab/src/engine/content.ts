import type { Fragment, Pool, PoolShape } from '@socialsim/shared';
import { assembleDetailed, poolShape, weightedPick } from './assembler';
import { get } from './tuning';
import { moodBaseline } from './systems/mood-system';
import { isRivalScene } from '../fixtures/cast';
import type { NpcRuntime, PostTopic, ReplyIntent } from './types';
import type { World } from './world';

/** 顶层帖话题要绑的变量键（对象自带料的通用洞）。各对象池自带这三类兼容片段。 */
const TOPIC_KEYS = ['主体', '卖点', '黑点'] as const;

/** 顶层帖体裁（对应 段落-<体裁> 组件）。 */
export const GENRES = ['分享', '吐槽', '测评', '观点', '求讨论'] as const;
export type Genre = (typeof GENRES)[number];

/**
 * 按当前情绪挑一个体裁：权重 = base + valence×valenceBias + (confidence−自身基线)×confidenceBias。
 * 心情好→晒/安利多、吐槽少；自信高于平时→敢下结论(观点/测评)、少求讨论。让情绪可见地改变发帖类型。
 */
export function pickGenre(npc: NpcRuntime, rng: () => number): Genre {
  const cfg = get<{
    base: Record<string, number>;
    floor: number;
    valenceBias: Record<string, number>;
    confidenceBias: Record<string, number>;
  }>('genre');
  const v = npc.mood.valence;
  const confDelta = npc.mood.confidence - moodBaseline(npc.persona).confidence;
  const weighted = GENRES.map((g) => ({
    g,
    w: Math.max(
      cfg.floor,
      (cfg.base[g] ?? 1) + v * (cfg.valenceBias[g] ?? 0) + confDelta * (cfg.confidenceBias[g] ?? 0),
    ),
  }));
  return (weightedPick(weighted, (x) => x.w, rng)?.g ?? '求讨论') as Genre;
}

/**
 * 选池 + 组装：把状态机决出的「形态 + 模式（意图）」翻译成一条实际文本。
 * 选池两层（对齐 simulator PostingSystem）：① allowedModes 准用门槛 + 形态/模式/作品门 → ② poolAffinities 加权。
 */

/** 意图 → 内容池 模式 维度值（如 attack→挑衅）。 */
export function modeForIntent(intent: ReplyIntent): string {
  return get<Record<ReplyIntent, string>>('intent.modeByIntent')[intent];
}

function poolWeight(pool: Pool, npc: NpcRuntime): number {
  const aff = npc.profile.poolAffinities ?? {};
  const def = get<number>('pools.defaultAffinity');
  const scene = pool.dimensions['作品'];
  const mode = pool.dimensions['模式'];
  // 作品门：有 作品 维度的池只准本阵营号发（不替对家说话）。
  if (scene && !npc.profile.factions.includes(scene)) return 0;
  const wScene = scene ? (aff[scene] ?? def) : 1;
  const wMode = mode ? (aff[mode] ?? def) : 1;
  return wScene * wMode;
}

/**
 * 选一个池：按形态过滤 → allowedModes 含本号驱动模式 → （给定 mode 时）模式匹配 →
 * （给定 scene 时）作品匹配（回复按父帖领域选池，治领域串）→ 按亲和加权抽。
 * 返回 null 表示这一组合无可用池（调用方降级/跳过）。
 */
export function selectPool(
  world: World,
  npc: NpcRuntime,
  shape: PoolShape,
  mode: string | undefined,
  rng: () => number,
  scene?: string,
): Pool | null {
  // half_llm 的确定性兜底 = 走 pure_sim 的池（其行为同 pure_sim，只是文本最终交 LLM）。
  const poolMode = npc.profile.drivingMode === 'half_llm' ? 'pure_sim' : npc.profile.drivingMode;
  const candidates = world.pools.pools.filter((p) => {
    if (poolShape(p) !== shape) return false;
    if (!p.allowedModes?.includes(poolMode)) return false;
    if (mode !== undefined && p.dimensions['模式'] !== mode) return false;
    if (scene !== undefined && p.dimensions['作品'] !== scene) return false;
    return poolWeight(p, npc) > 0;
  });
  if (!candidates.length) return null;

  const total = candidates.reduce((s, p) => s + poolWeight(p, npc), 0);
  if (total <= 0) return null;
  let roll = rng() * total;
  for (const p of candidates) {
    roll -= poolWeight(p, npc);
    if (roll < 0) return p;
  }
  return candidates[candidates.length - 1] ?? null;
}

export interface AssembledContent {
  text: string;
  grammar: string;
  poolId: string;
  scene?: string;
  mode?: string;
}

/** 用真引擎从 pool 组装一条内容；失败返回 null。 */
export function assembleFrom(world: World, npc: NpcRuntime, pool: Pool, rng: () => number): AssembledContent | null {
  const res = assembleDetailed(pool, {
    pools: world.pools,
    rng,
    vars: { slangDensity: npc.persona.slangDensity },
    exprVarDefault: get<number>('pools.exprVarDefault'),
    optionalProb: get<number>('pools.optionalProb'),
    // 按说话人 alignment 加权选片段，让不同性格的号腔调可辨地不同。
    speaker: { lawfulness: npc.profile.alignment.lawfulness, morality: npc.profile.alignment.morality },
    alignmentWeights: get<{ match: number; neutral: number; mismatch: number }>('pools.alignmentMatchWeight'),
    alignmentMatchWithin: get<number>('pools.alignmentMatchWithin'),
    alignmentMismatchBeyond: get<number>('pools.alignmentMismatchBeyond'),
  });
  if (!res) return null;
  const out: AssembledContent = { text: res.text, grammar: res.grammar, poolId: pool.id };
  const scene = pool.dimensions['作品'];
  const mode = pool.dimensions['模式'];
  if (scene) out.scene = scene;
  if (mode) out.mode = mode;
  return out;
}

/**
 * 为一个对象池定话题：从该池自带的 主体/卖点/黑点 片段里各随机选一个具体值。
 * 对象自带料保证选出的组合彼此兼容（如本地AI池里没有"API限速"）。无 作品 维度的池返回 null。
 */
export function pickTopic(pool: Pool, rng: () => number): PostTopic | null {
  const scene = pool.dimensions['作品'];
  if (!scene) return null;
  const bindings: Record<string, string> = {};
  for (const key of TOPIC_KEYS) {
    const frags = pool.fragments?.[key];
    if (frags && frags.length) {
      const picked = frags[Math.floor(rng() * frags.length)];
      if (picked) bindings[key] = picked.text;
    }
  }
  return { scene, bindings };
}

/**
 * 取「对手阵营的产品」当话题——撕逼时骂对家的东西，而不是继承本帖话题（否则两边会骂同一个目标、变成同立场对吵）。
 * 在对手 factions 里找与说话人对立的领域，从该领域对象池新抽一个 主体/卖点/黑点。找不到对立领域返回 null。
 */
export function rivalTopicFor(
  world: World,
  speaker: NpcRuntime,
  opponent: NpcRuntime,
  rng: () => number,
): PostTopic | null {
  for (const f of opponent.profile.factions) {
    if (!isRivalScene(f, speaker.profile.factions)) continue;
    const pool = world.pools.pools.find((p) => poolShape(p) === 'standalone' && p.dimensions['作品'] === f);
    if (pool) return pickTopic(pool, rng);
  }
  return null;
}

/**
 * 把话题绑进池：克隆池，用池级片段覆盖把每个绑定变量钉成单值——组装时占位符 {该变量} 只会解析到这个值。
 * 顶层帖据此「说定一个话题」，回复据此「接住父帖同一话题」。组装引擎不改，借其已有的池级覆盖机制。
 */
export function bindPoolToTopic(pool: Pool, topic: PostTopic | null | undefined): Pool {
  if (!topic) return pool;
  const overrides: Record<string, Fragment[]> = { ...(pool.fragments ?? {}) };
  for (const [comp, value] of Object.entries(topic.bindings)) {
    overrides[comp] = [{ text: value }];
  }
  return { ...pool, fragments: overrides };
}
