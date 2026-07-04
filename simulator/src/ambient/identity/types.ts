/** 身份生成的语法与词库（数据形态，分层 global/world 加载；见 docs/m5-identity-generation.md）。 */

/** 一个"名字"：显示写法 + 英文拼法。@ID 取英文拼法，对得上的昵称取显示写法。 */
export interface SeedPair {
  /** 显示写法（可 unicode）：刘阳 / Yuki / みるく / 민준。 */
  d: string;
  /** 英文拼法（ASCII）：liuyang / yuki / miruku / minjun。@ID 由它派生。 */
  a: string;
}

/** 名字种类：从哪些 seed 词库拼一个名字。compose 里各词库各取一条，显示拼显示、英文拼英文。 */
export interface SeedKindSpec {
  /** 依次取的 seed 词库键；多个即拼接（如拼音全名 = 姓 + 名）。 */
  compose: string[];
  /** 错位分支随机挑名字种类时的权重；省略=不进随机池（只供对上型风格按名字引用）。 */
  weight?: number;
}

export interface StyleGrammar {
  weight: number;
  /** true=对上型（昵称露名字、用 {seedDisplay} 槽）；false=错位型（昵称是梗名、不碰名字）。 */
  match: boolean;
  /** 对上型必填：用哪种名字（seedKinds 的键）。错位型省略（按语言的 seedKinds 权重随机挑一种造 @ID）。 */
  seedKind?: string;
  /** displayName 模板集（含 {词库键} 槽），随机取一条填充。对上型用 {seedDisplay}。 */
  displayName: string[];
}

export interface LanguageGrammar {
  /** 提示词里的人话标签（"中文"）；缺省回落语言代码。 */
  label?: string;
  /** 该语言"对得上"的比例（0..1）；缺省回落 IdentityGrammar.matchRate。 */
  matchRate?: number;
  /** 名字种类表。 */
  seedKinds: Record<string, SeedKindSpec>;
  /** @ID 模板集（只用 ASCII 槽：{seed} 名字英文拼法 + {num}/{alpha} 等尾）。 */
  handle: string[];
  /** 装饰层出现概率（0..1）；只裹昵称。 */
  decorationProb?: number;
  /** 装饰模板集（用 {name} 槽包裹昵称，如 ⋆˚{name}˚⋆）。 */
  decoration?: string[];
  styles: Record<string, StyleGrammar>;
}

export interface IdentityGrammar {
  /** 全局默认"对得上"比例（语言可各自覆盖）。 */
  matchRate: number;
  /** 世界无指定内容语言时的回落语言代码。 */
  defaultLanguage: string;
  languages: Record<string, LanguageGrammar>;
}

/** 昵称/@ID 尾等 unicode/ASCII 词库：键 → 候选词数组。 */
export type WordBanks = Record<string, string[]>;

/** 名字词库：键 → 名字对数组（拼音姓/拼音名/英文名/日文名/韩文名…）。 */
export type SeedBanks = Record<string, SeedPair[]>;

export interface GeneratedIdentity {
  handle: string;
  displayName: string;
  /** 内容语言代码（入参回填，记到账号上）。 */
  language: string;
  /** 风格名（观测用）。 */
  style: string;
  /** 本号的名字（观测 + 冒烟校验 @ID↔昵称关联）。 */
  seed: SeedPair;
  /** 昵称是否露了名字（对得上）。 */
  matched: boolean;
}
