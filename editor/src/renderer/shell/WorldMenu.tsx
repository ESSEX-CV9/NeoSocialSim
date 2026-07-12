import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, useI18n } from '@socialsim/ui';

/**
 * 顶栏世界菜单（docs/editor-redesign.md §2 顶栏"世界选择" + 缺口"创建世界入口"）：
 * 显示当前活动世界，点开列全部世界可切换，底部「新建世界」开创建对话框。
 * 全经编辑器后端代理社交站 admin；激活后 useActiveWorld 轮询在数秒内自动更新顶栏。
 */

interface WorldRow { id: string; name: string; description?: string }

// 语言用本名（endonym）显示，不随界面语言翻译。
const LOCALES = [{ v: 'zh-CN', l: '中文' }, { v: 'en', l: 'English' }] as const;
const RATINGS = ['safe', 'all'] as const;

export function WorldMenu({ activeId, activeName, paused }: { activeId: string; activeName: string; paused: boolean }) {
  const { t } = useI18n();
  const backend = window.editor.backendUrl;
  const [open, setOpen] = useState(false);
  const [worlds, setWorlds] = useState<WorldRow[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  const loadWorlds = useCallback(async () => {
    try {
      const r = await fetch(`${backend}/api/worlds`);
      if (!r.ok) throw new Error(`backend ${r.status}`);
      const d = (await r.json()) as { worlds?: WorldRow[] };
      setWorlds(d.worlds ?? []);
      setErr(null);
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    }
  }, [backend]);

  useEffect(() => {
    if (open) void loadWorlds();
  }, [open, loadWorlds]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent): void => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [open]);

  const activate = async (id: string): Promise<void> => {
    setBusy(id);
    try {
      const r = await fetch(`${backend}/api/worlds/${encodeURIComponent(id)}/activate`, { method: 'POST' });
      if (!r.ok) { const j = (await r.json().catch(() => ({}))) as { error?: string }; setErr(j.error ?? t('worldmenu.activateFail', { status: r.status })); return; }
      setErr(null);
      setOpen(false);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex items-center gap-2 bg-(--card) border border-(--border) rounded-lg px-2.5 py-1 cursor-pointer hover:border-(--accent)"
        title={t('worldmenu.title')}
      >
        {activeId ? (
          <>
            <span className="w-1.5 h-1.5 rounded-full" style={{ background: paused ? 'var(--warn)' : 'var(--good)' }} />
            <b className="text-xs">{activeId}</b>
            <span className="text-(--text-dim) text-xs">{activeName}</span>
          </>
        ) : (
          <span className="text-(--text-dim) text-xs">{t('worldmenu.select')}</span>
        )}
        <i className="ri-arrow-down-s-line text-(--text-dim)" />
      </button>

      {open && (
        <div className="absolute top-full left-0 mt-1 w-72 z-50 rounded-lg border border-(--border) bg-(--surface) shadow-xl text-xs overflow-hidden">
          <div className="px-3 py-1.5 text-(--text-dim) border-b border-(--border)">{t('worldmenu.switch')}</div>
          {err && <p className="px-3 py-1.5 text-(--crit)">{err}</p>}
          <div className="max-h-64 overflow-y-auto">
            {worlds === null ? (
              <p className="px-3 py-2 text-(--text-dim)">{t('worldmenu.loading')}</p>
            ) : worlds.length === 0 ? (
              <p className="px-3 py-2 text-(--text-dim)">{t('worldmenu.empty')}</p>
            ) : (
              worlds.map((w) => (
                <button
                  key={w.id}
                  onClick={() => void activate(w.id)}
                  disabled={busy === w.id || w.id === activeId}
                  className={`flex items-center gap-2 w-full px-3 py-1.5 text-left hover:bg-(--card) cursor-pointer disabled:cursor-default ${w.id === activeId ? 'bg-(--card)' : ''}`}
                >
                  <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: w.id === activeId ? 'var(--good)' : 'transparent', border: w.id === activeId ? 'none' : '1px solid var(--text-dim)' }} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-semibold">{w.id}</div>
                    <div className="text-(--text-dim) truncate">{w.name}</div>
                  </div>
                  {busy === w.id && <i className="ri-loader-4-line animate-spin text-(--text-dim)" />}
                  {w.id === activeId && <span className="text-(--good) text-[10px]">{t('worldmenu.active')}</span>}
                </button>
              ))
            )}
          </div>
          <button
            onClick={() => { setCreating(true); setOpen(false); }}
            className="flex items-center gap-2 w-full px-3 py-2 border-t border-(--border) text-(--accent) hover:bg-(--card) cursor-pointer font-semibold"
          >
            <i className="ri-add-line" /> {t('worldmenu.create')}
          </button>
        </div>
      )}

      {creating && <CreateWorldDialog onClose={() => setCreating(false)} onCreated={() => { setCreating(false); void loadWorlds(); }} />}
    </div>
  );
}

