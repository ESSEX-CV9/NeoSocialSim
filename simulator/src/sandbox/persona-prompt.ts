/**
 * 人设话术拼装器：把 NPC 的数值（alignment / traits / mood）翻成"怎么演"的自然语言，喂给 LLM。
 * 原则：**裸数字只给引擎，不给 LLM**——LLM 看到的永远是行为指导，不是 lawfulness:-45 这种数。
 * 话术是**作者资产**：全局默认存 data/global-config/persona-prompt.json（入 git），
 * 每 NPC 覆盖按 handle 存世界级 data/worlds/<id>/persona-overrides.json（不入 git）。
 * 移植自 sim-lab/src/server/persona-prompt.ts（路径由写死改为 dataDir/worldId 注入）。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PersonaBand, PersonaOverride, PersonaOverrides, PersonaPromptConfig } from './agent-protocol.js';

/** 内置默认话术（作者可在编辑器面板里改/扩；文件不存在时落地为可见可编辑的文件）。 */
export const PERSONA_PROMPT_DEFAULTS: PersonaPromptConfig = {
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

function readJson<T>(path: string): T | null {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf-8').replace(/^﻿/, '')) as T;
  } catch {
    return null;
  }
}

/**
 * 人设话术服务（按世界实例化）：全局默认 + 该世界的逐 NPC 覆盖。
 * 引擎只按数值命中档，说出来的每句话都是作者写的。
 */
export class PersonaPromptService {
  private readonly globalPath: string;
  private readonly overridesPath: string;

  constructor(dataDir: string, worldId: string) {
    this.globalPath = join(dataDir, 'global-config', 'persona-prompt.json');
    this.overridesPath = join(dataDir, 'worlds', worldId, 'persona-overrides.json');
  }

  /** 读全局话术配置；文件不存在就写出默认（让作者有个可见可编辑的文件），损坏则回退默认。 */
  loadGlobal(): PersonaPromptConfig {
    const raw = readJson<Partial<PersonaPromptConfig>>(this.globalPath);
    if (!raw) {
      try {
        writeFileSync(this.globalPath, JSON.stringify(PERSONA_PROMPT_DEFAULTS, null, 2), 'utf-8');
      } catch {
        /* 写不出也不影响：直接用默认 */
      }
      return { ...PERSONA_PROMPT_DEFAULTS };
    }
    return {
      alignment: raw.alignment ?? PERSONA_PROMPT_DEFAULTS.alignment,
      traits: raw.traits ?? PERSONA_PROMPT_DEFAULTS.traits,
      mood: raw.mood ?? PERSONA_PROMPT_DEFAULTS.mood,
      extra: raw.extra ?? '',
    };
  }

  saveGlobal(cfg: PersonaPromptConfig): PersonaPromptConfig {
    writeFileSync(this.globalPath, JSON.stringify(cfg, null, 2), 'utf-8');
    return cfg;
  }

  /** 读该世界的逐 NPC 覆盖映射（按 handle）；无文件返回空。 */
  loadOverrides(): PersonaOverrides {
    return readJson<PersonaOverrides>(this.overridesPath) ?? {};
  }

  /** 存一个 NPC 的覆盖；传空覆盖即删除该条目（恢复全跟随全局）。返回更新后的全表。 */
  saveOverride(handle: string, override: PersonaOverride): PersonaOverrides {
    const all = this.loadOverrides();
    if (isEmptyOverride(override)) delete all[handle];
    else all[handle] = override;
    writeFileSync(this.overridesPath, JSON.stringify(all, null, 2), 'utf-8');
    return all;
  }

  /** 解析某 NPC 实际生效的话术配置：全局默认逐字段被该 NPC 覆盖（维度级 + extra）。 */
  resolve(handle: string): PersonaPromptConfig {
    const g = this.loadGlobal();
    const ov = this.loadOverrides()[handle];
    if (!ov) return g;
    return {
      alignment: { ...g.alignment, ...(ov.alignment ?? {}) },
      traits: { ...g.traits, ...(ov.traits ?? {}) },
      mood: { ...g.mood, ...(ov.mood ?? {}) },
      extra: ov.extra !== undefined ? ov.extra : g.extra,
    };
  }

  /** 静态性格 → 一段话（alignment + traits 命中话术 + extra）。 */
  describePersona(
    handle: string,
    alignment: { lawfulness: number; morality: number },
    traits: { combativeness: number; slangDensity: number; egoSize: number },
  ): string {
    const cfg = this.resolve(handle);
    const parts = [
      ...collect(cfg.alignment, alignment as unknown as Record<string, number>),
      ...collect(cfg.traits, traits as unknown as Record<string, number>),
    ];
    let text = parts.join('；');
    if (cfg.extra.trim()) text = text ? `${text}。${cfg.extra.trim()}` : cfg.extra.trim();
    return text;
  }

  /** 当前心情 → 一句话（mood 命中话术）。 */
  describeMood(handle: string, mood: Record<string, number>): string {
    return collect(this.resolve(handle).mood, mood).join('；');
  }
}

function isEmptyOverride(ov: PersonaOverride | undefined): boolean {
  if (!ov) return true;
  const groups = (['alignment', 'traits', 'mood'] as const).every((g) => Object.keys(ov[g] ?? {}).length === 0);
  return groups && ov.extra === undefined;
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
