import { useI18n } from '@socialsim/ui';

/**
 * 待建面板占位：不是空白，而是"引导态"——说明这块要干什么、归属哪一期。
 * label/hint 由调用方传入（已 i18n）；本组件仅一个「待建」徽标走 i18n。
 */
export function ComingSoon({ label, hint }: { label: string; hint?: string | undefined }) {
  const { t } = useI18n();
  return (
    <div className="h-full flex flex-col items-center justify-center gap-2 p-6 text-center text-(--text-faint)">
      <i className="ri-hammer-line text-2xl opacity-60" />
      <div className="text-sm font-semibold text-(--text)">{label}</div>
      {hint && <div className="text-xs max-w-xs leading-relaxed">{hint}</div>}
      <div className="text-[11px] opacity-60">{t('shell.comingSoon')}</div>
    </div>
  );
}
