import { useEffect, useRef, useState } from 'react';
import { Button, useI18n } from '@socialsim/ui';
import { subscribeBackground, setBackgroundFile, restoreDefaultBackground, clearBackground, type BgState } from '../state/editor-bg.js';

/**
 * 编辑器背景图设置（编辑器全局、纯前端）：换图（存 IndexedDB，离线持久）/ 恢复内置默认 / 清成无图。
 * 铺在编辑器画布层，玻璃面板半透覆盖它。纯编辑器外观、不依赖后端、不随世界变。
 */
export function BackgroundSetting() {
  const { t } = useI18n();
  const [state, setState] = useState<BgState>({ mode: 'default', url: '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => subscribeBackground(setState), []);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setErr(null);
    try {
      await fn();
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-xl border border-(--border) bg-(--surface) p-3">
      <div className="flex flex-wrap items-center gap-2 mb-1.5">
        <i className="ri-image-line text-(--accent)" />
        <span className="text-sm font-semibold">{t('bg.title')}</span>
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          <input
            ref={fileRef}
            type="file"
            accept="image/png,image/jpeg,image/gif,image/webp"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void run(() => setBackgroundFile(f));
              e.target.value = '';
            }}
          />
          <Button size="sm" icon="ri-upload-2-line" disabled={busy} onClick={() => fileRef.current?.click()}>
            {state.mode === 'custom' ? t('bg.replace') : t('bg.set')}
          </Button>
          {state.mode !== 'default' && (
            <Button size="sm" variant="ghost" icon="ri-refresh-line" disabled={busy} onClick={() => void run(restoreDefaultBackground)}>
              {t('bg.restoreDefault')}
            </Button>
          )}
          {state.mode !== 'none' && (
            <Button size="sm" variant="danger" icon="ri-delete-bin-line" disabled={busy} onClick={() => void run(clearBackground)}>
              {t('bg.clear')}
            </Button>
          )}
        </div>
      </div>
      <p className="text-[11px] text-(--text-dim)">{t('bg.hint')}</p>
      {state.url ? (
        <div className="mt-2 rounded-lg overflow-hidden border border-(--border) h-24 bg-(--card)">
          <img src={state.url} alt="" className="w-full h-full object-cover" />
        </div>
      ) : (
        <div className="mt-2 rounded-lg border border-dashed border-(--border) h-24 grid place-items-center text-[11px] text-(--text-faint)">
          {t('bg.none')}
        </div>
      )}
      {err && <p className="text-(--crit) text-xs mt-1">{err}</p>}
    </div>
  );
}
