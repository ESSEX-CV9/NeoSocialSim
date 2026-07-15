import type { Fragment, LoadedPools, Pool, PoolShape } from '@socialsim/shared';
import type { TuningService } from '../../tuning/tuning-service.js';
import type { Entity } from '../../ecs/types.js';
import type { PostTopic, ReplyIntent } from '../../state/inner-state.js';
import type { WorldRuntime } from './world-runtime.js';
import { assembleDetailed, poolShape, weightedPick } from '../../content-pool/assembler.js';
import { req } from './util.js';
import { moodBaseline } from '../../state/param-engine.js';
import { isRivalScene, type FactionRivals } from './faction-rivals.js';

/**
 * 选池 + 组装 + 话题绑定：把状态机决出的「形态 + 模式（意图）」翻成一条实际文本。
 * 忠实移植自 sim-lab `engine/content.ts`，改为操作 Entity + LoadedPools（复用 simulator 真 assembler）。
 */

const TOPIC_KEYS = ['主体', '卖点', '黑点'] as const;
export const GENRES = ['分享', '吐槽', '测评', '观点', '求讨论'] as const;
export type Genre = (typeof GENRES)[number];

/** 按情绪挑体裁：心情好→晒/安利多、吐槽少；自信高于平时→敢下结论。 */
export function pickGenre(entity: Entity, rng: () => number, tuning: TuningService): Genre {
  const cfg = req<{
    base: Record<string, number>;
    floor: number;
    valenceBias: Record<string, number>;
    confidenceBias: Record<string, number>;
  }>(tuning, 'genre');
  const v = entity.mood.valence;
  const confDelta = entity.mood.confidence - moodBaseline(entity.profile.handle, entity.profile.persona, tuning).confidence;
  const weighted = GENRES.map((g) => ({
    g,
    w: Math.max(
      cfg.floor,
      (cfg.base[g] ?? 1) + v * (cfg.valenceBias[g] ?? 0) + confDelta * (cfg.confidenceBias[g] ?? 0),
    ),
  }));
  return (weightedPick(weighted, (x) => x.w, rng)?.g ?? '求讨论') as Genre;
}

/** 意图 → 内容池 模式 维度值（如 attack→挑衅）。 */
export function modeForIntent(intent: ReplyIntent, tuning: TuningService): string {
  return req<Record<ReplyIntent, string>>(tuning, 'intent.modeByIntent')[intent];
}

function poolWeight(pool: Pool, entity: Entity, tuning: TuningService): number {
  const aff = entity.profile.poolAffinities ?? {};
  const def = req<number>(tuning, 'pools.defaultAffinity');
  const scene = pool.dimensions['作品'];
  const mode = pool.dimensions['模式'];
  // 作品门：有 作品 维度的池只准本阵营号发（不替对家说话）。
  if (scene && !entity.profile.factions.includes(scene)) return 0;
  const wScene = scene ? (aff[scene] ?? def) : 1;
  const wMode = mode ? (aff[mode] ?? def) : 1;
  return wScene * wMode;
}

/**
 * 选一个池：形态过滤 → allowedModes 含本号驱动模式（half_llm 走 pure_sim 池）→（给定 mode/scene 时）匹配 →
 * 按亲和加权抽。返回 null 表示无可用池（调用方降级/跳过）。
 */
