import { useI18n } from '@socialsim/ui';
import { useInfoHint } from '../state/info-store.js';

/** Info 栏（固定在底部状态条左侧）：显示鼠标悬停控件的大白话说明（Ableton Info View 范式）。 */
export function InfoBar() {
  const hint = useInfoHint();
  const { t } = useI18n();
  return (
    <span className={`flex items-center gap-1.5 min-w-0 ${hint ? 'text-(--text)' : 'text-(--text-dim)'}`}>
      <i className="ri-information-line shrink-0" />
      <span className="truncate">{hint ?? t('shell.infoDefault')}</span>
    </span>
  );
}
