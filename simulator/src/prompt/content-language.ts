import { readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * 内容语言解析（设计 docs/llm-layer/m5-agent-prompt-defaults.md §2）：提示词脚手架一律英文，
 * 产出内容的语言经 {{contentLanguage}} 占位符显式声明。解析顺序：账号 NpcProfile.language →
 * 世界默认语言（身份语法 grammars.json 的 defaultLanguage，世界层盖全局层）→ 'zh'。
 * 每次调用重读文件（与 persona/tuning 同一热生效范式；只读 grammars.json，不拖词库）。
 */

/** 语言码 → 英文语言名（喂英文脚手架的指令用；未知码原样输出）。 */
const LANGUAGE_EN_NAMES: Record<string, string> = {
  zh: 'Chinese',
  en: 'English',
  ja: 'Japanese',
  ko: 'Korean',
};

export function languageEnName(code: string): string {
  return LANGUAGE_EN_NAMES[code] ?? code;
}

function readDefaultLanguage(filePath: string): string | undefined {
  try {
    let text = readFileSync(filePath, 'utf-8');
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    const parsed = JSON.parse(text) as { defaultLanguage?: string };
    return typeof parsed.defaultLanguage === 'string' && parsed.defaultLanguage ? parsed.defaultLanguage : undefined;
  } catch {
    return undefined;
  }
}

/** 世界默认内容语言码（身份语法 defaultLanguage，世界层盖全局层；均缺回落 'zh'）。 */
export function worldDefaultLanguage(dataDir: string, worldId: string): string {
  return (
    readDefaultLanguage(path.join(dataDir, 'worlds', worldId, 'identity', 'grammars.json')) ??
    readDefaultLanguage(path.join(dataDir, 'global-config', 'identity', 'grammars.json')) ??
    'zh'
  );
}

/** 解析某账号的内容语言，返回英文语言名（直接可填 {{contentLanguage}}）。 */
export function resolveContentLanguage(dataDir: string, worldId: string, accountLanguage?: string): string {
  const code = accountLanguage?.trim() || worldDefaultLanguage(dataDir, worldId);
  return languageEnName(code);
}