export function selectPool(
  entity: Entity,
  shape: PoolShape,
  mode: string | undefined,
  rng: () => number,
  pools: LoadedPools,
  tuning: TuningService,
  scene?: string,
): Pool | null {
  const poolMode = entity.profile.drivingMode === 'half_llm' ? 'pure_sim' : entity.profile.drivingMode;
  const candidates = pools.pools.filter((p) => {
    if (poolShape(p) !== shape) return false;
    if (!p.allowedModes?.includes(poolMode)) return false;
    if (mode !== undefined && p.dimensions['模式'] !== mode) return false;
    if (scene !== undefined && p.dimensions['作品'] !== scene) return false;
    return poolWeight(p, entity, tuning) > 0;
  });
  if (!candidates.length) return null;
  const total = candidates.reduce((s, p) => s + poolWeight(p, entity, tuning), 0);
  if (total <= 0) return null;
  let roll = rng() * total;
  for (const p of candidates) {
    roll -= poolWeight(p, entity, tuning);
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

/**
 * 用真引擎从 pool 组装一条内容（按说话人 alignment 加权选片段，让腔调可辨）；失败返回 null。
 * opts（可选）：topic=当前话题名（消费片段 `topics` 过滤）；runtime+simNow=接通 novelty 降权
 * （窗口内全站用过的片段少复读，pools.noveltyWindowMs/noveltyPenalty）并回写使用账本。
 */
export function assembleFrom(
  entity: Entity,
  pool: Pool,
  rng: () => number,
  pools: LoadedPools,
  tuning: TuningService,
  opts?: { topic?: string | undefined; runtime?: WorldRuntime; simNow?: number },
): AssembledContent | null {
  const novelty = opts?.runtime && opts.simNow !== undefined
    ? { runtime: opts.runtime, simNow: opts.simNow, windowMs: req<number>(tuning, 'pools.noveltyWindowMs') }
    : null;
  const res = assembleDetailed(pool, {
    pools,
    rng,
    vars: { slangDensity: entity.profile.persona.slangDensity },
    exprVarDefault: req<number>(tuning, 'pools.exprVarDefault'),
    optionalProb: req<number>(tuning, 'pools.optionalProb'),
    speaker: { lawfulness: entity.profile.alignment.lawfulness, morality: entity.profile.alignment.morality },
    alignmentWeights: req<{ match: number; neutral: number; mismatch: number }>(tuning, 'pools.alignmentMatchWeight'),
    alignmentMatchWithin: req<number>(tuning, 'pools.alignmentMatchWithin'),
    alignmentMismatchBeyond: req<number>(tuning, 'pools.alignmentMismatchBeyond'),
    ...(opts?.topic !== undefined ? { topic: opts.topic } : {}),
    ...(novelty
      ? {
          recentlyUsed: (t: string) => novelty.runtime.fragmentUsedWithin(t, novelty.simNow, novelty.windowMs),
          noveltyPenalty: req<number>(tuning, 'pools.noveltyPenalty'),
        }
      : {}),
  });
  if (!res) return null;
  if (novelty) novelty.runtime.noteFragmentsUsed(res.fragments, novelty.simNow, novelty.windowMs);
  const out: AssembledContent = { text: res.text, grammar: res.grammar, poolId: pool.id };
  const scene = pool.dimensions['作品'];
  const mode = pool.dimensions['模式'];
  if (scene) out.scene = scene;
  if (mode) out.mode = mode;
  return out;
}

/** 为对象池定话题：从该池自带的 主体/卖点/黑点 片段各随机选一具体值。无 作品 维度返回 null。 */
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

/** 取「对手阵营的产品」当话题——撕逼时骂对家的东西，而非继承本帖话题。找不到对立领域返回 null。 */
export function rivalTopicFor(
  speaker: Entity,
  opponent: Entity,
  rng: () => number,
  pools: LoadedPools,
  rivals: FactionRivals,
): PostTopic | null {
  for (const f of opponent.profile.factions) {
    if (!isRivalScene(f, speaker.profile.factions, rivals)) continue;
    const pool = pools.pools.find((p) => poolShape(p) === 'standalone' && p.dimensions['作品'] === f);
    if (pool) return pickTopic(pool, rng);
  }
  return null;
}

/** 把话题绑进池：克隆池、用池级片段覆盖把每个绑定变量钉成单值（组装时占位符只解析到该值）。 */
export function bindPoolToTopic(pool: Pool, topic: PostTopic | null | undefined): Pool {
  if (!topic) return pool;
  const overrides: Record<string, Fragment[]> = { ...(pool.fragments ?? {}) };
  for (const [comp, value] of Object.entries(topic.bindings)) {
    overrides[comp] = [{ text: value }];
  }
  return { ...pool, fragments: overrides };
}
