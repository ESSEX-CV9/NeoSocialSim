import type { NpcStateStore } from '../state/npc-state-store.js';
import type { HumanPostCandidate } from './story-runner.js';

/**
 * 真人帖升格队列（#10，设计 design.md「拟真性防护」+ m5-gm-director.md §9）：
 * 观察器（aura-watcher）对过了机械前置闸的真人帖入队；自动导演（gm-director）在能唤醒时弹队列，
 * 交剧情 agent 判要不要升格成话题。走 world_kv 单值（数组 JSON），跨重启留存、成功消费后清空。
 * 队列只是"待导演过目"，导演仍可判"不值得"——升格是罕见事件。
 */
const KV_PROMOTION_QUEUE = 'aura.promotionQueue';
/** 队列封顶：真人玩家少，短时间大量候选多是同一波，留最近的即可。 */
const QUEUE_CAP = 8;

export function readPromotionQueue(store: NpcStateStore): HumanPostCandidate[] {
  const raw = store.getWorldKv(KV_PROMOTION_QUEUE);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as HumanPostCandidate[]).filter((c) => typeof c?.postId === 'string') : [];
  } catch {
    return [];
  }
}

/** 入队一条候选（同 postId 去重——同一帖多轮观察只留一条，用最新数值）。 */
export function enqueuePromotion(store: NpcStateStore, cand: HumanPostCandidate): void {
  const rows = readPromotionQueue(store).filter((c) => c.postId !== cand.postId);
  rows.push(cand);
  store.setWorldKv(KV_PROMOTION_QUEUE, JSON.stringify(rows.slice(-QUEUE_CAP)));
}

export function clearPromotionQueue(store: NpcStateStore): void {
  store.setWorldKv(KV_PROMOTION_QUEUE, '[]');
}
