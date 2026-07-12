/** LLM 面板自带双语文案（面板搬进共享包后不依赖各 app 的 i18n，按注入 locale 取）。每个面板持自己的 Messages。 */

export type Locale = 'zh-CN' | 'en';

export interface Messages {
  'zh-CN': Record<string, string>;
  en: Record<string, string>;
}

export type TFn = (key: string, vars?: Record<string, string | number>) => string;

export function makeT(messages: Messages, locale: Locale): TFn {
  return (key, vars) => {
    let s = messages[locale][key] ?? messages['zh-CN'][key] ?? key;
    if (vars) for (const [k, v] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, String(v));
    return s;
  };
}
