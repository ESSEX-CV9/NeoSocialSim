import { useEffect, useMemo, useState } from 'react';
import { Button, useI18n } from '@socialsim/ui';
import type {
  CharacterVariablesFile,
  NpcVariableValue,
  PersonaBand,
  VariableCard,
  VariableCardOverride,
  VariableChangeEntry,
} from '@socialsim/shared';
import { api } from './ui.js';
import { useVariables, reloadVariables } from '../../state/variables-bus.js';
import { VariableCardEditor } from '../variables/VariableCardEditor.js';
import { NewVariableModal } from '../variables/NewVariableModal.js';
import { Ruler } from '../variables/Ruler.js';
import { BandEditor } from '../bridge/BandEditor.js';
import { buildVarKnownRefs, type CardLite } from '../variables/varcard-utils.js';

/**
 * NPC 变量页的运行值区（取代旧「参数现值」区）：这个角色可见的运行时变量 —— 现值可改 + 卡归属 + 值变化流水；
 * 每张世界/出厂卡可对本角色「重写」（候选值/初始值/更新规则/每档话术），私有卡可新建与编辑；底部角色级补充说明。
 * 值现值走 /api/npc-vars(/set)（单写者=模拟器）；重写与私有卡走 /api/npc-variables/:handle；流水走 /api/var-log。
 */

