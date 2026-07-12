import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, useI18n } from '@socialsim/ui';
import { useActiveWorld } from '../hooks/useActiveWorld.js';
import { applyEditorBackground } from '../state/editor-bg.js';

/**
 * 编辑器背景图设置（总览内，#11）：给当前世界设一张背景图，铺在编辑器画布层，玻璃面板半透覆盖它。
 * 每世界各一张，存该世界文件夹（editor-background.img）。纯编辑器外观、不影响模拟器。
 */
export function BackgroundSetting() {
  const { t } = useI18n();
  const backend = window.editor.backendUrl;
  const worldId = useActiveWorld().id;
  const [has, setHas] = useState(false);
  const [bust, setBust] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async () => {
    try {
      const r = await fetch(`${backend}/api/background/meta`);
      setHas(r.ok ? !!((await r.json()) as { has?: boolean }).has : false);
    } catch {
      setHas(false);
    }
  }, [backend]);

  useEffect(() => {
    void refresh();
  }, [refresh, worldId]);

  async function upload(file: File): Promise<void> {
    setBusy(true);
    setErr(null);
    try {
      const buf = await file.arrayBuffer();
      const r = await fetch(`${backend}/api/background`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: buf,
      });
      if (!r.ok) {
        const j = (await r.json().catch(() => ({}))) as { error?: string };
        throw new Error(j.error ?? `backend ${r.status}`);
      }
      setHas(true);
      setBust((n) => n + 1);
      await applyEditorBackground(backend, worldId);
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    } finally {
      setBusy(false);
    }
  }

  async function clear(): Promise<void> {
    setBusy(true);
    setErr(null);
    try {
      await fetch(`${backend}/api/background`, { method: 'DELETE' });
      setHas(false);
      await applyEditorBackground(backend, worldId);
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-xl border border-(--border) bg-(--surface) p-3 mb-4">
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
              if (f) void upload(f);
              e.target.value = '';
            }}
          />
          <Button size="sm" icon="ri-upload-2-line" disabled={busy} onClick={() => fileRef.current?.click()}>
            {has ? t('bg.replace') : t('bg.set')}
          </Button>
          {has && (
            <Button size="sm" variant="danger" icon="ri-delete-bin-line" disabled={busy} onClick={() => void clear()}>
              {t('bg.clear')}
            </Button>
          )}
        </div>
      </div>
      <p className="text-[11px] text-(--text-dim)">{t('bg.hint')}</p>
      {has && (
        <div className="mt-2 rounded-lg overflow-hidden border border-(--border) h-24 bg-(--card)">
          <img src={`${backend}/api/background?w=${encodeURIComponent(worldId)}&t=${bust}`} alt="" className="w-full h-full object-cover" />
        </div>
      )}
      {err && <p className="text-(--crit) text-xs mt-1">{err}</p>}
    </div>
  );
}
