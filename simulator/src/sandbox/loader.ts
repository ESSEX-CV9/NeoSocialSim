import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { POOL_DIM_SHAPE, type NpcProfile, type Pool, type PostingArchetype } from '@socialsim/shared';
import type { TuningService } from '../tuning/tuning-service.js';
import { derivePersona } from '../ecs/derive-npc.js';
import { initMood } from './systems/mood-system.js';
import { get } from './tuning.js';
import { hashSeed } from './util.js';
import { seededRng } from '../content-pool/assembler.js';
import { setRivals } from './rivals.js';
import type { NpcRuntime } from './types.js';

/**
 * 沙盒 NPC 加载器：从活动世界文件夹直读 `npc-profiles.json` 构建被驱动 NPC（替代 sim-lab 写死的 CAST），
 * 读 `rivals.json` 注入派系对立表。性格细项经 simulator 的 `derivePersona`（读顶层 alignment.derive）派生，
 * 初始 mood / 档位 / 粉丝由 persona + tuning 派生。**只读文件、不连社交站**（沙盒独立于 server 运转）。
 *
 * 起始态：fresh = 空世界从零；seed = 从世界现有内容播种（阶段 3.5，先留参数）。
 */

/** 起始态模式：fresh 空世界 / seed 从世界现有内容播种（seed 待阶段 3.5 实现）。 */
export type SandboxStartMode = 'fresh' | 'seed';

interface NpcProfilesFile {
  profiles: NpcProfile[];
}

function readJsonFile<T>(filePath: string): T | null {
  if (!existsSync(filePath)) return null;
  try {
    const raw = readFileSync(filePath, 'utf-8').replace(/^﻿/, '');
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

/** 档位默认粉丝数：在该档位区间内按 handle 确定性取一个（沙盒 what-if，真实模式改取 world.db 关注数）。 */
function defaultFollowers(archetype: PostingArchetype, handle: string): number {
  const ranges = get<Record<string, [number, number]>>('counts.followerDefaults');
  const [min, max] = ranges[archetype] ?? ranges.regular!;
  const r = seededRng(hashSeed(`${handle}#followers`))();
  return Math.round(min + r * (max - min));
}

/** 从活动世界 npc-profiles.json + rivals.json 构建被驱动 NPC 运行时态。需先 setSandboxTuning(tuning)。 */
export function loadSandboxNpcs(dataDir: string, worldId: string, tuning: TuningService): NpcRuntime[] {
  const worldDir = path.join(dataDir, 'worlds', worldId);

  // 派系对立表（世界数据）：缺省空表（无基于对立阵营的敌意升级）。
  const rivals = readJsonFile<Record<string, string[]>>(path.join(worldDir, 'rivals.json'));
  setRivals(rivals);

  const file = readJsonFile<NpcProfilesFile>(path.join(worldDir, 'npc-profiles.json'));
  const profiles = file?.profiles ?? [];
  const startSimMs = get<number>('clock.startSimMs');

  return profiles.map((profile) => {
    const persona = derivePersona(profile, tuning);
    const archetype: PostingArchetype = profile.postingArchetype ?? 'regular';
    const npc: NpcRuntime = {
      profile,
      // displayName 暂用 handle（sandbox 独立于 world.db；真实显示名属账号身份层，seed 模式可补）。
      displayName: profile.handle,
      persona,
      archetype,
      followers: defaultFollowers(archetype, profile.handle),
      mood: initMood(persona),
      relationships: new Map(),
      memory: [],
      sceneSeen: new Map(),
      activity: { state: 'Offline', enteredAt: startSimMs },
      attention: null,
      lastPostAt: Number.NEGATIVE_INFINITY,
      lastBeefEndAt: Number.NEGATIVE_INFINITY,
      seen: new Set(),
      agentBusy: false,
    };
    return npc;
  });
}

/**
 * 沙盒垫片：把「有 作品 维度的 standalone 场景池」克隆成 reply 形态孪生，供回复系统组装。
 * 该 模式 已有手写的 reply 池时跳过（顶层帖是成段模板不能当回复）。
 * 真项目 Phase 3.1 正式写 reply 池后此垫片可移除；现仅为让回复系统在回复池未写全的世界也有料可组装。
 */
export function synthesizeReplyTwins(pools: Pool[]): Pool[] {
  const modesWithReply = new Set(
    pools
      .filter((p) => p.dimensions[POOL_DIM_SHAPE] === 'reply' && p.dimensions['模式'])
      .map((p) => p.dimensions['模式']),
  );
  const twins: Pool[] = [];
  for (const p of pools) {
    if (p.dimensions[POOL_DIM_SHAPE] !== 'standalone') continue;
    if (!p.dimensions['作品']) continue; // 只孪生场景池（灌水水贴不作回复池）
    if (modesWithReply.has(p.dimensions['模式'])) continue; // 该模式已有手写回复池，跳过孪生
    const twin: Pool = {
      id: `${p.id}·reply`,
      dimensions: { ...p.dimensions, [POOL_DIM_SHAPE]: 'reply' },
      grammars: p.grammars,
    };
    if (p.allowedModes) twin.allowedModes = p.allowedModes;
    if (p.fragments) twin.fragments = p.fragments;
    twins.push(twin);
  }
  return twins;
}