const deepEq = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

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
    return saveFile({ overrides, cards: file.cards ?? {}, extra: file.extra ?? '' });
  }
  async function clearOverride(key: string): Promise<void> {
    const overrides = { ...(file.overrides ?? {}) };
    delete overrides[key];
    await saveFile({ overrides, cards: file.cards ?? {}, extra: file.extra ?? '' });
    setEditing(null);
  }
  async function savePrivate(key: string, card: VariableCard): Promise<string | null> {
    const cards = { ...(file.cards ?? {}), [key]: card };
    return saveFile({ overrides: file.overrides ?? {}, cards, extra: file.extra ?? '' });
  }
  async function deletePrivate(key: string): Promise<void> {
    const cards = { ...(file.cards ?? {}) };
    delete cards[key];
    await saveFile({ overrides: file.overrides ?? {}, cards, extra: file.extra ?? '' });
    setEditing(null);
  }

  async function saveExtra(): Promise<void> {
    const err = await saveFile({ overrides: file.overrides ?? {}, cards: file.cards ?? {}, extra: extraDraft ?? '' });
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
          <Button size="sm" icon="ri-save-line" className="ml-auto" onClick={() => void saveExtra()}>{t('npc.vars.extraSave')}</Button>
          {extraMsg && <span className="text-[11px] text-(--text-dim)">{extraMsg}</span>}
        </div>
        <textarea className="ui-input w-full min-h-14 resize-y" placeholder={t('npc.vars.extraPh')} value={extra} onChange={(e) => setExtraDraft(e.target.value)} />
      </div>

      {newOpen && (
        <NewVariableModal
          titleKey="npc.vars.newPrivate.title"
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

// ─── 重写编辑器（对出厂/世界卡的角色级重写，产 VariableCardOverride）───

interface OvDraft {
  valuesText: string;
  baseline: string;
  updateHint: string;
  bands: PersonaBand[];
}

function parseValues(text: string): string[] {
  return [...new Set(text.split(/[,，、]/).map((v) => v.trim()).filter(Boolean))];
}

function OverrideEditor({ base, override, hasOverride, onSave, onClear }: {
  base: VariableCard;
  override: VariableCardOverride;
  hasOverride: boolean;
  onSave: (ov: VariableCardOverride) => Promise<string | null>;
  onClear: () => Promise<void>;
}) {
  const { t } = useI18n();
  const isEnum = base.kind === 'enum';
  const baseValues = base.values ?? [];
  const baseBands = base.bands ?? [];
  const [d, setD] = useState<OvDraft>(() => ({
    valuesText: (override.values ?? baseValues).join('，'),
    baseline: override.baseline !== undefined ? String(override.baseline) : typeof base.baseline === 'string' || typeof base.baseline === 'number' ? String(base.baseline) : '',
    updateHint: override.updateHint ?? base.updateHint ?? '',
    // 数值卡：以基卡分档为草稿整组编辑；文本卡：只列本角色重写的值档（按值合并）。
    bands: override.bands ?? (isEnum ? [] : baseBands),
  }));
  const [bandIdx, setBandIdx] = useState(0);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (p: Partial<OvDraft>): void => setD((prev) => ({ ...prev, ...p }));
  const range: [number, number] = Array.isArray(base.range) ? [base.range[0] ?? 0, base.range[1] ?? 100] : [0, 100];
  const values = isEnum ? parseValues(d.valuesText) : [];

  function build(): VariableCardOverride {
    const ov: VariableCardOverride = {};
    if (isEnum) {
      const v = parseValues(d.valuesText);
      if (!deepEq(v, baseValues)) ov.values = v;
    }
    const baseBaselineStr = typeof base.baseline === 'string' || typeof base.baseline === 'number' ? String(base.baseline) : '';
    if (d.baseline.trim() !== baseBaselineStr) {
      const n = Number(d.baseline);
      if (d.baseline.trim() !== '') ov.baseline = isEnum ? d.baseline.trim() : Number.isFinite(n) && String(n) === d.baseline.trim() ? n : d.baseline.trim();
    }
    if (base.llmAdjustable && d.updateHint.trim() !== (base.updateHint ?? '').trim() && d.updateHint.trim()) ov.updateHint = d.updateHint.trim();
    if (isEnum) { if (d.bands.length) ov.bands = d.bands; }
    else if (!deepEq(d.bands, baseBands)) ov.bands = d.bands;
    return ov;
  }

  async function save(): Promise<void> { setBusy(true); setMsg(null); const err = await onSave(build()); setMsg(err ?? t('npc.vars.override.saved')); setBusy(false); }

  function addBand(): void {
    if (isEnum) return;
    const [lo, hi] = range;
    if (!d.bands.length) { set({ bands: [{ min: lo, max: hi, behavior: '' }] }); setBandIdx(0); return; }
    let wi = 0, wspan = -1;
    d.bands.forEach((b, i) => { const span = (b.max ?? hi) - (b.min ?? lo); if (span > wspan) { wspan = span; wi = i; } });
    const w = d.bands[wi]!;
    const mid = hi - lo <= 1 ? Math.round((((w.min ?? lo) + (w.max ?? hi)) / 2) * 100) / 100 : Math.round(((w.min ?? lo) + (w.max ?? hi)) / 2);
    const next = [...d.bands];
    next[wi] = { ...w, max: mid };
    next.splice(wi + 1, 0, { min: mid, max: w.max ?? hi, behavior: '' });
    set({ bands: next }); setBandIdx(wi + 1);
  }

  const band = d.bands[bandIdx];
  const row = 'flex items-center gap-2 flex-wrap';
  const lab = 'w-24 shrink-0 text-[11px] text-(--text-dim)';

  return (
    <div className="flex flex-col gap-3 text-(--text)">
      <div className="flex items-baseline gap-2 flex-wrap">
        <span className="text-base font-bold">{base.displayName ?? base.key}</span>
        <span className="text-[11px] text-(--text-dim) font-mono">{base.key}</span>
        <span className="text-[11px] text-(--text-dim)">{t('npc.vars.override.title')}</span>
        <div className="ml-auto flex items-center gap-2">
          <Button variant="primary" size="sm" icon="ri-save-line" disabled={busy} onClick={() => void save()}>{t('npc.vars.override.save')}</Button>
          {hasOverride && <Button size="sm" disabled={busy} onClick={() => void onClear()}>{t('npc.vars.override.clear')}</Button>}
        </div>
      </div>
      <div className="text-[11px] text-(--text-dim)">{t('npc.vars.override.hint')}</div>
      {msg && <div className="text-[11px] text-(--text-dim)">{msg}</div>}

      <div className="border border-(--border) rounded-[10px] bg-(--surface) px-3 py-2.5 space-y-2">
        {isEnum && (
          <div className={row}>
            <span className={lab}>{t('variables.def.enumValues')}</span>
            <input className="ui-input flex-1" value={d.valuesText} onChange={(e) => set({ valuesText: e.target.value })} />
          </div>
        )}
        <div className={row}>
          <span className={lab}>{isEnum ? t('variables.def.enumBaseline') : t('variables.def.baseline')}</span>
          {isEnum ? (
            <select className="ui-input" value={d.baseline} onChange={(e) => set({ baseline: e.target.value })}>
              <option value="">{t('variables.def.enumBaseline.first')}</option>
              {values.map((v) => <option key={v} value={v}>{v}</option>)}
            </select>
          ) : (
            <input className="ui-input flex-1 font-mono" value={d.baseline} onChange={(e) => set({ baseline: e.target.value })} />
          )}
        </div>
        {base.llmAdjustable && (
          <div className={`${row} items-start`}>
            <span className={`${lab} pt-1`}>{t('variables.def.updateHint')}</span>
            <textarea className="ui-input flex-1 min-h-12" placeholder={t('variables.def.updateHint.ph')} value={d.updateHint} onChange={(e) => set({ updateHint: e.target.value })} />
          </div>
        )}
      </div>

      {/* 每档话术 */}
      <div className="space-y-2">
        <div className="flex items-center gap-2">
          <span className="text-[11px] text-(--text-dim) tracking-wide">{t('variables.bands.header')}</span>
          {!isEnum && <Button size="sm" icon="ri-add-line" className="ml-auto" onClick={addBand}>{t('variables.bands.add')}</Button>}
        </div>
        {isEnum && (
          <div className="flex flex-wrap items-center gap-1.5">
            {values.map((v) => {
              const bi = d.bands.findIndex((b) => b.value === v);
              const inBase = baseBands.some((b) => b.value === v);
              const on = bi >= 0 && bi === bandIdx;
              return (
                <button
                  key={v}
                  className={`px-2.5 py-1 rounded-lg border text-xs cursor-pointer transition-colors ${bi >= 0 ? 'border-(--accent)' : 'border-dashed border-(--border) text-(--text-dim) hover:text-(--accent) hover:border-(--accent)'}`}
                  style={on ? { background: 'var(--grad-accent)', color: 'var(--accent-ink)', borderColor: 'transparent' } : bi >= 0 ? { color: 'var(--accent)' } : undefined}
                  title={inBase ? t('npc.vars.override.enumInBase') : t('npc.vars.override.enumNew')}
                  onClick={() => { if (bi >= 0) setBandIdx(bi); else { set({ bands: [...d.bands, { value: v, behavior: '' }] }); setBandIdx(d.bands.length); } }}
                >
                  {v}{inBase && bi < 0 ? ' ·' : ''}
                </button>
              );
            })}
            <span className="text-[11px] text-(--text-dim)">{t('npc.vars.override.enumChipHint')}</span>
          </div>
        )}
        {!isEnum && d.bands.length > 0 && (
          <Ruler bands={d.bands} range={range} selIdx={bandIdx} hitIdx={-1} readOnly={false} onSelect={setBandIdx} onChange={(b) => set({ bands: b })} />
        )}
        {d.bands.length === 0 ? (
          <div className="text-(--text-dim) text-[11px] py-2">{isEnum ? t('npc.vars.override.enumEmpty') : t('variables.bands.empty.numeric')}</div>
        ) : band ? (
          <BandEditor band={band} readOnly={false}
            onChange={(b) => set({ bands: d.bands.map((x, i) => (i === bandIdx ? b : x)) })}
            onDelete={() => { const next = d.bands.filter((_, j) => j !== bandIdx); set({ bands: next }); setBandIdx(Math.max(0, bandIdx - 1)); }} />
        ) : (
          <div className="text-(--text-dim) text-xs">{t('bridge.pickBand')}</div>
        )}
      </div>
    </div>
  );
}
