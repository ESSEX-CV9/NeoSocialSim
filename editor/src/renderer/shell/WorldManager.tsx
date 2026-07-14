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
  /** 正在导入/导出（'__import' 或世界 id）。 */
  const [transferBusy, setTransferBusy] = useState<string | null>(null);
  const [conflict, setConflict] = useState<{ id: string; path: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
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

  /** 导入 .world 世界包（path=null 弹选择框；newId=冲突后改名重试）。 */
  const runImport = async (path: string | null, newId: string | null = null): Promise<void> => {
    setTransferBusy('__import');
    setErr(null);
    setNotice(null);
    try {
      const r = await window.host.worldImport(path, newId);
      if ('conflict' in r && r.conflict) {
        setConflict({ id: r.id, path: r.path });
        return;
      }
      if ('error' in r) {
        setErr(r.error);
        return;
      }
      if ('ok' in r && r.ok) {
        setNotice(t('worldmenu.import.done', { id: r.id }));
        void loadWorlds();
      }
    } finally {
      setTransferBusy(null);
    }
  };

  /** 导出为 .world 世界包（活动世界会先停模拟器做一致性快照）。 */
  const runExport = async (id: string): Promise<void> => {
    setTransferBusy(id);
    setErr(null);
    setNotice(null);
    try {
      const r = await window.host.worldExport(id);
      if ('error' in r) setErr(r.error);
      else if ('ok' in r && r.ok) setNotice(t('worldmenu.export.done', { path: r.path }));
    } finally {
      setTransferBusy(null);
    }
  };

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
    // 面板整体是 .world 拖放目标：把世界包文件拖进来即导入。
    <div
      className="rounded-xl border border-(--border) bg-(--surface) p-3 mb-4"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        const f = e.dataTransfer.files?.[0];
        if (!f || !/\.(world|zip)$/i.test(f.name)) return;
        const p = window.editor.getPathForFile(f);
        if (p) void runImport(p);
      }}
    >
      <div className="flex flex-wrap items-center gap-2 mb-2">
        <i className="ri-earth-line text-(--accent)" />
        <span className="text-sm font-semibold">{t('worldmenu.manage.title')}</span>
        <Button size="sm" icon="ri-refresh-line" className="ml-auto" onClick={() => void loadWorlds()} {...infoOn(t('worldmenu.refresh.info'))}>{t('worldmenu.refresh')}</Button>
        <Button size="sm" icon="ri-folder-received-line" disabled={transferBusy === '__import'} onClick={() => void runImport(null)} {...infoOn(t('worldmenu.import.info'))}>
          {transferBusy === '__import' ? t('worldmenu.import.busy') : t('worldmenu.import')}
        </Button>
        <Button variant="primary" size="sm" icon="ri-add-line" onClick={() => setCreating(true)} {...infoOn(t('worldmenu.create.info'))}>{t('worldmenu.create')}</Button>
      </div>
      {err && <p className="text-(--crit) text-xs mb-2">{err}</p>}
      {notice && <p className="text-(--good) text-xs mb-2 break-all">{notice}</p>}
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
                    <Button size="sm" icon="ri-file-zip-line" disabled={transferBusy === w.id} onClick={() => void runExport(w.id)} {...infoOn(t('worldmenu.export.info'))} />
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
                    <Button size="sm" icon="ri-file-zip-line" disabled={transferBusy === w.id} onClick={() => void runExport(w.id)} {...infoOn(t('worldmenu.export.info'))} />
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
      {conflict && (
        <ImportConflictDialog
          id={conflict.id}
          onCancel={() => setConflict(null)}
          onConfirm={(newId) => {
            const p = conflict.path;
            setConflict(null);
            void runImport(p, newId);
          }}
        />
      )}
    </div>
  );
}

/** 导入 id 冲突对话框：本地已有同名世界，输入一个新 id 作为副本导入。 */
function ImportConflictDialog({ id, onCancel, onConfirm }: { id: string; onCancel: () => void; onConfirm: (newId: string) => void }) {
  const { t } = useI18n();
  const [newId, setNewId] = useState(`${id}-2`);
  const valid = /^[a-z0-9][a-z0-9-]{1,49}$/.test(newId);
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/60 pt-16">
      <div className="w-full max-w-md rounded-xl border border-(--border) bg-(--surface) shadow-xl text-xs">
        <div className="flex items-center gap-2 px-4 py-2.5 border-b border-(--border)">
          <i className="ri-folder-received-line text-(--accent)" />
          <span className="font-semibold text-sm">{t('worldmenu.import.conflict.title')}</span>
          <button onClick={onCancel} className="ml-auto text-(--text-dim) hover:text-(--text) cursor-pointer"><i className="ri-close-line text-base" /></button>
        </div>
        <div className="px-4 py-3 flex flex-col gap-2.5">
          <p className="m-0 leading-relaxed">{t('worldmenu.import.conflict.msg', { id })}</p>
          <input value={newId} onChange={(e) => setNewId(e.target.value)} spellCheck={false} className={`ui-input w-full font-mono ${newId && !valid ? 'border-(--crit)' : ''}`} />
          {newId && !valid && <p className="m-0 text-(--crit)">{t('worldmenu.field.id.invalid')}</p>}
        </div>
        <div className="flex items-center gap-2 px-4 py-2.5 border-t border-(--border)">
          <Button size="sm" className="ml-auto" onClick={onCancel}>{t('worldmenu.cancel')}</Button>
          <Button variant="primary" size="sm" onClick={() => onConfirm(newId.trim())} disabled={!valid}>
            {t('worldmenu.import.conflict.confirm')}
          </Button>
        </div>
      </div>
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
