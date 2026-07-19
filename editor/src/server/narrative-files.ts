/**
 * 世界旁白剧情文件读写（data/worlds/<id>/narrative.yaml，世界级"正在发生什么"，
 * 含已发生与预埋的将来）。编辑器时间轴剧情模式在轴上新增/编辑旁白块经此落盘；模拟器每次
 * 生活线推演时现读该文件（存盘即热生效）。写入为规范化序列化（时间统一 'YYYY-MM-DD HH:mm'）、
 * 原子落盘（tmp+rename）。另一个写者是模拟器里的剧情 agent（source='agent' 的事件由它追加；
 * 本侧读写都带 source，作者在面板改保存不会洗掉来源标记）。
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import yaml from 'js-yaml';
import type { NarrativeEvent } from '@socialsim/shared';

function filePath(dataDir: string, worldId: string): string {
  return join(dataDir, 'worlds', worldId, 'narrative.yaml');
}

function parseTime(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (v instanceof Date) return v.getTime(); // js-yaml 会把日期字面量解析成 Date
  if (typeof v === 'string') {
    const t = Date.parse(v);
    if (!Number.isNaN(t)) return t;
  }
  return null;
}

function fmtTime(ms: number): string {
  const d = new Date(ms);
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/**
 * 读原始 doc，拆成可解析的事件与无法解析的原始条目。后者（缺 title/text/startsAt 的坏条目）
 * 写回时原样保留，避免作者在面板保存（GET 已过滤→改一条→PUT 整表替换）时静默删除它们。
 */
async function readRawEvents(dataDir: string, worldId: string): Promise<{ events: NarrativeEvent[]; preserved: Record<string, unknown>[] }> {
  let raw: string;
  try {
    raw = (await readFile(filePath(dataDir, worldId), 'utf-8')).replace(/^﻿/, '');
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return { events: [], preserved: [] };
    throw err;
  }
  const doc = yaml.load(raw) as { events?: Array<Record<string, unknown>> } | null;
  const events: NarrativeEvent[] = [];
  const preserved: Record<string, unknown>[] = [];
  for (const ev of doc?.events ?? []) {
    const startsAt = parseTime(ev.startsAt);
    const title = typeof ev.title === 'string' ? ev.title.trim() : '';
    const text = typeof ev.text === 'string' ? ev.text.trim() : '';
    if (startsAt === null || !title || !text) { preserved.push(ev); continue; } // 坏条目：不进正常消费，但原样留着写回
    const endsAt = parseTime(ev.endsAt);
    events.push({
      id: typeof ev.id === 'string' && ev.id.trim() ? ev.id.trim() : title,
      title,
      text,
      startsAt,
      ...(endsAt !== null ? { endsAt } : {}),
      ...(Array.isArray(ev.involves) ? { involves: (ev.involves as unknown[]).filter((x): x is string => typeof x === 'string') } : {}),
      ...(ev.source === 'agent' ? { source: 'agent' as const } : {}),
    });
  }
  return { events, preserved };
}

/** 读旁白（解析为运行时形态，时间为模拟毫秒）。无文件返回空列表。 */
export async function readNarrative(dataDir: string, worldId: string): Promise<{ events: NarrativeEvent[] }> {
  return { events: (await readRawEvents(dataDir, worldId)).events };
}

/** 校验并写旁白（整文件替换；时间序列化为可读字符串）。返回写后的读回结果。 */
export async function writeNarrative(
  dataDir: string,
  worldId: string,
  events: NarrativeEvent[],
): Promise<{ events: NarrativeEvent[] }> {
  const seen = new Set<string>();
  for (const ev of events) {
    if (!ev.id?.trim() || !ev.title?.trim() || !ev.text?.trim()) throw new Error('每条旁白事件的 id/title/text 必填');
    if (!Number.isFinite(ev.startsAt)) throw new Error(`旁白事件「${ev.id}」缺开始时间`);
    if (ev.endsAt !== undefined && ev.endsAt < ev.startsAt) throw new Error(`旁白事件「${ev.id}」的结束时间早于开始时间`);
    if (seen.has(ev.id)) throw new Error(`旁白事件 id 重复：${ev.id}`);
    seen.add(ev.id);
  }
  const preserved = (await readRawEvents(dataDir, worldId)).preserved; // 保存不静默删除解析器判「坏」的旧条目
  const doc = {
    events: [
      ...[...events]
        .sort((a, b) => a.startsAt - b.startsAt)
        .map((ev) => ({
          id: ev.id,
          title: ev.title,
          text: ev.text,
          startsAt: fmtTime(ev.startsAt),
          ...(ev.endsAt !== undefined ? { endsAt: fmtTime(ev.endsAt) } : {}),
          ...(ev.involves?.length ? { involves: ev.involves } : {}),
          ...(ev.source === 'agent' ? { source: 'agent' } : {}),
        })),
      ...preserved,
    ],
  };
  const file = filePath(dataDir, worldId);
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await writeFile(tmp, yaml.dump(doc, { lineWidth: -1 }), 'utf-8');
  await rename(tmp, file);
  return readNarrative(dataDir, worldId);
}
