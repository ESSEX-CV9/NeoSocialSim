/**
 * 【node-only】agent 旋钮的读写（系统提示词 / 模型 / 最大步数），存 sim-lab/agent-config.json。
 * 设置面板经 /lab-api/agent/config 读写这里。无文件时返回内置默认。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AgentConfig } from '../agent-protocol';

// sim-lab/src/server → 上两级 = sim-lab 根。
const CONFIG_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../agent-config.json');

// 设计决定（用户定 2026-06-23）：身份 / 人设 / 心情【默认注入】系统提示词（占位符 {name}/{persona}/{mood}/{factions}，
// host 用人设拼装器填充——见 agent-host.ts）。read_self 工具仅作【备用、以防万一】保留，通常无需调用（见 agent-tools.ts 备注）。
const DEFAULT_SYSTEM_PROMPT = `你是中文社交平台（类似微博 / X）上的一个真实用户：{name}。
你的人设：{persona}
你此刻的状态：{mood}
你关注的圈子：{factions}。

你正在像真人一样刷平台。请：
1. 用工具了解情况——browse_timeline 看最近大家在聊什么；需要时用 get_thread 看某条帖下面的讨论、read_npc_profile 看某个人是谁。
2. 再决定做一件事：以你的身份发一条顶层帖（create_post），或回复一条你真有话想说的帖（reply_to_post），或给你认同的帖点赞（like_post）。

要求：
- 说话符合你的人设、口语化、像真人随手发的，别浮夸、别堆梗、别写小作文。
- 发帖 / 回复内容要完整、是个能让人接话的话题。
- 想清楚再动手，动作不超过一两个；做完简单说一句你做了什么就结束，不要反复刷。

（你的身份/人设/心情上面已给出，通常无需调用 read_self；它仅作备用，想回顾时再调。）`;

const DEFAULTS: AgentConfig = {
  provider: 'deepseek',
  baseUrl: '',
  model: '',
  systemPrompt: DEFAULT_SYSTEM_PROMPT,
  maxSteps: 10,
};

export function loadAgentConfig(): AgentConfig {
  if (!existsSync(CONFIG_PATH)) return { ...DEFAULTS };
  try {
    const raw = JSON.parse(readFileSync(CONFIG_PATH, 'utf-8').replace(/^﻿/, '')) as Partial<AgentConfig>;
    return {
      provider: raw.provider ?? DEFAULTS.provider,
      baseUrl: raw.baseUrl ?? DEFAULTS.baseUrl,
      model: raw.model ?? DEFAULTS.model,
      systemPrompt: raw.systemPrompt ?? DEFAULTS.systemPrompt,
      maxSteps: raw.maxSteps ?? DEFAULTS.maxSteps,
    };
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveAgentConfig(input: Partial<AgentConfig>): AgentConfig {
  const cur = loadAgentConfig();
  const next: AgentConfig = {
    provider: input.provider ?? cur.provider,
    baseUrl: input.baseUrl ?? cur.baseUrl,
    model: input.model ?? cur.model,
    systemPrompt: input.systemPrompt ?? cur.systemPrompt,
    maxSteps: input.maxSteps ?? cur.maxSteps,
  };
  writeFileSync(CONFIG_PATH, JSON.stringify(next, null, 2), 'utf-8');
  return next;
}
