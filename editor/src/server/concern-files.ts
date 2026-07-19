/**
 * 心事档案文件读写（data/worlds/<id>/npcs/<handle>/concerns.yaml，设计 docs/llm-layer/m5-story-agent.md §7）：
 * 角色对某个对象具体在惦记的事。写者两个：模拟器里的剧情 agent（工具落盘）与作者（本侧，
 * NPC 设计器「心事」区整表替换）。只进生活线推演的输入；closed 条目归档保留不再喂。
 * 写入规范化序列化（时间 'YYYY-MM-DD HH:mm'）、原子落盘（tmp+rename）。
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import yaml from 'js-yaml';
import type { ConcernEntry } from '@socialsim/shared';

function filePath(dataDir: string, worldId: string, handle: string): string {
  return join(dataDir, 'worlds', worldId, 'npcs', handle, 'concerns.yaml');
}

function parseTime(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (v instanceof Date) return v.getTime();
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
 * 读原始 doc，拆成可解析的心事与无法解析的原始条目。后者（缺 target/title/text 的坏条目）
 * 写回时原样保留，避免作者在面板整表替换保存时静默删除它们。
 */
async function readRawConcerns(dataDir: string, worldId: string, handle: string): Promise<{ concerns: ConcernEntry[]; preserved: Record<string, unknown>[] }> {
  let raw: string;
  try {
    raw = (await readFile(filePath(dataDir, worldId, handle), 'utf-8')).replace(/^﻿/, '');
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return { concerns: [], preserved: [] };
    throw err;
  }
  const doc = yaml.load(raw) as { concerns?: Array<Record<string, unknown>> } | null;
  const concerns: ConcernEntry[] = [];
  const preserved: Record<string, unknown>[] = [];
  for (const c of doc?.concerns ?? []) {
    const target = typeof c.target === 'string' ? c.target.trim() : '';
    const title = typeof c.title === 'string' ? c.title.trim() : '';
    const text = typeof c.text === 'string' ? c.text.trim() : '';
    if (!target || !title || !text) { preserved.push(c); continue; } // 坏条目：不进正常消费，但原样留着写回
    const id = typeof c.id === 'string' && c.id.trim() ? c.id.trim() : title;
    const startedAt = parseTime(c.startedAt) ?? 0;
    concerns.push({
      id,
      target,
      ...(typeof c.targetHandle === 'string' && c.targetHandle.trim() ? { targetHandle: c.targetHandle.trim().replace(/^@/, '') } : {}),
      title,
      text,
      startedAt,
      updatedAt: parseTime(c.updatedAt) ?? startedAt,
      status: c.status === 'closed' ? 'closed' : 'open',
    });
  }
  return { concerns, preserved };
}

/** 读某角色的心事档案（时间解析为模拟毫秒）。无文件返回空。 */
export async function readConcerns(dataDir: string, worldId: string, handle: string): Promise<{ concerns: ConcernEntry[] }> {
  return { concerns: (await readRawConcerns(dataDir, worldId, handle)).concerns };
}

/** 校验并整表写回（原子）。返回写后的读回结果。 */
export async function writeConcerns(
  dataDir: string,
  worldId: string,
  handle: string,
  concerns: ConcernEntry[],
): Promise<{ concerns: ConcernEntry[] }> {
  const seen = new Set<string>();
  for (const c of concerns) {
    if (!c.id?.trim() || !c.target?.trim() || !c.title?.trim() || !c.text?.trim()) throw new Error('每条心事的 id/target/title/text 必填');
    if (!Number.isFinite(c.startedAt)) throw new Error(`心事「${c.id}」缺开始时间`);
    if (seen.has(c.id)) throw new Error(`心事 id 重复：${c.id}`);
    seen.add(c.id);
  }
  const preserved = (await readRawConcerns(dataDir, worldId, handle)).preserved; // 保存不静默删除解析器判「坏」的旧条目
  const doc = {
    concerns: [
      ...[...concerns]
        .sort((a, b) => a.startedAt - b.startedAt)
        .map((c) => ({
          id: c.id,
          target: c.target,
          ...(c.targetHandle ? { targetHandle: c.targetHandle } : {}),
          title: c.title,
          text: c.text,
          startedAt: fmtTime(c.startedAt),
          updatedAt: fmtTime(Number.isFinite(c.updatedAt) ? c.updatedAt : c.startedAt),
          status: c.status === 'closed' ? 'closed' : 'open',
        })),
      ...preserved,
    ],
  };
  const file = filePath(dataDir, worldId, handle);
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await writeFile(tmp, yaml.dump(doc, { lineWidth: -1 }), 'utf-8');
  await rename(tmp, file);
  return readConcerns(dataDir, worldId, handle);
}
