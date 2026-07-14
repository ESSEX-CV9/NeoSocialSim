import { Button, useI18n } from '@socialsim/ui';
import { setWorkspace } from '../state/layout-store.js';
import { infoOn } from '../state/info-store.js';

/**
 * 「还没有打开世界」空状态——世界相关面板在没有活动世界时统一显示这个（而不是各自报 backend 409）。
 * 像正常 IDE 没打开工程时的欢迎/引导页：一句话说明 + 去世界管理新建或选择。
 */
export function NoWorldEmpty() {
  const { t } = useI18n();
  return (
    <div className="h-full w-full flex items-center justify-center p-8 text-center text-(--text)">
      <div className="max-w-sm">
        <i className="ri-earth-line text-4xl text-(--text-dim)" />
        <h3 className="mt-3 mb-0 text-sm font-semibold">{t('noworld.title')}</h3>
        <p className="mt-1.5 mb-0 text-xs text-(--text-dim)">{t('noworld.hint')}</p>
        <Button
          variant="primary"
          size="sm"
          icon="ri-add-line"
          className="mt-4"
          onClick={() => setWorkspace('overview')}
          {...infoOn(t('noworld.go.info'))}
        >
          {t('noworld.go')}
        </Button>
      </div>
    </div>
  );
}
