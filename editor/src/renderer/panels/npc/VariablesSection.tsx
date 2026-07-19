import { useEffect, useMemo, useState } from 'react';
import { Button, useI18n } from '@socialsim/ui';
import type {
  CharacterVariablesFile,
  NpcVariableValue,
  VariableCard,
  VariableCardOverride,
  VariableChangeEntry,
} from '@socialsim/shared';
import { api } from './ui.js';
import { useVariables, reloadVariables } from '../../state/variables-bus.js';
import { VariableCardEditor } from '../variables/VariableCardEditor.js';
import { OverrideEditor } from '../variables/OverrideEditor.js';
import { NewVariableModal } from '../variables/NewVariableModal.js';
import { buildVarKnownRefs, type CardLite } from '../variables/varcard-utils.js';

/**
 * NPC 变量页的运行值区（取代旧「参数现值」区）：这个角色可见的运行时变量 —— 现值可改 + 卡归属 + 值变化流水；
 * 每张世界/出厂卡可对本角色「重写」（候选值/初始值/更新规则/每档话术），私有卡可新建与编辑；底部角色级补充说明。
 * 值现值走 /api/npc-vars(/set)（单写者=模拟器）；重写与私有卡走 /api/npc-variables/:handle；流水走 /api/var-log。
 */