function CreateWorldDialog({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const { t } = useI18n();
  const backend = window.editor.backendUrl;
  const [id, setId] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [locale, setLocale] = useState<'zh-CN' | 'en'>('zh-CN');
  const [rating, setRating] = useState<'safe' | 'all'>('all');
  const [calendar, setCalendar] = useState('');
  const [activate, setActivate] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const idValid = /^[a-z0-9][a-z0-9-]*$/.test(id);
  const canCreate = idValid && name.trim().length > 0 && !busy;

  const submit = async (): Promise<void> => {
    setBusy(true);
    try {
      const body: Record<string, unknown> = { id: id.trim(), name: name.trim(), locale, contentRating: rating };
      if (description.trim()) body.description = description.trim();
      if (calendar.trim()) body.calendar = { label: calendar.trim() };
      const r = await fetch(`${backend}/api/worlds`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (!r.ok) { const j = (await r.json().catch(() => ({}))) as { error?: string; message?: string }; setErr(j.error ?? j.message ?? t('worldmenu.createFail', { status: r.status })); return; }
      if (activate) {
        const a = await fetch(`${backend}/api/worlds/${encodeURIComponent(id.trim())}/activate`, { method: 'POST' });
        if (!a.ok) { setErr(t('worldmenu.createdButActivateFail', { status: a.status })); return; }
      }
      onCreated();
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div onClick={onClose} className="fixed inset-0 z-50 flex items-start justify-center bg-black/60 pt-16">
      <div onClick={(e) => e.stopPropagation()} className="w-full max-w-md rounded-xl border border-(--border) bg-(--surface) shadow-xl text-xs">
        <div className="flex items-center gap-2 px-4 py-2.5 border-b border-(--border)">
          <i className="ri-earth-line text-(--accent)" />
          <span className="font-semibold text-sm">{t('worldmenu.create')}</span>
          <button onClick={onClose} className="ml-auto text-(--text-dim) hover:text-(--text) cursor-pointer"><i className="ri-close-line text-base" /></button>
        </div>
        <div className="px-4 py-3 flex flex-col gap-2.5">
          <label className="flex flex-col gap-1">
            <span className="text-(--text-dim)">{t('worldmenu.field.id')}</span>
            <input value={id} onChange={(e) => setId(e.target.value)} placeholder="tide" spellCheck={false} className={`ui-input w-full font-mono ${id && !idValid ? 'border-(--crit)' : ''}`} />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-(--text-dim)">{t('worldmenu.field.name')}</span>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder={t('worldmenu.field.name.ph')} spellCheck={false} className="ui-input w-full" />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-(--text-dim)">{t('worldmenu.field.desc')}</span>
            <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={2} spellCheck={false} className="ui-input w-full resize-y" />
          </label>
          <div className="flex gap-2">
            <label className="flex flex-col gap-1 flex-1">
              <span className="text-(--text-dim)">{t('worldmenu.field.locale')}</span>
              <select value={locale} onChange={(e) => setLocale(e.target.value as 'zh-CN' | 'en')} className="ui-input w-full cursor-pointer">
                {LOCALES.map((o) => <option key={o.v} value={o.v}>{o.l}</option>)}
              </select>
            </label>
            <label className="flex flex-col gap-1 flex-1">
              <span className="text-(--text-dim)">{t('worldmenu.field.rating')}</span>
              <select value={rating} onChange={(e) => setRating(e.target.value as 'safe' | 'all')} className="ui-input w-full cursor-pointer">
                {RATINGS.map((v) => <option key={v} value={v}>{t(`worldmenu.rating.${v}`)}</option>)}
              </select>
            </label>
          </div>
          <label className="flex flex-col gap-1">
            <span className="text-(--text-dim)">{t('worldmenu.field.calendar')}</span>
            <input value={calendar} onChange={(e) => setCalendar(e.target.value)} spellCheck={false} className="ui-input w-full" />
          </label>
          <label className="flex items-center gap-2 cursor-pointer text-(--text-dim)">
            <input type="checkbox" checked={activate} onChange={(e) => setActivate(e.target.checked)} /> {t('worldmenu.activateNow')}
          </label>
          {err && <p className="text-(--crit)">{err}</p>}
        </div>
        <div className="flex items-center gap-2 px-4 py-2.5 border-t border-(--border)">
          <Button size="sm" className="ml-auto" onClick={onClose}>{t('worldmenu.cancel')}</Button>
          <Button variant="primary" size="sm" onClick={() => void submit()} disabled={!canCreate}>
            {busy ? t('worldmenu.creating') : t('worldmenu.submit')}
          </Button>
        </div>
      </div>
    </div>
  );
}
