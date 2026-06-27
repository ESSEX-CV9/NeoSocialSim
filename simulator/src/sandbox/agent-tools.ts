/**
 * 沙盒 agent 工具集：操作"由快照搭起来的世界视图"，对齐真栈（simulator/src/llm/tools.ts）的工具名。
 * 实现 simulator 的 `ToolExecutor` 接口，可直接喂给真 `AgentRuntime`（execute 第三参 ctx 沙盒不用、忽略）。
 * 读工具从快照读；写工具累积成 actions（runner 跑完 agent 回合后由 agent-bridge.applyAgentTurn 应用回 World）。
 * 移植自 sim-lab/src/server/agent-tools.ts。
 */
import type { ToolExecutor } from '../llm/tools.js';
import { SANDBOX_TOOL_DEFS } from '../llm/tool-defs.js';
import type { AgentSnapshot, AgentSnapshotPost, AgentAction } from './agent-protocol.js';
import type { PersonaPromptService } from './persona-prompt.js';

export interface SandboxToolExecutor extends ToolExecutor {
  /** agent 跑完后累积的写动作，交 applyAgentTurn 应用到真 World。 */
  readonly actions: AgentAction[];
}

export function createSandboxAgentTools(snap: AgentSnapshot, persona: PersonaPromptService): SandboxToolExecutor {
  const actions: AgentAction[] = [];
  const posts: AgentSnapshotPost[] = [...snap.posts]; // 工作副本（最新在前），写工具会往里塞
  const npcById = new Map(snap.npcs.map((n) => [n.userId, n]));
  let synthSeq = 0;

  // 工具定义取自协议层 tool-defs.ts（与活后端共享同一份定义源）；本后端只实现下面的 execute。
  const definitions = SANDBOX_TOOL_DEFS;

  function brief(p: AgentSnapshotPost) {
    return { id: p.id, authorId: p.authorId, author: p.authorName, text: p.text, scene: p.scene, likes: p.likeCount, replies: p.replyCount, rootId: p.rootId };
  }

  async function execute(name: string, input: Record<string, unknown>): Promise<string> {
    switch (name) {
      case 'read_self': {
        const a = snap.acting;
        // 给 LLM 的是"怎么演"的话术，不是裸数字（数字只给引擎）。
        return JSON.stringify({
          name: a.displayName,
          factions: a.factions,
          interests: a.interests,
          persona: persona.describePersona(a.handle, a.alignment, a.traits),
          mood: persona.describeMood(a.handle, a.mood),
          recentOwnPosts: a.recentOwnPosts,
        });
      }
      case 'browse_timeline': {
        const limit = typeof input.limit === 'number' ? input.limit : 12;
        return JSON.stringify(posts.slice(0, limit).map(brief));
      }
      case 'get_thread': {
        const root = String(input.rootId ?? '');
        return JSON.stringify(posts.filter((p) => p.rootId === root).map(brief));
      }
      case 'read_npc_profile': {
        const n = npcById.get(Number(input.userId));
        if (!n) return JSON.stringify({ error: '未找到该用户' });
        return JSON.stringify({ userId: n.userId, name: n.displayName, factions: n.factions, interests: n.interests, persona: persona.describePersona(n.handle, n.alignment, n.traits) });
      }
      case 'create_post': {
        const text = String(input.content ?? '').trim();
        if (!text) return JSON.stringify({ error: 'content 不能为空' });
        const scene = input.scene ? String(input.scene) : undefined;
        actions.push(scene ? { type: 'post', text, scene } : { type: 'post', text });
        const id = `agent_new_${++synthSeq}`;
        posts.unshift({ id, authorId: snap.acting.userId, authorName: snap.acting.displayName, text, rootId: id, likeCount: 0, replyCount: 0, ...(scene ? { scene } : {}) });
        return JSON.stringify({ success: true, postId: id });
      }
      case 'reply_to_post': {
        const toId = String(input.postId ?? '');
        const text = String(input.content ?? '').trim();
        const parent = posts.find((p) => p.id === toId);
        if (!parent) return JSON.stringify({ error: '未找到该帖' });
        if (!text) return JSON.stringify({ error: 'content 不能为空' });
        actions.push({ type: 'reply', toPostId: toId, text });
        const id = `agent_new_${++synthSeq}`;
        posts.unshift({ id, authorId: snap.acting.userId, authorName: snap.acting.displayName, text, rootId: parent.rootId, replyToId: toId, likeCount: 0, replyCount: 0, ...(parent.scene ? { scene: parent.scene } : {}) });
        return JSON.stringify({ success: true, postId: id });
      }
      case 'like_post': {
        const pid = String(input.postId ?? '');
        const p = posts.find((x) => x.id === pid);
        if (!p) return JSON.stringify({ error: '未找到该帖' });
        actions.push({ type: 'like', postId: pid });
        return JSON.stringify({ success: true });
      }
      case 'search_media':
        return JSON.stringify({ note: '沙盒暂未接入媒体搜索，发纯文本即可' });
      default:
        return JSON.stringify({ error: `未知工具 ${name}` });
    }
  }

  return { definitions, execute, actions };
}
