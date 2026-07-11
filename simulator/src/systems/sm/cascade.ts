import type { TuningService } from '../../tuning/tuning-service.js';
import type { NpcStateStore, NewCascadeReaction } from '../../state/npc-state-store.js';
import type { TopicRegistry } from './topic-registry.js';
import type { WorldRuntime } from './world-runtime.js';
import { classifyTier, type AttentionTier } from './attention.js';
import { clamp, req } from './util.js';

/**
 * 推送式级联的入队端（设计 m5-content-production.md §5）：一条顶层帖发出（或被真人升档）时，
 * 按它的注意力档位往 cascade_reaction 队列排若干条「延迟反应」，引擎每 tick 到点点火（见 cascade-scheduler）。
 * 这里只排队、不派活——派谁/领什么在点火时晚绑定。
 */

/** 顶层帖判档：话题热度取「注册话题热度（world.db topics.heat/长青默认）优先、否则该场景当前热度」。 */
export function resolveTopPostTier(opts: {
  drivingMode: string;
  topicName?: string;
  scene?: string;
  packaged?: boolean;
  humanUpTiered?: boolean;
  topics?: TopicRegistry;
  runtime: WorldRuntime;
  tuning: TuningService;
}): AttentionTier {
  const regHeat = opts.topicName ? opts.topics?.get(opts.topicName)?.heat : undefined;
  const sceneHeat = opts.scene ? opts.runtime.sceneHeatOf(opts.scene) : 0;
  const topicHeat = regHeat ?? clamp(sceneHeat, 0, 1);
  return classifyTier(
    {
      drivingMode: opts.drivingMode,
      topicHeat,
      ...(opts.packaged ? { packaged: true } : {}),
      ...(opts.humanUpTiered ? { humanUpTiered: true } : {}),
    },
    opts.tuning,
  );
}

/**
 * 按档位给一条顶层帖排一批延迟反应。countRange/firstDelay/gap 可覆盖（真人升档用更短延迟与专属条数）。
 * 返回实际入队条数（0 = 冷帖不排，「0 就是 0」）。
 */
export function scheduleCascadeForPost(opts: {
  store: NpcStateStore;
  tuning: TuningService;
  rng: () => number;
  simNow: number;
  tier: AttentionTier;
  rootPostId: string;
  topic?: string;
  language?: string;
  countRange?: [number, number];
  firstDelay?: { min: number; max: number };
  gap?: { min: number; max: number };
  /** 光环通用反应（真人无话题帖，aura-watcher）：无话题、点火时挑任一底噪号发通用模板回复。 */
  generic?: boolean;
}): number {
  const { store, tuning, rng, simNow, tier, rootPostId } = opts;
  const byTier = req<Record<string, [number, number]>>(tuning, 'cascade.reactionsByTier');
  const countRange = opts.countRange ?? byTier[tier] ?? [0, 0];
  const n = sampleInt(countRange, rng);
  if (n <= 0) return 0;

  const first = opts.firstDelay ?? req<{ min: number; max: number }>(tuning, 'cascade.firstDelaySimMin');
  const gap = opts.gap ?? req<{ min: number; max: number }>(tuning, 'cascade.delaySimMin');
  // 低档只用模板（通用与话题反应同律）；mid/high 的通用位可派半 LLM 看着父帖实时写
  // （m5-player-presence.md §1.3——温和/主角光环下的真人无话题帖也配得上正经回复）。
  const poolOnly = tier === 'low' && req<boolean>(tuning, 'cascade.lowTierPoolOnly');

  const rows: NewCascadeReaction[] = [];
  let at = simNow + sampleGapMs(first, rng);
  for (let i = 0; i < n; i++) {
    rows.push({
      rootPostId,
      parentPostId: rootPostId,
      ...(opts.topic ? { topic: opts.topic } : {}),
      tier,
      depth: 0,
      poolOnly,
      nextAtSim: Math.round(at),
      ...(opts.language ? { language: opts.language } : {}),
      ...(opts.generic ? { generic: true } : {}),
    });
    at += sampleGapMs(gap, rng);
  }
  store.enqueueCascadeReactions(rows);
  return n;
}

/**
 * 一条反应发出后，按概率、逐层衰减地再往下追一条楼中楼（深度受限、够深起只用模板）。
 * 点火路径与现写批提交路径共用（单点）。
 */
export function maybeBranchReaction(
  store: NpcStateStore,
  tuning: TuningService,
  rng: () => number,
  r: { rootPostId: string; topic?: string; tier: AttentionTier; depth: number; poolOnly: boolean; language?: string },
  newReplyId: string,
  simNow: number,
): void {
  const maxDepth = req<number>(tuning, 'cascade.maxDepth');
  if (r.depth >= maxDepth) return;
  const branchProb = req<number>(tuning, 'cascade.branchProb');
  const branchDecay = req<number>(tuning, 'cascade.branchDecay');
  if (rng() >= branchProb * Math.pow(branchDecay, r.depth)) return;
  const childDepth = r.depth + 1;
  const deepPoolOnly = childDepth >= req<number>(tuning, 'cascade.deepPoolOnlyDepth');
  const gap = req<{ min: number; max: number }>(tuning, 'cascade.delaySimMin');
  const at = simNow + (gap.min + rng() * Math.max(0, gap.max - gap.min)) * 60_000;
  store.enqueueCascadeReactions([
    {
      rootPostId: r.rootPostId,
      parentPostId: newReplyId,
      ...(r.topic ? { topic: r.topic } : {}),
      tier: r.tier,
      depth: childDepth,
      poolOnly: r.poolOnly || deepPoolOnly,
      nextAtSim: Math.round(at),
      ...(r.language ? { language: r.language } : {}),
    },
  ]);
}

/** 从 [min,max] 采一个整数（含两端）。 */
function sampleInt(range: [number, number], rng: () => number): number {
  const [min, max] = range;
  return Math.floor(min + rng() * (Math.max(min, max) - min + 1));
}

/** 从 {min,max} 模拟分钟采一个错峰量，返回模拟毫秒。 */
function sampleGapMs(gap: { min: number; max: number }, rng: () => number): number {
  return (gap.min + rng() * Math.max(0, gap.max - gap.min)) * 60_000;
}
