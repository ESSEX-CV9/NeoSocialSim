import { HANDLE_REGEX, looksLikeBotHandle } from '@socialsim/shared';
import { weightedPick } from '../../content-pool/assembler.js';
import type { GeneratedIdentity, IdentityGrammar, StyleGrammar, WordBanks } from './types.js';

/**
 * 身份组装器（设计 docs/m5-identity-generation.md）：风格分布 → 每风格 displayName 语法 → 词库拼装；
 * handle 全风格共用一套模板、只用 ASCII 词库槽 → 与 displayName 解耦（真实用户常"昵称玩梗、ID 正经"）。
 * 生成即自检 handle 合法 + 不踩建号命名守卫 + 批内不撞；不满足则换模板/换词重试。
 */

/** 填一条模板：把每个 `{键}` 换成该词库随机一项。缺键/空库 → 返回 null（该模板作废、换一条）。 */
function fillTemplate(tpl: string, banks: WordBanks, rng: () => number): string | null {
  let out = '';
  let i = 0;
  while (i < tpl.length) {
    const ch = tpl[i]!;
    if (ch === '{') {
      const end = tpl.indexOf('}', i);
      if (end < 0) return null;
      const key = tpl.slice(i + 1, end);
      const words = banks[key];
      if (!words || !words.length) return null;
      out += words[Math.floor(rng() * words.length)]!;
      i = end + 1;
    } else {
      out += ch;
      i++;
    }
  }
  return out;
}

function pickTemplate(templates: string[], banks: WordBanks, rng: () => number): string | null {
  // 随机试若干条模板，取第一条能填满的（避免个别模板缺词库时整体失败）。
  const order = [...templates].sort(() => rng() - 0.5);
  for (const tpl of order) {
    const s = fillTemplate(tpl, banks, rng);
    if (s && s.length) return s;
  }
  return null;
}

/**
 * 生成一个身份：加权选风格 → 填 displayName → 填 handle → 校验（合法/不踩守卫/不撞 taken）。
 * 成功把 handle 加进 taken 并返回；重试 maxTries 次仍不成返回 null。
 */
export function generateIdentity(
  grammar: IdentityGrammar,
  banks: WordBanks,
  rng: () => number,
  taken: Set<string>,
  maxTries = 40,
): GeneratedIdentity | null {
  const styleEntries = Object.entries(grammar.styles).filter(([, s]) => s.weight > 0);
  if (!styleEntries.length || !grammar.handle.length) return null;

  for (let t = 0; t < maxTries; t++) {
    const picked = weightedPick<[string, StyleGrammar]>(styleEntries, ([, s]) => s.weight, rng);
    if (!picked) continue;
    const [styleName, style] = picked;
    const displayName = pickTemplate(style.displayName, banks, rng);
    if (!displayName) continue;
    const handle = pickTemplate(grammar.handle, banks, rng);
    if (!handle) continue;
    if (!HANDLE_REGEX.test(handle) || looksLikeBotHandle(handle) || taken.has(handle.toLowerCase())) continue;
    taken.add(handle.toLowerCase());
    return { handle, displayName, style: styleName };
  }
  return null;
}
