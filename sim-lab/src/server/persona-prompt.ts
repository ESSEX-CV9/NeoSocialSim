/**
 * 【node-only】人设话术拼装器：把 NPC 的数值（alignment / traits / mood）翻成"怎么演"的自然语言，喂给 LLM。
 * 原则：**裸数字只给引擎，不给 LLM**——LLM 看到的永远是行为指导，不是 lawfulness:-45 这种数。
 * 话术是**作者资产**：默认内置一套，存 sim-lab/persona-prompt.json，作者可在面板里改措辞 / 加档 / 写自由发挥（extra）。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PersonaBand, PersonaOverride, PersonaOverrides, PersonaPromptConfig } from '../agent-protocol';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = path.resolve(HERE, '../../persona-prompt.json'); // 全局默认
const OVERRIDES_PATH = path.resolve(HERE, '../../persona-overrides.json'); // 每 NPC 覆盖（按 handle）

/** 内置默认话术（作者可在面板里改/扩）。措辞像人话，给 LLM 当表演指导。 */
const DEFAULTS: PersonaPromptConfig = {
  alignment: {
    lawfulness: [
      { min: 35, text: '讲规矩、爱讲道理摆事实' },
      { max: -35, text: '随性、不爱按套路来' },
    ],
    morality: [
      { min: 35, text: '待人友善、与人为善' },
      { max: -35, text: '嘴上刻薄、爱阴阳怪气' },
    ],
  },
  traits: {
    combativeness: [
      { min: 65, text: '脾气冲、看不惯就想杠两句' },
      { max: 35, text: '性子温和、不爱跟人争' },
    ],
    slangDensity: [
      { min: 0.6, text: '爱用网络黑话、玩梗' },
      { max: 0.3, text: '说话比较平实、少玩梗' },
    ],
    egoSize: [
      { min: 62, text: '挺自信、敢下结论' },
      { max: 38, text: '对自己没太大把握、爱给自己留余地' },
    ],
  },
  mood: {
    valence: [
      { min: 25, text: '心情不错、挺有表达欲' },
      { max: -25, text: '心情有点差、容易看什么都不顺眼' },
    ],
    confidence: [
      { min: 65, text: '状态足、说话有底气' },
      { max: 35, text: '有点虚、发言会收着点' },
    ],
    boredom: [{ min: 60, text: '有点无聊、想找点乐子' }],
    energy: [{ max: 25, text: '有点累、不太想长篇大论' }],
  },
  extra: '',
};

/** 读话术配置；文件不存在就把默认写出来（让作者有个可见可编辑的文件），损坏则回退默认。 */
export function loadPersonaPrompt(): PersonaPromptConfig {
  if (!existsSync(CONFIG_PATH)) {
    try {
      writeFileSync(CONFIG_PATH, JSON.stringify(DEFAULTS, null, 2), 'utf-8');
    } catch {
      /* 写不出也不影响：直接用默认 */
    }
    return { ...DEFAULTS };
  }
  try {
    const raw = JSON.parse(readFileSync(CONFIG_PATH, 'utf-8').replace(/^﻿/, '')) as Partial<PersonaPromptConfig>;
    return {
      alignment: raw.alignment ?? DEFAULTS.alignment,
      traits: raw.traits ?? DEFAULTS.traits,
      mood: raw.mood ?? DEFAULTS.mood,
      extra: raw.extra ?? '',
    };
  } catch {
    return { ...DEFAULTS };
  }
}

export function savePersonaPrompt(cfg: PersonaPromptConfig): PersonaPromptConfig {
  writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2), 'utf-8');
  return cfg;
}

/** 读每 NPC 覆盖映射（按 handle）；无文件返回空。 */
export function loadOverrides(): PersonaOverrides {
  if (!existsSync(OVERRIDES_PATH)) return {};
  try {
    return JSON.parse(readFileSync(OVERRIDES_PATH, 'utf-8').replace(/^﻿/, '')) as PersonaOverrides;
  } catch {
    return {};
  }
}

function isEmptyOverride(ov: PersonaOverride | undefined): boolean {
  if (!ov) return true;
  const groups = (['alignment', 'traits', 'mood'] as const).every((g) => Object.keys(ov[g] ?? {}).length === 0);
  return groups && ov.extra === undefined;
}

/** 存一个 NPC 的覆盖；传空覆盖即删除该 NPC 的条目（恢复全跟随全局）。返回更新后的全表。 */
export function saveOverride(handle: string, override: PersonaOverride): PersonaOverrides {
  const all = loadOverrides();
  if (isEmptyOverride(override)) delete all[handle];
  else all[handle] = override;
  writeFileSync(OVERRIDES_PATH, JSON.stringify(all, null, 2), 'utf-8');
  return all;
}

/** 解析某 NPC 实际生效的话术配置：全局默认逐字段被该 NPC 覆盖（维度级 + extra）。 */
export function resolvePersonaPrompt(handle: string): PersonaPromptConfig {
  const g = loadPersonaPrompt();
  const ov = loadOverrides()[handle];
  if (!ov) return g;
  return {
    alignment: { ...g.alignment, ...(ov.alignment ?? {}) },
    traits: { ...g.traits, ...(ov.traits ?? {}) },
    mood: { ...g.mood, ...(ov.mood ?? {}) },
    extra: ov.extra !== undefined ? ov.extra : g.extra,
  };
}

/** 数值命中第一条满足 min/max 的档，返回其 text；都不命中返回 ''。 */
function pickBand(value: number, bands: PersonaBand[]): string {
  for (const b of bands) {
    if (b.min !== undefined && value < b.min) continue;
    if (b.max !== undefined && value > b.max) continue;
    return b.text;
  }
  return '';
}

/** 对一组"维度→分档表"，按各维度当前值收集命中话术（跳过无值/未命中）。 */
function collect(group: Record<string, PersonaBand[]>, values: Record<string, number>): string[] {
  const out: string[] = [];
  for (const [dim, bands] of Object.entries(group)) {
    const v = values[dim];
    if (typeof v !== 'number') continue;
    const t = pickBand(v, bands);
    if (t) out.push(t);
  }
  return out;
}

/** 静态性格 → 一段话（按 handle 解析全局+覆盖；alignment + traits 命中话术 + extra）。 */
export function describePersona(
  handle: string,
  alignment: { lawfulness: number; morality: number },
  traits: { combativeness: number; slangDensity: number; egoSize: number },
): string {
  const cfg = resolvePersonaPrompt(handle);
  const parts = [
    ...collect(cfg.alignment, alignment as unknown as Record<string, number>),
    ...collect(cfg.traits, traits as unknown as Record<string, number>),
  ];
  let text = parts.join('；');
  if (cfg.extra.trim()) text = text ? `${text}。${cfg.extra.trim()}` : cfg.extra.trim();
  return text;
}

/** 当前心情 → 一句话（按 handle 解析全局+覆盖；mood 命中话术）。 */
export function describeMood(handle: string, mood: Record<string, number>): string {
  const cfg = resolvePersonaPrompt(handle);
  return collect(cfg.mood, mood).join('；');
}
