import path from 'node:path';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { parse } from 'yaml';
import type { PlayerFactVisibility, PlayerProfile } from '@socialsim/shared';
import { logger } from '../logger.js';

/**
 * 真人玩家档案读取（data/worlds/<id>/players/<handle>/profile.yaml，设计 docs/m5-player-presence.md §2）。
 * 纯资料源：剧情 agent 全读；NPC 侧经 CA 按层级筛。缺文件/坏文件 = 无档（世界只凭他的公开言行认识他）。
 * handle 归一化小写；facts 只保留合法层级的条目。
 */

const VALID_VIS: readonly PlayerFactVisibility[] = ['common', 'insider', 'private'];

function sanitize(raw: unknown): PlayerProfile | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const out: PlayerProfile = {};
  if (typeof r.name === 'string' && r.name.trim()) out.name = r.name.trim();
  if (typeof r.persona === 'string' && r.persona.trim()) out.persona = r.persona.trim();
  if (Array.isArray(r.facts)) {
    const facts = r.facts
      .map((f) => f as { text?: unknown; visibility?: unknown })
      .filter((f) => typeof f.text === 'string' && (f.text as string).trim() && VALID_VIS.includes(f.visibility as PlayerFactVisibility))
      .map((f) => ({ text: (f.text as string).trim(), visibility: f.visibility as PlayerFactVisibility }));
    if (facts.length) out.facts = facts;
  }
  return out.name || out.persona || out.facts ? out : null;
}

function profilePath(dataDir: string, worldId: string, handle: string): string {
  return path.join(dataDir, 'worlds', worldId, 'players', handle.toLowerCase().replace(/^@/, ''), 'profile.yaml');
}

/** 读一个真人玩家的档案；无档/坏档返回 null。 */
export function readPlayerProfile(dataDir: string, worldId: string, handle: string): PlayerProfile | null {
  const file = profilePath(dataDir, worldId, handle);
  if (!existsSync(file)) return null;
  try {
    return sanitize(parse(readFileSync(file, 'utf-8').replace(/^﻿/, '')));
  } catch (err) {
    logger.warn(`玩家档案读取失败（按无档处理）${file}: ${String(err)}`);
    return null;
  }
}

/**
 * 装配 CA 的「对方档案材料」入参（CaBriefing.counterpartDossier 同形态；无档返回 undefined）。
 * name 优先档案声明、次账号昵称。三个 CA 调用方（RP 回合/半 LLM 实时/私聊回合）共用。
 */
export function dossierFor(
  dataDir: string,
  worldId: string,
  handle: string,
  displayName?: string,
): { handle: string; name?: string; persona?: string; facts?: { text: string; visibility: PlayerFactVisibility }[] } | undefined {
  const p = readPlayerProfile(dataDir, worldId, handle);
  if (!p) return undefined;
  const name = p.name ?? displayName;
  return {
    handle: handle.replace(/^@/, '').toLowerCase(),
    ...(name ? { name } : {}),
    ...(p.persona ? { persona: p.persona } : {}),
    ...(p.facts ? { facts: p.facts } : {}),
  };
}

/** 列全体真人玩家档案（story 简报用——导演全知）。 */
export function listPlayerProfiles(dataDir: string, worldId: string): { handle: string; profile: PlayerProfile }[] {
  const dir = path.join(dataDir, 'worlds', worldId, 'players');
  if (!existsSync(dir)) return [];
  const out: { handle: string; profile: PlayerProfile }[] = [];
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const profile = readPlayerProfile(dataDir, worldId, entry.name);
      if (profile) out.push({ handle: entry.name.toLowerCase(), profile });
    }
  } catch (err) {
    logger.warn(`玩家档案目录枚举失败：${String(err)}`);
  }
  return out;
}
