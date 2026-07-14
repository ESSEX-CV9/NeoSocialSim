import fs from 'node:fs';
import path from 'node:path';
import type { AmbientNameListDef, AmbientNameListsFile, AmbientNameRow } from '@socialsim/shared';
import { HANDLE_REGEX, looksLikeBotHandle } from '@socialsim/shared';
import { weightedPick } from '../content-pool/assembler.js';
import type { WordBanks } from './identity/types.js';

/**
 * 氛围号名单（docs/m5-ambient-name-lists.md）：有限人口的声明式产出货源。
 * 声明文件 `data/worlds/<id>/ambient-name-lists.json` 由编辑器写、这里现造时现读（存盘即生效，无需重启）；
 * 消耗账本（名单 id → 已抽走的英文拼法）归名册持有并落盘，本模块只读它判剩余、不代写。
 * 抽取 = 按权重挑语言相符且有剩余的名单 → 随机抽一个未消耗的名字 → 三个模板填出 昵称/@ID/素描。
 */

/** 一次抽取的产物：身份三件 + 名单给的先天属性。调用方建号成功后把 nameKey 记进消耗账本。 */
export interface NameListDraw {
  listId: string;
  /** 消耗账本键 = 名字行英文拼法（小写）。 */
  nameKey: string;
  handle: string;
  displayName: string;
  sketch: string;
  language: string;
  /** 预填进立场账本 pro 的派系词。 */
  factions: string[];
  activity?: AmbientNameListDef['activity'];
  avatarKeywords?: string[];
}

/** 读名单声明文件（BOM 容忍；无文件/坏文件 = null，行为回落身份语法）。 */
export function loadNameLists(dataDir: string, worldId: string): AmbientNameListsFile | null {
  try {
    let text = fs.readFileSync(path.join(dataDir, 'worlds', worldId, 'ambient-name-lists.json'), 'utf-8');
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    const parsed = JSON.parse(text) as AmbientNameListsFile;
    if (!Array.isArray(parsed?.lists)) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** 名单里还没被抽走的名字行（跳过 d/a 缺失的坏行）。 */
function remainingRows(list: AmbientNameListDef, consumed: Record<string, string[]>): AmbientNameRow[] {
  const used = new Set((consumed[list.id] ?? []).map((k) => k.toLowerCase()));
  return (list.names ?? []).filter((n) => n?.d?.trim() && n?.a?.trim() && !used.has(n.a.trim().toLowerCase()));
}

/** 该名单剩余名字数（编辑器「已登场/剩余」与预铸响应用）。 */
export function remainingIn(file: AmbientNameListsFile, listId: string, consumed: Record<string, string[]>): number {
  const list = file.lists.find((l) => l.id === listId);
  return list ? remainingRows(list, consumed).length : 0;
}

/** 填一条模板：`{键}` 先查单值槽（名字/seed/extra），再查词库（{num}/{alpha} 尾随机取）。缺键返回 null。 */
function fillSlots(tpl: string, values: Record<string, string>, banks: WordBanks, rng: () => number): string | null {
  let out = '';
  let i = 0;
  while (i < tpl.length) {
    const ch = tpl[i]!;
    if (ch === '{') {
      const end = tpl.indexOf('}', i);
      if (end < 0) return null;
      const key = tpl.slice(i + 1, end);
      if (values[key] !== undefined) {
        out += values[key];
      } else {
        const words = banks[key];
        if (!words || !words.length) return null;
        out += words[Math.floor(rng() * words.length)]!;
      }
      i = end + 1;
    } else {
      out += ch;
      i++;
    }
  }
  return out;
}

/** 英文拼法洗成 handle 合法字符（小写、去掉 [a-z0-9_] 之外的字符）。 */
function sanitizeSeed(a: string): string {
  return a.trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
}

function handleOk(handle: string, taken: Set<string>): boolean {
  return HANDLE_REGEX.test(handle) && !looksLikeBotHandle(handle) && !taken.has(handle.toLowerCase());
}

/** 给一个名字行造 @ID：模板集随机序逐条试，全败给英文拼法补数字尾。造不出返回 null（几乎不发生）。 */
function buildHandle(list: AmbientNameListDef, row: AmbientNameRow, banks: WordBanks, taken: Set<string>, rng: () => number): string | null {
  const seed = sanitizeSeed(row.a);
  if (!seed) return null;
  const values: Record<string, string> = { seed, ...(row.extra ?? {}) };
  const templates = list.handleTemplates?.length ? list.handleTemplates : ['{seed}'];
  const order = [...templates].sort(() => rng() - 0.5);
  for (const tpl of order) {
    const h = fillSlots(tpl, values, banks, rng);
    if (h && handleOk(h, taken)) return h;
  }
  for (let t = 0; t < 8; t++) {
    const h = `${seed}${Math.floor(rng() * 90 + 10)}`.slice(0, 20);
    if (handleOk(h, taken)) return h;
  }
  return null;
}

/**
 * 从名单抽一个身份。language 过滤名单（名单语言缺省=世界默认）；listId 给出则只抽该名单（预铸用，
 * 此时不做语言过滤——语言由名单自己说了算）。抽不出（全抽干/模板坏）返回 null，**不消耗名字**；
 * 成功把 handle 加进 taken 并返回，调用方建号成功后自行把 nameKey 记进消耗账本。
 */
export function drawFromLists(opts: {
  file: AmbientNameListsFile;
  banks: WordBanks;
  defaultLanguage: string;
  language: string;
  consumed: Record<string, string[]>;
  taken: Set<string>;
  rng: () => number;
  listId?: string;
}): NameListDraw | null {
  const { file, banks, defaultLanguage, consumed, taken, rng } = opts;
  const candidates = file.lists.filter((l) => {
    if (!l?.id || !l.sketchTemplate || !Array.isArray(l.names)) return false;
    if (opts.listId) return l.id === opts.listId;
    return (l.language ?? defaultLanguage) === opts.language;
  });

  for (let attempt = 0; attempt < 8; attempt++) {
    const pool = candidates
      .map((l) => ({ list: l, rows: remainingRows(l, consumed) }))
      .filter((c) => c.rows.length > 0);
    if (!pool.length) return null;
    const picked = weightedPick(pool, (c) => Math.max(c.list.weight ?? 1, 0.0001), rng);
    if (!picked) return null;
    const { list, rows } = picked;
    const row = rows[Math.floor(rng() * rows.length)]!;

    const values: Record<string, string> = { 名字: row.d.trim(), ...(row.extra ?? {}) };
    const displayName = fillSlots(list.displayNameTemplate ?? '{名字}', values, banks, rng);
    const sketch = fillSlots(list.sketchTemplate, values, banks, rng);
    if (!displayName?.trim() || !sketch?.trim()) continue; // 模板缺槽：换一行/换一份名单再试
    const handle = buildHandle(list, row, banks, taken, rng);
    if (!handle) continue;

    taken.add(handle.toLowerCase());
    return {
      listId: list.id,
      nameKey: row.a.trim().toLowerCase(),
      handle,
      displayName: displayName.trim(),
      sketch: sketch.trim(),
      language: list.language ?? defaultLanguage,
      factions: (list.factions ?? []).filter((f) => typeof f === 'string' && f.trim()),
      ...(list.activity !== undefined ? { activity: list.activity } : {}),
      ...(list.avatarKeywords?.length ? { avatarKeywords: list.avatarKeywords } : {}),
    };
  }
  return null;
}
