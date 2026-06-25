/**
 * agent 与内存 World 的桥接（纯函数、引擎侧、无 fetch）：
 *  - buildSnapshot：从 World 为某行动者搭一份 agent 运行快照（供 pure_llm 的 agentic 循环读）。
 *  - applyActions：把 agent 返回的写动作应用回 World。
 *  - applyAgentTurn：applyActions + 回合结束的引擎记账（耗精力/清无聊/记发帖时间/解除 busy）。
 *  - buildContentRequest：为 half_llm 的待生成动作搭内容生成请求。
 * 移植自 sim-lab/src/engine/agent-bridge.ts。LLM 实际调用在 runner（Wave 2）。
 */
import type { World } from './backend.js';
import type { NpcRuntime } from './types.js';
import { energyCosts, resetBoredom, spendEnergy } from './systems/mood-system.js';
import type { AgentSnapshot, AgentSnapshotNpc, AgentAction, ContentRequest, ContentSpec } from './agent-protocol.js';

const SNAPSHOT_POSTS = 30;
const RECENT_OWN = 5;

function npcView(n: NpcRuntime): AgentSnapshotNpc {
  return {
    userId: n.profile.userId,
    handle: n.profile.handle,
    displayName: n.displayName,
    alignment: { lawfulness: n.profile.alignment.lawfulness, morality: n.profile.alignment.morality },
    factions: n.profile.factions,
    interests: n.profile.interests,
    archetype: n.archetype,
    traits: { combativeness: n.persona.combativeness, slangDensity: n.persona.slangDensity, egoSize: n.persona.egoSize },
  };
}

/** 从 World 为某行动者搭一份 agent 运行快照。 */
export function buildSnapshot(world: World, actingId: number): AgentSnapshot | null {
  const acting = world.npcById(actingId);
  if (!acting) return null;
  const nameOf = (id: number) => world.npcById(id)?.displayName ?? `#${id}`;
  return {
    acting: {
      ...npcView(acting),
      mood: {
        energy: acting.mood.energy,
        valence: acting.mood.valence,
        volatility: acting.mood.volatility,
        boredom: acting.mood.boredom,
        confidence: acting.mood.confidence,
      },
      recentOwnPosts: world.posts.filter((p) => p.authorId === actingId).slice(-RECENT_OWN).map((p) => p.text),
    },
    npcs: world.npcs.map(npcView),
    posts: world.recentPosts(SNAPSHOT_POSTS).map((p) => ({
      id: p.id,
      authorId: p.authorId,
      authorName: nameOf(p.authorId),
      text: p.text,
      rootId: p.rootId,
      likeCount: p.likedBy.size,
      replyCount: p.replyIds.length,
      ...(p.scene !== undefined ? { scene: p.scene } : {}),
      ...(p.mode !== undefined ? { mode: p.mode } : {}),
      ...(p.replyToId !== undefined ? { replyToId: p.replyToId } : {}),
    })),
  };
}

/** 把 agent 的写动作应用回 World。返回应用了几条（跳过找不到目标的）。 */
export function applyActions(world: World, actingId: number, actions: AgentAction[]): number {
  let applied = 0;
  for (const act of actions) {
    if (act.type === 'post') {
      const post = world.addPost({
        authorId: actingId,
        text: act.text,
        shape: 'standalone',
        createdAt: world.simTime,
        rootId: '',
        ...(act.scene !== undefined ? { scene: act.scene, topic: { scene: act.scene, bindings: {} } } : {}),
        trace: { poolId: 'agent', grammar: 'agent', source: 'llm' },
      });
      post.rootId = post.id;
      applied++;
    } else if (act.type === 'reply') {
      const parent = world.postById(act.toPostId);
      if (!parent) continue; // 目标可能是 agent 本轮新建的合成帖，找不到就跳过
      world.addPost({
        authorId: actingId,
        text: act.text,
        shape: 'reply',
        createdAt: world.simTime,
        replyToId: parent.id,
        rootId: parent.rootId,
        sentiment: 'neutral',
        ...(parent.scene !== undefined ? { scene: parent.scene, topic: { scene: parent.scene, bindings: {} } } : {}),
        trace: { poolId: 'agent', grammar: 'agent', source: 'llm' },
      });
      applied++;
    } else if (act.type === 'like') {
      const p = world.postById(act.postId);
      if (!p) continue;
      p.likedBy.add(actingId);
      applied++;
    }
  }
  return applied;
}

/**
 * 完成一个 agent 回合：应用动作 + 引擎记账。供自动回合（FSM 入队后 runner 兑现）用。
 * 发了帖/回复就耗精力、清无聊、记发帖时间；无论如何解除 busy。
 */
export function applyAgentTurn(world: World, actingId: number, actions: AgentAction[]): number {
  const applied = applyActions(world, actingId, actions);
  const npc = world.npcById(actingId);
  if (npc) {
    const posted = actions.some((a) => a.type === 'post' || a.type === 'reply');
    if (posted) {
      spendEnergy(npc, energyCosts().compose);
      resetBoredom(npc);
      npc.lastPostAt = world.simTime;
    }
    npc.agentBusy = false;
  }
  return applied;
}

/** 为一个待生成内容动作（half_llm）搭内容生成请求：作者数值 + 动作规格 + （回复时）被回帖正文。 */
export function buildContentRequest(world: World, npcId: number, spec: ContentSpec): ContentRequest | null {
  const a = world.npcById(npcId);
  if (!a) return null;
  return {
    actor: {
      handle: a.profile.handle,
      alignment: { lawfulness: a.profile.alignment.lawfulness, morality: a.profile.alignment.morality },
      traits: { combativeness: a.persona.combativeness, slangDensity: a.persona.slangDensity, egoSize: a.persona.egoSize },
      mood: {
        energy: a.mood.energy,
        valence: a.mood.valence,
        volatility: a.mood.volatility,
        boredom: a.mood.boredom,
        confidence: a.mood.confidence,
      },
    },
    spec,
    ...(spec.kind === 'reply' ? { parentText: world.postById(spec.targetPostId)?.text ?? '' } : {}),
  };
}
