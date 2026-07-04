import fs from 'node:fs';
import path from 'node:path';
import type { IdentityGrammar, WordBanks } from './types.js';
import { logger } from '../../logger.js';

/**
 * 身份语法 + 词库加载（分层：全局 `data/global-config/identity/` + 世界 `data/worlds/<id>/identity/`）。
 * 词库 append-merge（世界扩全局，同键拼接）；语法世界层整体覆盖同名风格 / 追加新风格（加风格只加数据不改码）。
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
}

export function loadIdentity(dataDir: string, worldId: string): LoadedIdentity {
  const globalDir = path.join(dataDir, 'global-config', 'identity');
  const worldDir = path.join(dataDir, 'worlds', worldId, 'identity');

  const gGrammar = readJson<IdentityGrammar>(path.join(globalDir, 'grammars.json'), { handle: [], styles: {} });
  const wGrammar = readJson<Partial<IdentityGrammar>>(path.join(worldDir, 'grammars.json'), {});
  const grammar: IdentityGrammar = {
    handle: wGrammar.handle?.length ? wGrammar.handle : gGrammar.handle,
    styles: { ...gGrammar.styles, ...(wGrammar.styles ?? {}) },
  };

  const gBanks = readJson<WordBanks>(path.join(globalDir, 'banks.json'), {});
  const wBanks = readJson<WordBanks>(path.join(worldDir, 'banks.json'), {});
  const banks: WordBanks = { ...gBanks };
  for (const [key, words] of Object.entries(wBanks)) {
    banks[key] = [...(banks[key] ?? []), ...words];
  }

  if (!grammar.handle.length || !Object.keys(grammar.styles).length) {
    logger.warn(`身份生成器：语法为空（world=${worldId}）——氛围号将无法生成身份`);
  }
  return { grammar, banks };
}
