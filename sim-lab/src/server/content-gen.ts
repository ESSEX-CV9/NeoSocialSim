/**
 * 【node-only】半 LLM 内容生成：状态机已决定动作（发什么形态/回哪条/什么 intent），这里只把那条内容文本写出来。
 * 单次 LLM 调用（非 agentic 循环——引擎已给足上下文，不必让 LLM 自己浏览决策）。人设/心情按 handle 解析成话术注入。
 * 失败/无配置返回 null（调用方降级回确定性兜底文本）。
 */
import { getLlm } from '../engine/llm';
import { describeMood, describePersona } from './persona-prompt';
import type { ContentRequest } from '../agent-protocol';

const GENRE_INSTR: Record<string, string> = {
  分享: '分享你的体验或近况',
  吐槽: '吐槽两句',
  测评: '给个简短的真实测评',
  观点: '说说你的看法',
  求讨论: '抛个问题、求大家讨论',
};

const INTENT_INSTR: Record<string, string> = {
  attack: '挑刺、反驳',
  mock: '阴阳怪气地损一句（但不脏话、不人身攻击）',
  support: '附和、赞同',
  earnest: '正常地补充讨论',
};

function clean(text: string): string {
  const line = text.split(/\r?\n/).map((s) => s.trim()).find((s) => s.length > 0) ?? '';
  return line.replace(/^[「『“"']+/, '').replace(/[」』”"']+$/, '').trim();
}

export async function generateContent(req: ContentRequest): Promise<string | null> {
  const llm = await getLlm();
  if (!llm) return null;
  const persona = describePersona(req.actor.handle, req.actor.alignment, req.actor.traits);
  const mood = describeMood(req.actor.handle, req.actor.mood);
  const system =
    `你是中文社交平台上的真实用户。你的人设：${persona || '普通用户'}。当前状态：${mood || '状态平平'}。` +
    `像真人随手发的：口语、可少量网络黑话，但别浮夸、别堆梗、别写小作文。只输出内容本身，不要引号、不要解释、不要前后缀。`;

  let user: string;
  if (req.spec.kind === 'post') {
    const g = GENRE_INSTR[req.spec.genre] ?? '发条帖';
    const hint = req.spec.topicHints.length ? `可以围绕这些聊：${req.spec.topicHints.join('、')}。` : '';
    user = `请以你的身份发一条关于「${req.spec.scene ?? '日常'}」的顶层帖，${g}。${hint}一两句话，完整、是个能让人接话的话题。`;
  } else {
    const i = INTENT_INSTR[req.spec.intent] ?? '回复';
    user = `有人发了这条帖：「${req.parentText ?? ''}」。请以你的身份${i}地回复它，一两句话，贴着对方在说的内容、别跑题。`;
  }

  try {
    const res = await llm.provider.chat({
      system,
      messages: [{ role: 'user', content: user }],
      maxTokens: 512,
      model: llm.model,
    });
    const text = res.content.filter((b) => b.type === 'text').map((b) => (b as { text: string }).text).join('\n');
    return clean(text) || null;
  } catch (err) {
    console.warn(`[content-gen] 失败：${(err as Error).message}`);
    return null;
  }
}
