import fs from 'node:fs';
import path from 'node:path';
import type { AmbientAnchorsFile } from '@socialsim/shared';
import type { Entity } from '../../ecs/types.js';
import type { ApiClient } from '../../api-client.js';
import type { EngineCtx } from './engine-ctx.js';
import { req } from './util.js';
import { recordNpcEvent } from '../status-writeback-queue.js';
import { logger } from '../../logger.js';

/**
 * 关注行为（设计 docs/m5-behavior-parity.md §1）。真实关注边管"网的形状"（谁认识谁），
 * 合成粉丝数字管"数的大小"（体量感），主页显示 = 两者相加（server v16）。关注从三个地方来：
 * - 初始名单：作者写在 NPC 档案 / 锚点声明里的 follows（handle 列表），会话建立时只补不删实体化；
 * - 处出感情：好感 + 熟悉度双阈值，挂在既有互动后果（点赞/回复记关系）之后，无新扫描循环；
 * - 回关：被关注（引擎内直达 / 站外经送信员）且好感非负，按概率回关。
 * 纯 LLM 另有 RP 回合的 follow_user 工具（她自己决定，引擎不越权）。
 * flags.following 以服务端为唯一事实源（会话建立时加载，瞬态）；每模拟日主动关注设上限。
 */

export interface FollowTarget {
  id: string;
  handle: string;
  displayName?: string;
}

/** 会话建立时加载"我已关注谁"（服务端真值 → flags.following；失败留空，防重兜底靠服务端幂等）。 */
export async function loadFollowingState(entity: Entity, api: ApiClient, maxPages: number): Promise<void> {
  const token = entity.auth?.token;
  if (!token) return;
  entity.flags.following.clear();
  let cursor: string | undefined;
  try {
    for (let page = 0; page < maxPages; page++) {
      const res = await api.getFollowing(entity.profile.handle, 50, cursor, token);
      for (const u of res.items ?? []) {
        if (u && (u as { id?: number | string }).id !== undefined) entity.flags.following.add(String((u as { id: number | string }).id));
      }
      if (!res.nextCursor) return;
      cursor = res.nextCursor;
    }
    logger.warn(`关注集加载翻页到上限 @${entity.profile.handle}——超出部分靠服务端幂等兜底`);
  } catch (err) {
    logger.warn(`关注集加载失败 @${entity.profile.handle}（防重兜底靠服务端幂等）：${String(err)}`);
  }
}

/** 锚点声明文件里带 follows 的条目（坏文件/缺文件 = 无声明）。 */
function readAnchorDecls(dataDir: string, worldId: string): Array<{ handle: string; follows: string[] }> {
  try {
    const raw = fs.readFileSync(path.join(dataDir, 'worlds', worldId, 'ambient-anchors.json'), 'utf-8').replace(/^﻿/, '');
    const parsed = JSON.parse(raw) as AmbientAnchorsFile;
    return (parsed.anchors ?? [])
      .filter((a) => Array.isArray(a.follows) && a.follows.length > 0)
      .map((a) => ({ handle: a.handle, follows: a.follows! }));
  } catch {
    return [];
  }
}

/**
 * 声明式初始关注 → 真实关注边（NPC 档案 follows + 锚点声明 follows；admin 批量端点幂等，只补不删）。
 * 名单指向的账号可以是任何人（被驱动 / 氛围号 / 真人）——本地解析不到的 handle 查公开 API，查无此人告警跳过。
 * 返回提交的 pair 数（冒烟断言用）。
 */
