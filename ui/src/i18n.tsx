import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { makeT, type Locale, type Messages, type TFn } from './llm/i18n.js';

/**
 * 共享 i18n（编辑器与 studio 通用）。各 app 注入自己的 messages 表，Provider 持 locale 态 +
 * 持久化；useI18n() 取 { locale, setLocale, t }。文案键约定用点分命名（如 'shell.reset'）。
 * 复用 llm/i18n.ts 的 makeT/Messages/Locale，与既有 LLM 面板同一套机制。
 * （Locale/Messages/TFn 类型已由 index.ts 经 './llm/i18n.js' 导出，此处不重复导出。）
 */

interface I18nValue {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  t: TFn;
}

const I18nContext = createContext<I18nValue | null>(null);

export function I18nProvider({
  messages,
  defaultLocale = 'zh-CN',
  storageKey = 'socialsim.locale',
  children,
}: {
  messages: Messages;
  defaultLocale?: Locale;
  storageKey?: string;
  children: ReactNode;
}) {
  const [locale, setLocaleState] = useState<Locale>(() => {
    if (typeof localStorage === 'undefined') return defaultLocale;
    const saved = localStorage.getItem(storageKey);
    return saved === 'zh-CN' || saved === 'en' ? saved : defaultLocale;
  });

  const setLocale = useCallback(
    (next: Locale) => {
      localStorage.setItem(storageKey, next);
      setLocaleState(next);
    },
    [storageKey],
  );

  const t = useMemo(() => makeT(messages, locale), [messages, locale]);
  const value = useMemo(() => ({ locale, setLocale, t }), [locale, setLocale, t]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nValue {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error('useI18n 必须在 <I18nProvider> 内使用');
  return ctx;
}
