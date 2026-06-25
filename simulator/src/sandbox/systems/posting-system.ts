import { assembleFrom, bindPoolToTopic, GENRES, pickGenre, pickTopic, selectPool } from '../content.js';
import { pickMetaSnarkScene } from './topic-system.js';
import { usesLlmContent } from './activity-system.js';
import { bufferKey } from '../content-buffer.js';
import type { ContentSpec } from '../agent-protocol.js';
import type { NpcRuntime } from '../types.js';
import type { World } from '../backend.js';

/**
 * PostingSystem：发顶层帖（standalone）。按人设 factions/poolAffinities 选 standalone 池组装。
 * 返回 true=发了/已排期、false=无可用池等跳过。
 * **half_llm**：状态机决定话题/体裁，但**先不建帖**——入队等 LLM 文本回来由 commit 建帖（失败用确定性兜底=degrade）。
 */
export function composeTopPost(
  world: World,
  npc: NpcRuntime,
  rng: () => number,
  log: (m: string) => void,
): boolean {
  // half_llm 已有待生成内容在跑 → 跳过本次，避免堆积（一次一条）。
  if (usesLlmContent(npc) && npc.agentBusy) return false;

  // 元吐槽（确定性，所有模式即时发——对刷屏的元抱怨，不值得单独 LLM 生成）。不挂 scene。
  const snarkScene = pickMetaSnarkScene(npc, rng);
  if (snarkScene) {
    const snarkPool = selectPool(world, npc, 'standalone', '元吐槽', rng);
    if (snarkPool) {
      const content = assembleFrom(
        world,
        npc,
        bindPoolToTopic(snarkPool, { scene: snarkScene, bindings: { 话题: snarkScene } }),
        rng,
      );
      if (content) {
        const post = world.addPost({
          authorId: npc.profile.userId,
          text: content.text,
          shape: 'standalone',
          createdAt: world.simTime,
          rootId: '',
          mode: '元吐槽',
          trace: { poolId: content.poolId, grammar: content.grammar, source: 'pool' },
        });
        post.rootId = post.id;
        npc.lastPostAt = world.simTime;
        log(`📝 ${npc.displayName} 吐槽刷屏：「${post.text}」`);
        return true;
      }
    }
  }

  const pool = selectPool(world, npc, 'standalone', undefined, rng);
  if (!pool) return false;

  // pure_sim 氛围号：场景池先掏 LLM 成品缓冲池（即时发）。half_llm 不吃缓冲、走下面现场生成。
  const poolScene = pool.dimensions['作品'];
  const poolMode = pool.dimensions['模式'];
  if (poolScene && !usesLlmContent(npc)) {
    const llmText = world.buffer.draw(bufferKey(poolScene, poolMode));
    if (llmText) {
      const post = world.addPost({
        authorId: npc.profile.userId,
        text: llmText,
        shape: 'standalone',
        createdAt: world.simTime,
        rootId: '',
        scene: poolScene,
        ...(poolMode !== undefined ? { mode: poolMode } : {}),
        topic: { scene: poolScene, bindings: {} },
        trace: { poolId: pool.id, grammar: 'llm', source: 'llm' },
      });
      post.rootId = post.id;
      npc.lastPostAt = world.simTime;
      log(`✨ ${npc.displayName} 发帖(LLM)：「${post.text}」`);
      return true;
    }
  }

  // 状态机决定话题 + 体裁；确定性组装出文本（pure_sim 直接用；half_llm 仅作 LLM 失败时的兜底）。
  const topic = pickTopic(pool, rng);
  const genre = pickGenre(npc, rng);
  const bound = bindPoolToTopic(pool, topic);
  const frags = { ...(bound.fragments ?? {}) };
  for (const g of GENRES) if (g !== genre) frags[`段落-${g}`] = []; // 其余体裁置空→只用所选体裁
  const content = assembleFrom(world, npc, { ...bound, fragments: frags }, rng);
  if (!content) return false;

  // 建帖闭包：拿到文本（LLM 文本；null=LLM 失败→用确定性兜底）时才真正建帖。
  const llm = usesLlmContent(npc);
  const commit = (text: string | null) => {
    const finalText = text ?? content.text;
    const post = world.addPost({
      authorId: npc.profile.userId,
      text: finalText,
      shape: 'standalone',
      createdAt: world.simTime,
      rootId: '',
      ...(content.scene !== undefined ? { scene: content.scene } : {}),
      ...(content.mode !== undefined ? { mode: content.mode } : {}),
      ...(topic ? { topic } : {}),
      trace: { poolId: content.poolId, grammar: text ? 'agent' : content.grammar, source: llm ? 'llm' : 'pool' },
    });
    post.rootId = post.id;
    if (llm) npc.agentBusy = false;
    log(`📝 ${npc.displayName} 发帖：「${finalText}」`);
  };

  npc.lastPostAt = world.simTime; // 决定即占发帖冷却（待生成期间不再触发）

  if (llm) {
    npc.agentBusy = true;
    const spec: ContentSpec = {
      kind: 'post',
      genre,
      topicHints: topic ? Object.values(topic.bindings) : [],
      ...(content.scene !== undefined ? { scene: content.scene } : {}),
    };
    world.contentQueue.push({ npcId: npc.profile.userId, spec, commit });
    log(`📝 ${npc.displayName} 准备发帖（${content.scene ?? '日常'}·${genre}，LLM 生成中…）`);
    return true;
  }
  commit(null);
  return true;
}
