import type { Fragment, Pool, PoolShape } from '@socialsim/shared';
import { assembleDetailed, poolShape } from './assembler';
import { get } from './tuning';
import { SCENE_TOPIC_VARS } from '../fixtures/topics';
import type { NpcRuntime, PostTopic, ReplyIntent } from './types';
import type { World } from './world';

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
  const candidates = world.pools.pools.filter((p) => {
    if (poolShape(p) !== shape) return false;
    if (!p.allowedModes?.includes(npc.profile.drivingMode)) return false;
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
  });
  if (!res) return null;
  const out: AssembledContent = { text: res.text, grammar: res.grammar, poolId: pool.id };
  const scene = pool.dimensions['作品'];
  const mode = pool.dimensions['模式'];
  if (scene) out.scene = scene;
  if (mode) out.mode = mode;
  return out;
}

/** 为某领域定一个话题：按 SCENE_TOPIC_VARS 列出的变量组件各随机选一个具体值。无 schema 的领域返回 null。 */
export function pickTopic(world: World, scene: string, rng: () => number): PostTopic | null {
  const vars = SCENE_TOPIC_VARS[scene];
  if (!vars) return null;
  const bindings: Record<string, string> = {};
  for (const comp of vars) {
    const frags = world.pools.components[comp];
    if (frags && frags.length) {
      const picked = frags[Math.floor(rng() * frags.length)];
      if (picked) bindings[comp] = picked.text;
    }
  }
  return { scene, bindings };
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