export async function syncDeclaredFollows(deps: {
  api: ApiClient;
  adminToken: string;
  dataDir: string;
  worldId: string;
  entities: Entity[];
  /** 人口册条目（锚点 follower 侧的 handle→id 解析源）。 */
  ambient: Array<{ userId: string; handle: string }>;
}): Promise<number> {
  const idByHandle = new Map<string, string>();
  for (const e of deps.entities) idByHandle.set(e.profile.handle.toLowerCase(), e.profile.userId);
  for (const a of deps.ambient) idByHandle.set(a.handle.toLowerCase(), a.userId);

  const wants: Array<{ followerHandle: string; followeeHandle: string }> = [];
  for (const e of deps.entities) {
    for (const h of e.profile.follows ?? []) wants.push({ followerHandle: e.profile.handle, followeeHandle: h });
  }
  for (const a of readAnchorDecls(deps.dataDir, deps.worldId)) {
    for (const h of a.follows) wants.push({ followerHandle: a.handle, followeeHandle: h });
  }
  if (!wants.length) return 0;

  const resolve = async (rawHandle: string): Promise<string | null> => {
    const handle = rawHandle.replace(/^@/, '').trim();
    if (!handle) return null;
    const hit = idByHandle.get(handle.toLowerCase());
    if (hit) return hit;
    try {
      const res = (await deps.api.getUserByHandle(handle)) as { user?: { id: number | string } };
      if (res.user?.id !== undefined) {
        const id = String(res.user.id);
        idByHandle.set(handle.toLowerCase(), id);
        return id;
      }
    } catch { /* 查无此人 */ }
    return null;
  };

  const entityById = new Map(deps.entities.map((e) => [e.profile.userId, e]));
  const pairs: Array<{ followerId: string; followeeId: string }> = [];
  for (const w of wants) {
    const followerId = await resolve(w.followerHandle);
    const followeeId = await resolve(w.followeeHandle);
    if (!followerId || !followeeId) {
      logger.warn(`初始关注：解析不到 @${!followerId ? w.followerHandle : w.followeeHandle}，跳过 ${w.followerHandle} → ${w.followeeHandle}`);
      continue;
    }
    if (followerId === followeeId) continue;
    pairs.push({ followerId, followeeId });
    entityById.get(followerId)?.flags.following.add(followeeId);
  }
  if (pairs.length) {
    await deps.api.adminBulkFollow(deps.adminToken, pairs);
    logger.info(`初始关注：声明 ${pairs.length} 条已实体化（已有的边服务端自动跳过）`);
  }
  return pairs.length;
}

/**
 * 声明式初始关系 → 关系边（NpcProfile.initialRelations，设计 m5-player-presence.md §2.4）。
 * 对象可以是真人玩家或别的 NPC；handle 本地解析不到就查公开 API，查无此人跳过。
 * **只在该关系边不存在时播种、绝不覆盖**——跑出来的感情大于初始声明（重启后已有边保持不动）。
 * 返回实际播种的边数（冒烟断言用）。
 */
export async function seedInitialRelations(deps: {
  api: ApiClient;
  entities: Entity[];
  ambient: Array<{ userId: string; handle: string }>;
  simNow: number;
}): Promise<number> {
  const idByHandle = new Map<string, string>();
  for (const e of deps.entities) idByHandle.set(e.profile.handle.toLowerCase(), e.profile.userId);
  for (const a of deps.ambient) idByHandle.set(a.handle.toLowerCase(), a.userId);

  const resolve = async (rawHandle: string): Promise<string | null> => {
    const handle = rawHandle.replace(/^@/, '').trim();
    if (!handle) return null;
    const hit = idByHandle.get(handle.toLowerCase());
    if (hit) return hit;
    try {
      const res = (await deps.api.getUserByHandle(handle)) as { user?: { id: number | string } };
      if (res.user?.id !== undefined) {
        const id = String(res.user.id);
        idByHandle.set(handle.toLowerCase(), id);
        return id;
      }
    } catch { /* 查无此人 */ }
    return null;
  };

  let seeded = 0;
  for (const e of deps.entities) {
    for (const rel of e.profile.initialRelations ?? []) {
      const otherId = await resolve(rel.handle);
      if (!otherId || otherId === e.profile.userId) continue;
      if (e.relationships.has(otherId)) continue; // 已有边（互动跑出来的或上次播的）→ 不覆盖
      e.relationships.set(otherId, {
        affinity: Math.max(-100, Math.min(100, rel.affinity)),
        salience: Math.max(0, Math.min(1, rel.salience)),
        lastInteractedAt: deps.simNow,
      });
      seeded++;
    }
  }
  if (seeded) logger.info(`初始关系：播种 ${seeded} 条关系边（已有边不覆盖）`);
  return seeded;
}