export function VariablesSection({ handle, vars, onReloadValues }: {
  handle: string;
  vars: NpcVariableValue[];
  onReloadValues: () => void;
}) {
  const { t } = useI18n();
  const { view } = useVariables();
  const [file, setFile] = useState<CharacterVariablesFile>({ overrides: {}, cards: {}, extra: '' });
  const [extraDraft, setExtraDraft] = useState<string | null>(null);
  const [extraMsg, setExtraMsg] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ kind: 'override' | 'private'; key: string } | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  const [logKey, setLogKey] = useState<string | null>(null);

  useEffect(() => { void reloadVariables(); }, []);
  async function loadFile(): Promise<void> {
    try {
      const r = await api(`/api/npc-variables/${encodeURIComponent(handle)}`, 'GET');
      const d = (await r.json().catch(() => ({}))) as CharacterVariablesFile;
      setFile({ overrides: d.overrides ?? {}, cards: d.cards ?? {}, extra: d.extra ?? '' });
      setExtraDraft(null);
    } catch { /* 保持旧值 */ }
  }
  useEffect(() => { void loadFile(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [handle]);

  const knownRefs = useMemo(() => {
    const lite: CardLite[] = [];
    for (const [k, c] of [...Object.entries(view?.global ?? {}), ...Object.entries(view?.world ?? {})]) {
      lite.push({ key: k, displayName: c.displayName ?? k, kind: c.kind, source: c.source === 'profile' || c.source === 'relation' ? c.source : 'runtime' });
    }
    for (const [k, c] of Object.entries(file.cards ?? {})) {
      lite.push({ key: k, displayName: c.displayName ?? k, kind: c.kind, source: 'runtime' });
    }
    return buildVarKnownRefs(lite);
  }, [view, file.cards]);

  /** 某 key 的出厂/世界基卡（重写编辑用；私有卡的"基卡"就是它自己）。 */
  function baseCard(key: string): VariableCard | undefined {
    return view?.world[key] ?? view?.global[key];
  }

  async function setValue(key: string, value: number | string): Promise<string | null> {
    const res = await api('/api/npc-vars/set', 'POST', { handle, key, value });
    const d = (await res.json().catch(() => ({}))) as { ok?: boolean; value?: number | string; error?: string };
    if (res.ok && d.ok) { onReloadValues(); return null; }
    return d.error ?? t('npc.vars.setFail', { status: res.status });
  }

  async function saveFile(next: CharacterVariablesFile): Promise<string | null> {
    const res = await api(`/api/npc-variables/${encodeURIComponent(handle)}`, 'PUT', next);
    if (!res.ok) { const j = (await res.json().catch(() => ({}))) as { error?: string }; return j.error ?? t('npc.vars.saveFail', { status: res.status }); }
    await loadFile();
    onReloadValues();
    return null;
  }

  async function saveOverride(key: string, ov: VariableCardOverride): Promise<string | null> {
    const overrides = { ...(file.overrides ?? {}) };
    if (Object.keys(ov).length) overrides[key] = ov; else delete overrides[key];
    return saveFile({ overrides, cards: file.cards ?? {}, extra: extraDraft ?? file.extra ?? '' });
  }
  async function clearOverride(key: string): Promise<void> {
    const overrides = { ...(file.overrides ?? {}) };
    delete overrides[key];
    await saveFile({ overrides, cards: file.cards ?? {}, extra: extraDraft ?? file.extra ?? '' });
    setEditing(null);
  }
  async function savePrivate(key: string, card: VariableCard): Promise<string | null> {
    const cards = { ...(file.cards ?? {}), [key]: card };
    return saveFile({ overrides: file.overrides ?? {}, cards, extra: extraDraft ?? file.extra ?? '' });
  }
  async function deletePrivate(key: string): Promise<void> {
    const cards = { ...(file.cards ?? {}) };
    delete cards[key];
    await saveFile({ overrides: file.overrides ?? {}, cards, extra: extraDraft ?? file.extra ?? '' });
    setEditing(null);
  }

  async function saveExtra(): Promise<void> {
    const err = await saveFile({ overrides: file.overrides ?? {}, cards: file.cards ?? {}, extra: extraDraft ?? file.extra ?? '' });
    setExtraMsg(err ?? t('npc.vars.extraSaved'));
  }

  // 私有卡也在 vars 里（source=runtime），单独列表用于「编辑/删私有卡」入口。
  const privateKeys = Object.keys(file.cards ?? {});
  const extra = extraDraft ?? file.extra ?? '';

  // ── 弹层：重写编辑 / 私有卡编辑 ──
  if (editing?.kind === 'override') {
    const base = baseCard(editing.key);
    if (base) {
      return (
        <div className="p-3 space-y-2">
          <button className="text-(--accent) text-xs cursor-pointer" onClick={() => setEditing(null)}><i className="ri-arrow-left-line" /> {t('npc.vars.backToList')}</button>
          <OverrideEditor
            base={base}
            override={file.overrides?.[editing.key] ?? {}}
            hasOverride={!!file.overrides?.[editing.key]}
            onSave={(ov) => saveOverride(editing.key, ov)}
            onClear={() => clearOverride(editing.key)}
          />
        </div>
      );
    }
  }
  if (editing?.kind === 'private') {
    const card = file.cards?.[editing.key];
    if (card) {
      return (
        <div className="p-3 space-y-2">
          <button className="text-(--accent) text-xs cursor-pointer" onClick={() => setEditing(null)}><i className="ri-arrow-left-line" /> {t('npc.vars.backToList')}</button>
          <VariableCardEditor
            card={card}
            origin="private"
            source="runtime"
            knownRefs={knownRefs}
            showAppliesTo={false}
            deletable
            onSave={(next) => savePrivate(editing.key, next)}
            onDelete={() => deletePrivate(editing.key)}
          />
        </div>
      );
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <span className="font-semibold text-xs">{t('npc.vars.header')}</span>
        <Button size="sm" icon="ri-refresh-line" onClick={onReloadValues}>{t('npc.vars.refresh')}</Button>
        <Button size="sm" icon="ri-add-line" className="ml-auto" onClick={() => setNewOpen(true)}>{t('npc.vars.newPrivate')}</Button>
      </div>

      {!vars.length && <p className="text-(--text-dim) text-[11px]">{t('npc.vars.empty')}</p>}
      <div className="space-y-1">
        {vars.map((v) => (
          <VarRow
            key={v.key}
            v={v}
            hasOverride={!!file.overrides?.[v.key]}
            logOpen={logKey === v.key}
            handle={handle}
            onSet={setValue}
            onEdit={() => setEditing(v.origin === 'private' ? { kind: 'private', key: v.key } : { kind: 'override', key: v.key })}
            onToggleLog={() => setLogKey(logKey === v.key ? null : v.key)}
          />
        ))}
      </div>

      {privateKeys.length > 0 && (
        <div className="text-[11px] text-(--text-dim)">{t('npc.vars.privateNote', { n: privateKeys.length })}</div>
      )}

      {/* 角色级补充说明 */}
      <div className="border-t border-(--border) pt-2">
        <div className="flex items-center gap-2 mb-1">
          <span className="text-[11px] text-(--text-dim) tracking-wide">{t('npc.vars.extraHeader')}</span>
          <Button size="sm" icon="ri-save-line" className="ml-auto" disabled={extraDraft === null || extraDraft === (file.extra ?? '')} onClick={() => void saveExtra()}>{t('npc.vars.extraSave')}</Button>
          {extraMsg && <span className="text-[11px] text-(--text-dim)">{extraMsg}</span>}
        </div>
        <textarea className="ui-input w-full min-h-14 resize-y" placeholder={t('npc.vars.extraPh')} value={extra} onChange={(e) => setExtraDraft(e.target.value)} />
      </div>

      {newOpen && (
        <NewVariableModal
          titleKey="npc.vars.newPrivate.title"
          takenKeys={[...privateKeys, ...vars.map((v) => v.key)]}
          onCreate={(key, card) => { setNewOpen(false); void savePrivate(key, card).then((err) => { if (!err) setEditing({ kind: 'private', key }); }); }}
          onClose={() => setNewOpen(false)}
        />
      )}
    </div>
  );
}

/** 一行运行时变量：现值可改（数值输入 / 文本下拉 / 派生只读）+ 卡归属 + 重写/编辑入口 + 流水展开。 */
function VarRow({ v, hasOverride, logOpen, handle, onSet, onEdit, onToggleLog }: {
  v: NpcVariableValue;
  hasOverride: boolean;
  logOpen: boolean;
  handle: string;
  onSet: (key: string, value: number | string) => Promise<string | null>;
  onEdit: () => void;
  onToggleLog: () => void;
}) {
  const { t } = useI18n();
  const isEnum = v.kind === 'enum';
  const editable = v.kind === 'cumulative' || isEnum;
  const shown = v.value === null ? '' : typeof v.value === 'string' ? v.value : String(Math.round(v.value * 100) / 100);
  const [val, setVal] = useState(shown);
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => { setVal(shown); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [shown]);
  const dirty = v.kind === 'cumulative' && val.trim() !== shown;

  return (
    <div className="border border-(--border) rounded-lg px-2 py-1.5 bg-(--surface)">
      <div className="flex items-center gap-2 flex-wrap">
        <span className="text-(--text-dim) text-[11px] w-24 shrink-0 truncate" title={v.key}>{v.displayName}</span>
        {isEnum ? (
          (v.values ?? []).length ? (
            <select className="ui-input" value={shown} disabled={saving}
              onChange={(e) => { setSaving(true); setErr(null); void onSet(v.key, e.target.value).then((er) => setErr(er)).finally(() => setSaving(false)); }}>
              {(v.values ?? []).map((o) => <option key={o} value={o}>{o}</option>)}
              {shown && !(v.values ?? []).includes(shown) && <option value={shown}>{shown}</option>}
            </select>
          ) : (
            <>
              <input className="ui-input w-44" value={val} disabled={saving} placeholder={t('npc.vars.freeText.ph')}
                onChange={(e) => { setVal(e.target.value); setErr(null); }} />
              {val.trim() !== shown && (
                <Button size="sm" icon="ri-check-line" disabled={saving || !val.trim()}
                  onClick={() => { setSaving(true); void onSet(v.key, val.trim()).then((e2) => setErr(e2)).finally(() => setSaving(false)); }}>
                  {t('npc.vars.write')}
                </Button>
              )}
            </>
          )
        ) : (
          <>
            <input className="ui-input w-20" value={val} disabled={!editable} onChange={(e) => { setVal(e.target.value); setErr(null); }} />
            <span className="text-(--text-dim) text-[10px] shrink-0">{v.range[0]}–{v.range[1]}</span>
            {v.kind === 'derived' && <span className="text-(--text-dim) text-[10px]">{t('npc.vars.computed')}</span>}
            {dirty && (
              <Button size="sm" icon="ri-check-line" disabled={saving || !Number.isFinite(Number(val))}
                onClick={() => { setSaving(true); void onSet(v.key, Number(val)).then((e) => setErr(e)).finally(() => setSaving(false)); }}>
                {t('npc.vars.write')}
              </Button>
            )}
          </>
        )}
        <span className="text-[10px] text-(--text-faint) border border-(--border) rounded px-1">{t(`variables.origin.${v.origin}`)}</span>
        {hasOverride && v.origin !== 'private' && <span className="text-[10px] text-(--warn) border border-(--warn) rounded px-1">{t('variables.tag.overridden')}</span>}
        <div className="ml-auto flex items-center gap-1.5">
          <button className="text-(--accent) text-[11px] cursor-pointer" onClick={onEdit}>
            {v.origin === 'private' ? t('npc.vars.editPrivate') : t('npc.vars.override')}
          </button>
          <button className="text-(--text-dim) hover:text-(--text) text-[11px] cursor-pointer" onClick={onToggleLog}>
            <i className={logOpen ? 'ri-arrow-down-s-line' : 'ri-arrow-right-s-line'} /> {t('npc.vars.log')}
          </button>
        </div>
        {err && <span className="text-(--crit) text-[10px] w-full">{err}</span>}
      </div>
      {logOpen && <VarLog handle={handle} varKey={v.key} />}
    </div>
  );
}

/** 值变化流水（点开某变量拉最近若干条，新的在前）。 */
function VarLog({ handle, varKey }: { handle: string; varKey: string }) {
  const { t } = useI18n();
  const [entries, setEntries] = useState<VariableChangeEntry[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void api('/api/var-log', 'POST', { handle, key: varKey, limit: 40 })
      .then(async (r) => {
        const d = (await r.json().catch(() => ({}))) as { entries?: VariableChangeEntry[]; error?: string };
        if (!alive) return;
        if (d.error) setErr(d.error); else setEntries(d.entries ?? []);
      })
      .catch((e) => { if (alive) setErr(String(e)); });
    return () => { alive = false; };
  }, [handle, varKey]);

  const fmtVal = (x: number | string | null): string => (x === null ? '—' : typeof x === 'number' ? String(Math.round(x * 100) / 100) : `「${x}」`);
  return (
    <div className="mt-1.5 border-t border-(--border) pt-1.5 space-y-0.5">
      {err && <div className="text-(--crit) text-[10px]">{err}</div>}
      {entries && !entries.length && <div className="text-(--text-dim) text-[10px]">{t('npc.vars.log.empty')}</div>}
      {(entries ?? []).map((e, i) => (
        <div key={i} className="flex items-center gap-2 text-[10px] text-(--text-dim)">
          <span className="tabular-nums shrink-0">{new Date(e.atSim).toLocaleString()}</span>
          <span className="border border-(--border) rounded px-1 shrink-0">{t(`npc.vars.hand.${e.hand}`)}</span>
          <span className="text-(--text)">{fmtVal(e.before)} → {fmtVal(e.after)}</span>
          {e.note && <span className="truncate">· {e.note}</span>}
        </div>
      ))}
    </div>
  );
}
