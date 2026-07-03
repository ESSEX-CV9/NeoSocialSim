import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import type { LifelineBaseline, LifeLineEntry, LifeMediaRef, NarrativeEvent } from '@socialsim/shared';
import { logger } from '../logger.js';

/**
 * 叙事层作者基线文件（设计 docs/llm-layer/m5-context-assembly.md §7.5/§8）：
 * - `data/worlds/<id>/npcs/<handle>/lifeline.yaml` —— 该角色的初始生活线 + 剧情引导（照 character.yaml 的作者手写 YAML 先例）。
 *   开世界灌进 npc-state.db（仅该角色无任何生活线行时灌——文件为准只作初始，运行态以库为准）。
 * - `data/worlds/<id>/narrative.yaml` —— 世界旁白剧情（含已发生与作者预埋的将来；照 rivals.json 的"世界级文件、缺失用空"先例）。
 *   只在生活线推演时读（每次现读，编辑器存盘即热生效）；绝不进 CA / RP / Status 的上下文。
 *
 * 时间字段作者可写日期字符串（如 "2026-06-28 20:00"）或模拟时间毫秒数；解析失败按缺省处理并告警。
 */

function parseSimTime(v: unknown, fallback: number, where: string): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    const t = Date.parse(v);
    if (!Number.isNaN(t)) return t;
    logger.warn(`lifeline-baseline: ${where} 的时间「${v}」解析失败，按缺省处理`);
  }
  return fallback;
}

function readYamlFile(filePath: string): unknown | null {
  if (!existsSync(filePath)) return null;
  try {
    return YAML.parse(readFileSync(filePath, 'utf-8').replace(/^﻿/, ''));
  } catch (err) {
    logger.warn(`lifeline-baseline: 解析失败 ${filePath}: ${String(err)}`);
    return null;
  }
}

/** 读某角色的生活线作者基线。无文件返回空基线（由推演反推起始生活线）。nowSim 供缺省时间。 */
export function readLifelineBaseline(dataDir: string, worldId: string, handle: string, nowSim: number): LifelineBaseline {
  const file = path.join(dataDir, 'worlds', worldId, 'npcs', handle, 'lifeline.yaml');
  const raw = readYamlFile(file) as { guidance?: string; lines?: Array<Record<string, unknown>> } | null;
  if (!raw) return { lines: [] };
  const lines: LifeLineEntry[] = [];
  for (const l of raw.lines ?? []) {
    const title = typeof l.title === 'string' ? l.title.trim() : '';
    const status = typeof l.status === 'string' ? l.status.trim() : '';
    if (!title || !status) {
      logger.warn(`lifeline-baseline: @${handle} 的一条初始生活线缺 title/status，跳过`);
      continue;
    }
    const id = typeof l.id === 'string' && l.id.trim() ? l.id.trim() : title;
    const startedAt = parseSimTime(l.startedAt, nowSim, `@${handle}/${id}.startedAt`);
    const updatedAt = parseSimTime(l.updatedAt, startedAt, `@${handle}/${id}.updatedAt`);
    // 作者可预写已完结的旧事（archived + 一行索引）——垫历史世界的长尾检索素材（设计 §7.4/§8.2 垫历史）
    const archived = l.archived === true;
    lines.push({
      id,
      title,
      status,
      startedAt,
      updatedAt,
      visibility: l.visibility === 'private' ? 'private' : 'public',
      ...(Array.isArray(l.media) ? { media: l.media as LifeMediaRef[] } : {}),
      ...(archived ? { archived: true, archivedAt: parseSimTime(l.archivedAt, updatedAt, `@${handle}/${id}.archivedAt`) } : {}),
      ...(archived && typeof l.archiveSummary === 'string' && l.archiveSummary.trim() ? { archiveSummary: l.archiveSummary.trim() } : {}),
    });
  }
  return {
    ...(typeof raw.guidance === 'string' && raw.guidance.trim() ? { guidance: raw.guidance.trim() } : {}),
    lines,
  };
}

/** 读世界旁白剧情。无文件返回空（世界可以没有旁白）。 */
export function readNarrative(dataDir: string, worldId: string): NarrativeEvent[] {
  const file = path.join(dataDir, 'worlds', worldId, 'narrative.yaml');
  const raw = readYamlFile(file) as { events?: Array<Record<string, unknown>> } | null;
  if (!raw) return [];
  const events: NarrativeEvent[] = [];
  for (const ev of raw.events ?? []) {
    const title = typeof ev.title === 'string' ? ev.title.trim() : '';
    const text = typeof ev.text === 'string' ? ev.text.trim() : '';
    if (!title || !text) {
      logger.warn('lifeline-baseline: narrative.yaml 的一条事件缺 title/text，跳过');
      continue;
    }
    const id = typeof ev.id === 'string' && ev.id.trim() ? ev.id.trim() : title;
    const startsAt = parseSimTime(ev.startsAt, Number.NaN, `narrative/${id}.startsAt`);
    if (Number.isNaN(startsAt)) {
      logger.warn(`lifeline-baseline: 旁白事件「${id}」缺 startsAt（何时进入公开阶段），跳过`);
      continue;
    }
    events.push({
      id,
      title,
      text,
      startsAt,
      ...(ev.endsAt !== undefined ? { endsAt: parseSimTime(ev.endsAt, startsAt, `narrative/${id}.endsAt`) } : {}),
      ...(Array.isArray(ev.involves) ? { involves: (ev.involves as unknown[]).filter((x): x is string => typeof x === 'string') } : {}),
    });
  }
  return events;
}

/**
 * 波及某角色、且已进入公开阶段的旁白事件（喂生活线推演）。
 * startsAt 未到的作者预埋节拍对一切 NPC 不可见（设计 §8.3 隔离）；endsAt 已过的不再喂（事过境迁）。
 */
export function narrativeEventsFor(events: NarrativeEvent[], handle: string, nowSim: number): NarrativeEvent[] {
  return events.filter((ev) => {
    if (ev.startsAt > nowSim) return false;
    if (ev.endsAt !== undefined && ev.endsAt < nowSim) return false;
    return !ev.involves || ev.involves.length === 0 || ev.involves.includes(handle);
  });
}
