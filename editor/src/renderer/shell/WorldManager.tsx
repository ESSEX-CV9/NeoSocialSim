import { useCallback, useEffect, useState } from 'react';
import { Button, Checkbox, useI18n } from '@socialsim/ui';
import { useActiveWorld } from '../hooks/useActiveWorld.js';
import { refreshWorldPresence } from '../state/world-presence.js';
import { infoOn } from '../state/info-store.js';

/**
 * 世界管理面板件（总览内）：列全部世界可切换（激活），底部「新建世界」开创建对话框。
 * 从顶栏下放到总览（左上角改只读信息）；全经编辑器后端代理社交站 admin，
 * 激活后 useActiveWorld 轮询在数秒内自动更新顶栏。
 */

interface WorldRow { id: string; name: string; description?: string }

const LOCALES = [{ v: 'zh-CN', l: '中文' }, { v: 'en', l: 'English' }] as const;
const RATINGS = ['safe', 'all'] as const;

export function WorldManager() {
  const { t } = useI18n();
  const backend = window.editor.backendUrl;
  const activeId = useActiveWorld().id;
  const [worlds, setWorlds] = useState<WorldRow[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<WorldRow | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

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
    void loadWorlds();
  }, [loadWorlds]);

  const activate = async (id: string): Promise<void> => {
    setBusy(id);
    try {
      const r = await fetch(`${backend}/api/worlds/${encodeURIComponent(id)}/activate`, { method: 'POST' });
      if (!r.ok) { const j = (await r.json().catch(() => ({}))) as { error?: string }; setErr(j.error ?? t('worldmenu.activateFail', { status: r.status })); return; }
      setErr(null);
      refreshWorldPresence(); // 激活后立刻反映到面板区（无世界空状态→真面板）
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="rounded-xl border border-(--border) bg-(--surface) p-3 mb-4">
      <div className="flex items-center gap-2 mb-2">
        <i className="ri-earth-line text-(--accent)" />
        <span className="text-sm font-semibold">{t('worldmenu.manage.title')}</span>
        <Button size="sm" icon="ri-refresh-line" className="ml-auto" onClick={() => void loadWorlds()} {...infoOn(t('worldmenu.refresh.info'))}>{t('worldmenu.refresh')}</Button>
        <Button variant="primary" size="sm" icon="ri-add-line" onClick={() => setCreating(true)} {...infoOn(t('worldmenu.create.info'))}>{t('worldmenu.create')}</Button>
      </div>
      {err && <p className="text-(--crit) text-xs mb-2">{err}</p>}
      {worlds === null ? (
        <p className="text-(--text-dim) text-xs py-2">{t('worldmenu.loading')}</p>
      ) : worlds.length === 0 ? (
        <p className="text-(--text-dim) text-xs py-2">{t('worldmenu.empty')}</p>
      ) : (
        <div className="flex flex-col gap-1">
          {worlds.map((w) => {
            const active = w.id === activeId;
            return (
              <div key={w.id} className={`flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs ${active ? 'border-(--accent)' : 'border-(--border)'}`}>
                <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: active ? 'var(--good)' : 'var(--border-2)' }} />
                <div className="min-w-0 flex-1">
                  <div className="font-semibold truncate">{w.id}</div>
                  <div className="text-(--text-dim) truncate">{w.name}</div>
                </div>
                {active ? (
                  <>
                    <span className="text-(--good) text-[10px] shrink-0">{t('worldmenu.active')}</span>
                    {/* 活动世界不给删：禁用态吃不到 hover（pointer-events:none），说明挂外层 span 上 */}
                    <span {...infoOn(t('worldmenu.delete.activeInfo'))}>
                      <Button variant="danger" size="sm" icon="ri-delete-bin-line" disabled />
                    </span>
                  </>
                ) : (
                  <>
                    <Button size="sm" icon="ri-play-line" disabled={busy === w.id} onClick={() => void activate(w.id)} {...infoOn(t('worldmenu.activate.info'))}>
                      {t('worldmenu.activate')}
                    </Button>
                    <Button variant="danger" size="sm" icon="ri-delete-bin-line" onClick={() => setDeleting(w)} {...infoOn(t('worldmenu.delete.info'))} />
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}
      {creating && <CreateWorldDialog onClose={() => setCreating(false)} onCreated={() => { setCreating(false); void loadWorlds(); }} />}
      {deleting && <DeleteWorldDialog world={deleting} onClose={() => setDeleting(null)} onDeleted={() => { setDeleting(null); void loadWorlds(); }} />}
    </div>
  );
}

/** 删除世界确认对话框：整个世界文件夹不可恢复地删除，要求输入世界 id 才允许确认（GitHub 删仓库式）。 */
function DeleteWorldDialog({ world, onClose, onDeleted }: { world: WorldRow; onClose: () => void; onDeleted: () => void }) {
  const { t } = useI18n();
  const backend = window.editor.backendUrl;
  const [typed, setTyped] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const match = typed.trim() === world.id;

  const submit = async (): Promise<void> => {
    setBusy(true);
    try {
      const r = await fetch(`${backend}/api/worlds/${encodeURIComponent(world.id)}`, { method: 'DELETE' });
      if (!r.ok) {
        const j = (await r.json().catch(() => ({}))) as { error?: string };
        setErr(j.error ?? t('worldmenu.delete.fail', { status: r.status }));
        return;
      }
      onDeleted();
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/60 pt-16">
      <div className="w-full max-w-md rounded-xl border border-(--border) bg-(--surface) shadow-xl text-xs">
        <div className="flex items-center gap-2 px-4 py-2.5 border-b border-(--border)">
          <i className="ri-delete-bin-line text-(--crit)" />
          <span className="font-semibold text-sm">{t('worldmenu.delete.title')}</span>
          <button onClick={onClose} className="ml-auto text-(--text-dim) hover:text-(--text) cursor-pointer"><i className="ri-close-line text-base" /></button>
        </div>
        <div className="px-4 py-3 flex flex-col gap-2.5">
          <p className="m-0 leading-relaxed">{t('worldmenu.delete.warn', { name: world.name || world.id })}</p>
          <label className="flex flex-col gap-1">
            <span className="text-(--text-dim)">{t('worldmenu.delete.typeToConfirm', { id: world.id })}</span>
            <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={world.id} spellCheck={false} className="ui-input w-full font-mono" />
          </label>
          {err && <p className="m-0 text-(--crit)">{err}</p>}
        </div>
        <div className="flex items-center gap-2 px-4 py-2.5 border-t border-(--border)">
          <Button size="sm" className="ml-auto" onClick={onClose}>{t('worldmenu.cancel')}</Button>
          <Button variant="danger" size="sm" onClick={() => void submit()} disabled={!match || busy}>
            {busy ? t('worldmenu.delete.busy') : t('worldmenu.delete.confirm')}
          </Button>
        </div>
      </div>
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

  // 与服务端 WORLD_ID_PATTERN 同规则（server/src/core/world/world-manager.ts）：2–50 字符。
  const idValid = /^[a-z0-9][a-z0-9-]{1,49}$/.test(id);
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
      refreshWorldPresence(); // 新建+激活后立刻反映到面板区
      onCreated();
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    // 不绑背景点击关闭——建世界要填一堆字段，点空白误触关掉太容易；只用右上角 ✕ / 取消 关。
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/60 pt-16">
      <div className="w-full max-w-md rounded-xl border border-(--border) bg-(--surface) shadow-xl text-xs">
        <div className="flex items-center gap-2 px-4 py-2.5 border-b border-(--border)">
          <i className="ri-earth-line text-(--accent)" />
          <span className="font-semibold text-sm">{t('worldmenu.create')}</span>
          <button onClick={onClose} className="ml-auto text-(--text-dim) hover:text-(--text) cursor-pointer"><i className="ri-close-line text-base" /></button>
        </div>
        <div className="px-4 py-3 flex flex-col gap-2.5">
          <label className="flex flex-col gap-1">
            <span className="text-(--text-dim)">{t('worldmenu.field.id')}</span>
            <input value={id} onChange={(e) => setId(e.target.value)} placeholder="tide" spellCheck={false} className={`ui-input w-full font-mono ${id && !idValid ? 'border-(--crit)' : ''}`} />
            {id && !idValid && <span className="text-(--crit) text-[11px]">{t('worldmenu.field.id.invalid')}</span>}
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
          <Checkbox checked={activate} onChange={setActivate} className="text-(--text-dim)">
            {t('worldmenu.activateNow')}
          </Checkbox>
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
