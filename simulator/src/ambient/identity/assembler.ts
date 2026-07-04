import { HANDLE_REGEX, looksLikeBotHandle } from '@socialsim/shared';
import { weightedPick } from '../../content-pool/assembler.js';
import type { GeneratedIdentity, IdentityGrammar, SeedBanks, SeedKindSpec, SeedPair, StyleGrammar, WordBanks } from './types.js';

/**
 * 身份组装器（设计 docs/m5-identity-generation.md）。造一个号分几步：
 *  1. 语言是入参（不掷）；2. 掷"对得上/对不上"（matchRate）；3. 在该分支的风格里加权挑一个；
 *  4. 定一个名字（seed = 显示写法 + 英文拼法）；5. @ID 从英文拼法造；
 *  6. 昵称：对上型露名字（{seedDisplay}），错位型走梗名词库；7. 概率给昵称套装饰（@ID 恒无符号）。
 * @ID 生成即自检合法 + 不踩建号守卫 + 批内不撞；不满足则换模板/换词重试。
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

/** 错位分支随机挑一种名字（只在有正权重的种类里挑）。 */
function pickSeedKind(seedKinds: Record<string, SeedKindSpec>, rng: () => number): string | null {
  const pool = Object.entries(seedKinds).filter(([, s]) => (s.weight ?? 0) > 0);
  const picked = weightedPick<[string, SeedKindSpec]>(pool, ([, s]) => s.weight ?? 0, rng);
  return picked ? picked[0] : null;
}

/** 按名字种类拼一个名字：compose 列出的各 seed 词库各取一条，显示拼显示、英文拼英文。 */
function composeSeed(spec: SeedKindSpec, seedBanks: SeedBanks, rng: () => number): SeedPair | null {
  let d = '';
  let a = '';
  for (const key of spec.compose) {
    const bank = seedBanks[key];
    if (!bank || !bank.length) return null;
    const pair = bank[Math.floor(rng() * bank.length)]!;
    d += pair.d;
    a += pair.a;
  }
  if (!a) return null; // @ID 靠英文拼法，必须非空
  return { d, a };
}

/**
 * 生成一个身份。language 为入参（内容语言，缺失回落 defaultLanguage）。
 * 成功把 handle 加进 taken 并返回；重试 maxTries 次仍不成返回 null。
 */
export function generateIdentity(
  grammar: IdentityGrammar,
  seedBanks: SeedBanks,
  banks: WordBanks,
  language: string,
  rng: () => number,
  taken: Set<string>,
  maxTries = 40,
): GeneratedIdentity | null {
  const lang = grammar.languages[language] ?? grammar.languages[grammar.defaultLanguage];
  if (!lang) return null;
  const styleEntries = Object.entries(lang.styles).filter(([, s]) => s.weight > 0);
  if (!styleEntries.length || !lang.handle.length) return null;
  const langCode = grammar.languages[language] ? language : grammar.defaultLanguage;
  const matchRate = lang.matchRate ?? grammar.matchRate;

  for (let t = 0; t < maxTries; t++) {
    // 掷对上/对不上 → 该分支的风格池（空则回落另一分支）。
    const wantMatch = rng() < matchRate;
    let pool = styleEntries.filter(([, s]) => s.match === wantMatch);
    if (!pool.length) pool = styleEntries;
    const pickedStyle = weightedPick<[string, StyleGrammar]>(pool, ([, s]) => s.weight, rng);
    if (!pickedStyle) continue;
    const [styleName, style] = pickedStyle;

    // 定名字种类：对上型由风格指定，错位型随机挑。
    const seedKindName = style.seedKind ?? pickSeedKind(lang.seedKinds, rng);
    const spec = seedKindName ? lang.seedKinds[seedKindName] : undefined;
    if (!spec) continue;
    const seed = composeSeed(spec, seedBanks, rng);
    if (!seed) continue;

    // @ID 从英文拼法造 + 自检。
    const handle = pickTemplate(lang.handle, { ...banks, seed: [seed.a] }, rng);
    if (!handle) continue;
    if (!HANDLE_REGEX.test(handle) || looksLikeBotHandle(handle) || taken.has(handle.toLowerCase())) continue;

    // 昵称：对上型露名字（{seedDisplay}），错位型走梗名词库。
    let displayName = pickTemplate(style.displayName, { ...banks, seedDisplay: [seed.d] }, rng);
    if (!displayName) continue;

    // 装饰层：概率给昵称套前后缀符号（@ID 恒无符号）。
    if (lang.decoration?.length && lang.decorationProb && rng() < lang.decorationProb) {
      const deco = pickTemplate(lang.decoration, { name: [displayName] }, rng);
      if (deco) displayName = deco;
    }

    taken.add(handle.toLowerCase());
    return { handle, displayName, language: langCode, style: styleName, seed, matched: style.match };
  }
  return null;
}
