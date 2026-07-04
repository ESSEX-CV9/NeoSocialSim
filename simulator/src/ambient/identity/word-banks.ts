import fs from 'node:fs';
import path from 'node:path';
import type { IdentityGrammar, LanguageGrammar, SeedBanks, WordBanks } from './types.js';
import { logger } from '../../logger.js';

/**
 * 身份语法 + 词库加载（分层：全局 `data/global-config/identity/` + 世界 `data/worlds/<id>/identity/`）。
 * 三文件：grammars.json（语言/风格/名字种类/@ID模板/装饰）、banks.json（昵称词库 + @ID 尾）、seeds.json（名字对）。
 * 合并：语言逐个覆盖/新增（世界层同名语言整体替换该语言，新语言追加）；banks/seedBanks 同键追加。
 * BOM 容忍。文件缺失取全局 / 空。
 */

function readJson<T>(filePath: string, fallback: T): T {
  try {
    let text = fs.readFileSync(filePath, 'utf-8');
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

export interface LoadedIdentity {
  grammar: IdentityGrammar;
  banks: WordBanks;
  seedBanks: SeedBanks;
}

const EMPTY_GRAMMAR: IdentityGrammar = { matchRate: 0.35, defaultLanguage: 'zh', languages: {} };

export function loadIdentity(dataDir: string, worldId: string): LoadedIdentity {
  const globalDir = path.join(dataDir, 'global-config', 'identity');
  const worldDir = path.join(dataDir, 'worlds', worldId, 'identity');

  const gGrammar = readJson<IdentityGrammar>(path.join(globalDir, 'grammars.json'), EMPTY_GRAMMAR);
  const wGrammar = readJson<Partial<IdentityGrammar>>(path.join(worldDir, 'grammars.json'), {});
  const grammar: IdentityGrammar = {
    matchRate: wGrammar.matchRate ?? gGrammar.matchRate,
    defaultLanguage: wGrammar.defaultLanguage ?? gGrammar.defaultLanguage,
    languages: mergeLanguages(gGrammar.languages, wGrammar.languages),
  };

  const banks: WordBanks = appendMerge(
    readJson<WordBanks>(path.join(globalDir, 'banks.json'), {}),
    readJson<WordBanks>(path.join(worldDir, 'banks.json'), {}),
  );
  const seedBanks: SeedBanks = appendMerge(
    readJson<SeedBanks>(path.join(globalDir, 'seeds.json'), {}),
    readJson<SeedBanks>(path.join(worldDir, 'seeds.json'), {}),
  );

  if (!Object.keys(grammar.languages).length) {
    logger.warn(`身份生成器：语法为空（world=${worldId}）——氛围号将无法生成身份`);
  }
  return { grammar, banks, seedBanks };
}

/** 世界层同名语言整体替换、新语言追加。 */
function mergeLanguages(
  base: Record<string, LanguageGrammar> | undefined,
  over: Record<string, LanguageGrammar> | undefined,
): Record<string, LanguageGrammar> {
  return { ...(base ?? {}), ...(over ?? {}) };
}

/** 同键数组追加合并（世界扩全局）。 */
function appendMerge<T>(base: Record<string, T[]>, over: Record<string, T[]>): Record<string, T[]> {
  const out: Record<string, T[]> = { ...base };
  for (const [key, arr] of Object.entries(over)) {
    out[key] = [...(out[key] ?? []), ...arr];
  }
  return out;
}
