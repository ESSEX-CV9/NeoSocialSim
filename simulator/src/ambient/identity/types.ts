/** 身份生成的语法与词库（数据形态，分层 global/world 加载）。 */

export interface StyleGrammar {
  weight: number;
  /** displayName 模板集（含 {词库键} 槽），随机取一条填充。 */
  displayName: string[];
}

export interface IdentityGrammar {
  /** handle 模板集（全风格共用，只用 ASCII 词库槽 → 正经 handle 与昵称解耦）。 */
  handle: string[];
  styles: Record<string, StyleGrammar>;
}

/** 词库：键 → 候选词数组。displayName 槽可 unicode；handle 槽必须 ASCII。 */
export type WordBanks = Record<string, string[]>;

export interface GeneratedIdentity {
  handle: string;
  displayName: string;
  style: string;
}