function underDailyCap(entity: Entity, ctx: EngineCtx): boolean {
  const day = Math.floor(ctx.simNow / 86_400_000);
  const f = entity.flags.followsToday;
  const count = f.day === day ? f.count : 0;
  return count < req<number>(ctx.tuning, 'follow.maxPerSimDay');
}

function bumpDaily(entity: Entity, simNow: number): void {
  const day = Math.floor(simNow / 86_400_000);
  const f = entity.flags.followsToday;
  if (f.day === day) f.count++;
  else {
    f.day = day;
    f.count = 1;
  }
}

/**
 * 关注一个账号：写真站 → 记 flags/日额 → trace → 被关注者（若被驱动）进近身事件 + 掷回关。
 * 幂等（已关注/自己/无 token/超日额返回 false 不动作）。回关链有界：A→B 回关 B→A 后，再回到 A 时已关注即止。
 */
export async function doFollow(entity: Entity, target: FollowTarget, ctx: EngineCtx, via: string): Promise<boolean> {
  if (target.id === entity.profile.userId || entity.flags.following.has(target.id)) return false;
  const token = entity.auth?.token;
  if (!token) return false;
  if (!underDailyCap(entity, ctx)) return false;
  try {
    await ctx.api.follow(token, target.handle);
  } catch (err) {
    ctx.log(`关注失败 @${entity.profile.handle} → @${target.handle}: ${String(err)}`);
    return false;
  }
  entity.flags.following.add(target.id);
  bumpDaily(entity, ctx.simNow);
  ctx.trace.emit({
    at: Date.now(),
    simTime: ctx.simNow,
    entity: entity.profile.handle,
    action: 'follow',
    activityState: entity.activity.state,
  });
  ctx.log(`➕ ${entity.profile.displayName} 关注了 ${target.displayName ?? `@${target.handle}`}（${via}）`);
  const followee = ctx.entityMap.get(target.id);
  if (followee) {
    // 被关注只进近身事件流水（forStatus=false：与被赞同级，量大不值得逐条让 Status agent 判断）
    recordNpcEvent(followee, {
      kind: 'follow_received',
      simTime: ctx.simNow,
      description: `${entity.profile.displayName} (@${entity.profile.handle}) 关注了你`,
      fromUserId: entity.profile.userId,
      fromHandle: entity.profile.handle,
    }, ctx.statusQueue, ctx.tuning, false);
    await maybeFollowBack(followee, { id: entity.profile.userId, handle: entity.profile.handle, displayName: entity.profile.displayName }, ctx);
  }
  return true;
}

/**
 * 处出感情即关注：对某人好感与熟悉度都过阈值、还没关注 → 顺手把关注按了。
 * 挂在互动后果段（doLike / renderAndCommitReply 记完关系之后），阈值制非概率制。
 */
export async function maybeFollowAfterInteraction(
  entity: Entity,
  post: { authorId: string; authorHandle?: string; authorName?: string },
  ctx: EngineCtx,
): Promise<void> {
  const otherId = post.authorId;
  if (otherId === entity.profile.userId || entity.flags.following.has(otherId)) return;
  const edge = entity.relationships.get(otherId);
  if (!edge) return;
  if (edge.affinity < req<number>(ctx.tuning, 'follow.affinityThreshold')) return;
  if (edge.salience < req<number>(ctx.tuning, 'follow.salienceThreshold')) return;
  const other = ctx.entityMap.get(otherId);
  const handle = other?.profile.handle ?? post.authorHandle;
  if (!handle) return;
  const displayName = other?.profile.displayName ?? post.authorName;
  await doFollow(entity, { id: otherId, handle, ...(displayName ? { displayName } : {}) }, ctx, '处出感情');
}

/** 被关注后的回关判定：对来人好感非负，按 follow.followBackProb 掷（送信员对站外来人同样调用）。 */
export async function maybeFollowBack(entity: Entity, from: FollowTarget, ctx: EngineCtx): Promise<void> {
  if (entity.flags.following.has(from.id)) return;
  if ((entity.relationships.get(from.id)?.affinity ?? 0) < 0) return;
  const rng = ctx.runtime.rngFor(`followback:${entity.profile.userId}:${from.id}`, ctx.tickNumber);
  if (rng() >= req<number>(ctx.tuning, 'follow.followBackProb')) return;
  await doFollow(entity, from, ctx, '回关');
}
