/**
 * 沙盒 agent 工具集：操作"由快照搭起来的世界视图"，对齐真栈（simulator/src/llm/tools.ts）的工具名。
 * 实现 simulator 的 `ToolExecutor` 接口，可直接喂给真 `AgentRuntime`（execute 第三参 ctx 沙盒不用、忽略）。
 * 读工具从快照读；写工具累积成 actions（runner 跑完 agent 回合后由 agent-bridge.applyAgentTurn 应用回 World）。
 * 移植自 sim-lab/src/server/agent-tools.ts。
 */
import type { ToolDefinition } from '../llm/types.js';
import type { ToolExecutor } from '../llm/tools.js';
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

  const definitions: ToolDefinition[] = [
    // 身份/人设/心情默认注入系统提示词，read_self 仅作备用（通常无需调用）。
    {
      name: 'read_self',
      description: '（备用）回顾你自己的身份/人设/当前心情/最近发过的帖。你的身份通常已在系统提示词里给出，一般无需调用此工具。',
      input_schema: { type: 'object', properties: {} },
    },
    {
      name: 'browse_timeline',
      description: '浏览最近的全站帖子（最新在前），看看大家在聊什么。',
      input_schema: { type: 'object', properties: { limit: { type: 'number', description: '取多少条，默认 12' } } },
    },
    {
      name: 'get_thread',
      description: '看某条帖所在讨论串下的全部帖子（按串根 id）。',
      input_schema: { type: 'object', properties: { rootId: { type: 'string' } }, required: ['rootId'] },
    },
    {
      name: 'read_npc_profile',
      description: '按 userId 看另一个用户是谁（昵称、关注圈子、立场）。',
      input_schema: { type: 'object', properties: { userId: { type: 'number' } }, required: ['userId'] },
    },
    {
      name: 'create_post',
      description: '以你的身份发一条顶层帖。scene 选填，是这条帖聊的圈子（如你关注的某个领域）。',
      input_schema: {
        type: 'object',
        properties: { content: { type: 'string', description: '帖子正文' }, scene: { type: 'string', description: '聊的圈子（选填）' } },
        required: ['content'],
      },
    },
    {
      name: 'reply_to_post',
      description: '回复某条帖（postId 取自 browse_timeline / get_thread）。',
      input_schema: { type: 'object', properties: { postId: { type: 'string' }, content: { type: 'string' } }, required: ['postId', 'content'] },
    },
    {
      name: 'like_post',
      description: '给某条帖点赞。',
      input_schema: { type: 'object', properties: { postId: { type: 'string' } }, required: ['postId'] },
    },
    {
      name: 'search_media',
      description: '搜图（沙盒暂未接入，调用会提示发纯文本即可）。',
      input_schema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
    },
  ];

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
