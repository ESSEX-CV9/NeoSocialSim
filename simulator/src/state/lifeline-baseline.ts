import { readFileSync, existsSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import type { ConcernEntry, LifelineBaseline, LifeLineEntry, LifeMediaRef, NarrativeEvent } from '@socialsim/shared';
import { logger } from '../logger.js';

/**
 * 叙事层作者基线文件（设计 docs/llm-layer/m5-context-assembly.md §7.5/§8）：
 * - `data/worlds/<id>/npcs/<handle>/lifeline.yaml` —— 该角色的初始生活线 + 剧情引导（照 character.yaml 的作者手写 YAML 先例）。
 *   开世界灌进 npc-state.db（仅该角色无任何生活线行时灌——文件为准只作初始，运行态以库为准）。
 * - `data/worlds/<id>/narrative.yaml` —— 世界旁白剧情（含已发生与预埋的将来；照 rivals.json 的"世界级文件、缺失用空"先例）。
 *   只在生活线推演时读（每次现读，编辑器存盘即热生效）；绝不进 CA / RP / Status 的上下文。
 *   两个写者：编辑器后端（作者手写）与剧情 agent（appendNarrativeEvents，source='agent'）。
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
      ...(ev.source === 'agent' ? { source: 'agent' as const } : {}),
    });
  }
  return events;
}

function fmtNarrativeTime(ms: number): string {
  const d = new Date(ms);
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/**
 * 剧情 agent 往 narrative.yaml 追加旁白事件（设计 docs/llm-layer/m5-story-agent.md §5）：
 * 读-改-写整文件、按 startsAt 排序、时间序列化为可读字符串（与编辑器 narrative-files.ts 同口径）、
 * 原子写（tmp+rename，防写一半被生活线推演现读到坏文件）。id 与既有事件撞号时自动加序号后缀。
 * 返回实际落盘的事件（含改后的 id）。
 */
export function appendNarrativeEvents(dataDir: string, worldId: string, newEvents: NarrativeEvent[]): NarrativeEvent[] {
  const file = path.join(dataDir, 'worlds', worldId, 'narrative.yaml');
  const existing = readNarrative(dataDir, worldId);
  const used = new Set(existing.map((e) => e.id));
  const appended: NarrativeEvent[] = [];
  for (const ev of newEvents) {
    let id = ev.id.trim() || ev.title;
    for (let n = 2; used.has(id); n++) id = `${ev.id.trim() || ev.title}-${n}`;
    used.add(id);
    appended.push({ ...ev, id });
  }
  const all = [...existing, ...appended].sort((a, b) => a.startsAt - b.startsAt);
  const doc = {
    events: all.map((ev) => ({
      id: ev.id,
      title: ev.title,
      text: ev.text,
      startsAt: fmtNarrativeTime(ev.startsAt),
      ...(ev.endsAt !== undefined ? { endsAt: fmtNarrativeTime(ev.endsAt) } : {}),
      ...(ev.involves?.length ? { involves: ev.involves } : {}),
      ...(ev.source === 'agent' ? { source: 'agent' } : {}),
    })),
  };
  const tmp = `${file}.tmp`;
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(tmp, YAML.stringify(doc, { lineWidth: 0 }), 'utf-8');
  renameSync(tmp, file);
  return appended;
}

// ─── 心事档案（docs/llm-layer/m5-story-agent.md §7：npcs/<handle>/concerns.yaml，写者=剧情 agent 与作者）───

function concernsFile(dataDir: string, worldId: string, handle: string): string {
  return path.join(dataDir, 'worlds', worldId, 'npcs', handle, 'concerns.yaml');
}

/** 读某角色的心事档案（含 closed；消费端自己筛）。无文件返回空。 */
export function readConcerns(dataDir: string, worldId: string, handle: string): ConcernEntry[] {
  const raw = readYamlFile(concernsFile(dataDir, worldId, handle)) as { concerns?: Array<Record<string, unknown>> } | null;
  if (!raw) return [];
  const out: ConcernEntry[] = [];
  for (const c of raw.concerns ?? []) {
    const target = typeof c.target === 'string' ? c.target.trim() : '';
    const title = typeof c.title === 'string' ? c.title.trim() : '';
    const text = typeof c.text === 'string' ? c.text.trim() : '';
    if (!target || !title || !text) {
      logger.warn(`lifeline-baseline: @${handle} 的一条心事缺 target/title/text，跳过`);
      continue;
    }
    const id = typeof c.id === 'string' && c.id.trim() ? c.id.trim() : title;
    const startedAt = parseSimTime(c.startedAt, 0, `@${handle}/concerns/${id}.startedAt`);
    out.push({
      id,
      target,
      ...(typeof c.targetHandle === 'string' && c.targetHandle.trim() ? { targetHandle: c.targetHandle.trim().replace(/^@/, '') } : {}),
      title,
      text,
      startedAt,
      updatedAt: parseSimTime(c.updatedAt, startedAt, `@${handle}/concerns/${id}.updatedAt`),
      status: c.status === 'closed' ? 'closed' : 'open',
    });
  }
  return out;
}

/** 整表写回某角色的心事档案（原子写；时间序列化为可读字符串，与旁白同口径）。 */
export function writeConcerns(dataDir: string, worldId: string, handle: string, concerns: ConcernEntry[]): void {
  const file = concernsFile(dataDir, worldId, handle);
  const doc = {
    concerns: [...concerns]
      .sort((a, b) => a.startedAt - b.startedAt)
      .map((c) => ({
        id: c.id,
        target: c.target,
        ...(c.targetHandle ? { targetHandle: c.targetHandle } : {}),
        title: c.title,
        text: c.text,
        startedAt: fmtNarrativeTime(c.startedAt),
        updatedAt: fmtNarrativeTime(c.updatedAt),
        status: c.status,
      })),
  };
  const tmp = `${file}.tmp`;
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(tmp, YAML.stringify(doc, { lineWidth: 0 }), 'utf-8');
  renameSync(tmp, file);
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
