import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Segmented, useI18n } from '@socialsim/ui';
import type { PanelProps } from '../types.js';
import {
  ALIGNMENT_NAMES,
  REL_NAMES,
  REL_RANGES,
  TRAIT_NAMES,
  type PersonaBand,
  type PersonaOverride,
  type PersonaOverrides,
  type PersonaPromptConfig,
} from '@socialsim/shared';
import { useNpcProfiles } from '../../state/npc-bus.js';
import { useFocusNpc, setFocusNpc } from '../../state/focus-store.js';
import { api, base } from '../npc/ui.js';
import { BandEditor } from './BandEditor.js';
import { DefCard } from './DefCard.js';
import { buildKnownRefs, traitRange, type RefEntry } from './expr-utils.js';

/**
 * 下行桥编辑面板（设计 docs/llm-layer/m5-editor-design.md §3.2；形态经 docs/下行桥编辑-mockup.html 迭代定型）：
 * 左=参数列表（中文名分组；角色作用域下关系区按"人"列条目——人是一级入口）；
 * 右=运作设置卡（注册表参数）+ 横标尺分档（选中档可拖边界）+ 档编辑区（档名/行为指导/结构化例帖/三字段/扩展段）。
 * 作用域：全局默认（写世界的"一般人"）/ 角色覆盖（维度级跟随/覆盖 + 对指定某人的专属关系档）。
 * 覆盖粒度=整条维度（数据模型如此：覆盖整条替换该维度的分档表）。
 * 已按重构重建表现层：设计系统组件 + 令牌 + 全 i18n；数据读写逻辑复用。
 */

type Group = 'alignment' | 'traits' | 'mood' | 'rel';
type RawEntry = Record<string, unknown>;

interface Item {
  group: Group;
  key: string;
  zh: string;
  range: [number, number];
  custom?: boolean;
  /** 枚举参数（文本档）：候选值。有此字段即枚举维度——标尺/试值滑块换成值签片。 */
  enumValues?: string[];
}

const deepCopy = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

export function BridgePanel(_props: PanelProps) {
  const { t } = useI18n();
  const { profiles } = useNpcProfiles();
  const [scope, setScope] = useState<'global' | 'npc'>('global');
  // 选中的角色走跨面板焦点 store——与 NPC 设计器同步（同工作区列表选谁，这里就编谁的材料）。
  const focusHandle = useFocusNpc();
  const handle = focusHandle ?? '';
  const [gcfg, setGcfg] = useState<PersonaPromptConfig | null>(null);
  const [ovAll, setOvAll] = useState<PersonaOverrides>({});
  const [relMap, setRelMap] = useState<Record<string, Record<string, PersonaBand[]>>>({});
  const [params, setParams] = useState<{ global: Record<string, RawEntry>; world: Record<string, RawEntry> } | null>(null);
  const [sel, setSel] = useState<{ group: Group; key: string }>({ group: 'mood', key: 'valence' });
  const [relTarget, setRelTarget] = useState('*');
  const [bandIdx, setBandIdx] = useState(0);
  const [tryV, setTryV] = useState<number | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pickOpen, setPickOpen] = useState(false);

  const GROUP_LABELS: Record<Group, string> = {
    alignment: t('bridge.group.alignment'),
    traits: t('bridge.group.traits'),
    mood: t('bridge.group.mood'),
    rel: t('bridge.group.rel'),
  };

  async function loadAll(): Promise<void> {
    try {
      const [g, o, p] = await Promise.all([
        api('/api/persona-prompt', 'GET').then((r) => r.json()) as Promise<PersonaPromptConfig>,
        api('/api/persona-overrides', 'GET').then((r) => r.json()) as Promise<PersonaOverrides>,
        api('/api/params', 'GET').then((r) => r.json()) as Promise<{ global: Record<string, RawEntry>; world: Record<string, RawEntry> }>,
      ]);
      setGcfg({ alignment: g.alignment ?? {}, traits: g.traits ?? {}, mood: g.mood ?? {}, rel: g.rel ?? {}, extra: g.extra ?? '' });
      setOvAll(o ?? {});
      setParams(p);
    } catch (e) {
      setMsg(t('bridge.loadFail', { e: String(e) }));
    }
  }
  async function reloadParams(): Promise<void> {
    try {
      setParams((await api('/api/params', 'GET').then((r) => r.json())) as never);
    } catch { /* 保持旧值 */ }
  }
  useEffect(() => { void loadAll(); }, []);
  useEffect(() => {
    if (!handle && profiles?.length) setFocusNpc(profiles[0]!.handle);
  }, [profiles, handle]);
  useEffect(() => {
    if (!handle) return;
    void api(`/api/relations/${encodeURIComponent(handle)}`, 'GET')
      .then((r) => r.json())
      .then((m) => setRelMap((m ?? {}) as never))
      .catch(() => setRelMap({}));
  }, [handle]);

  // ─── 参数清单（中文名分组） ───
  const items = useMemo<Item[]>(() => {
    const out: Item[] = [];
    for (const { key, zh } of ALIGNMENT_NAMES) out.push({ group: 'alignment', key, zh, range: [-100, 100] });
    for (const { key, zh } of TRAIT_NAMES) out.push({ group: 'traits', key, zh, range: traitRange(key) });
    if (params) {
      const keys = [...Object.keys(params.global), ...Object.keys(params.world).filter((k) => !(k in params.global))];
      for (const k of keys) {
        const merged = { ...params.global[k], ...params.world[k] } as RawEntry;
        const range = Array.isArray(merged.range) ? (merged.range as [number, number]) : [0, 100];
        const enumValues = merged.kind === 'enum' && Array.isArray(merged.values)
          ? (merged.values as unknown[]).filter((v): v is string => typeof v === 'string')
          : undefined;
        out.push({
          group: 'mood', key: k,
          zh: typeof merged.displayName === 'string' ? merged.displayName : k,
          range: enumValues ? [0, 0] : [range[0] ?? 0, range[1] ?? 100],
          custom: !(k in params.global),
          ...(enumValues ? { enumValues } : {}),
        });
      }
    }
    for (const { key, zh } of REL_NAMES) out.push({ group: 'rel', key, zh, range: REL_RANGES[key] ?? [-100, 100] });
    return out;
  }, [params]);
  const cur = items.find((x) => x.group === sel.group && x.key === sel.key) ?? items[0];

  // ─── 当前分档集（含跟随/覆盖语义） ───
  const ov: PersonaOverride = ovAll[handle] ?? {};
  const globalBands: PersonaBand[] = (gcfg?.[cur?.group ?? 'mood'] ?? {})[cur?.key ?? ''] ?? [];
  const isRel = cur?.group === 'rel';
  /** 编辑语境：global=改全局；follow=角色跟随全局（只读）；override=角色维度覆盖；target=对指定某人。 */
  const ctx: 'global' | 'follow' | 'override' | 'target' = scope === 'global'
    ? 'global'
    : isRel && relTarget !== '*'
      ? 'target'
      : (ov[cur?.group as 'alignment' | 'traits' | 'mood' | 'rel']?.[cur?.key ?? ''] ? 'override' : 'follow');
  const bands: PersonaBand[] = ctx === 'global'
    ? globalBands
    : ctx === 'target'
      ? relMap[relTarget]?.[cur?.key ?? ''] ?? []
      : ctx === 'override'
        ? ov[cur!.group as 'mood']![cur!.key]!
        : globalBands;
  const band = bands[bandIdx];

  function setBands(next: PersonaBand[]): void {
    if (!cur) return;
    if (ctx === 'global') {
      setGcfg((prev) => prev ? { ...prev, [cur.group]: { ...(prev[cur.group] ?? {}), [cur.key]: next } } : prev);
    } else if (ctx === 'target') {
      setRelMap((prev) => ({ ...prev, [relTarget]: { ...(prev[relTarget] ?? {}), [cur.key]: next } }));
    } else {
      setOvAll((prev) => {
        const mine: PersonaOverride = { ...(prev[handle] ?? {}) };
        const g = cur.group as 'alignment' | 'traits' | 'mood' | 'rel';
        mine[g] = { ...(mine[g] ?? {}), [cur.key]: next };
        return { ...prev, [handle]: mine };
      });
    }
  }
  function toOverride(): void {
    setBands(deepCopy(globalBands));
  }
  function clearOverride(): void {
    setOvAll((prev) => {
      const mine: PersonaOverride = { ...(prev[handle] ?? {}) };
      const g = cur!.group as 'mood';
      const dims = { ...(mine[g] ?? {}) };
      delete dims[cur!.key];
      if (Object.keys(dims).length) mine[g] = dims;
      else delete mine[g];
      return { ...prev, [handle]: mine };
    });
    setBandIdx(0);
  }

  // ─── 保存（按当前语境落到对应文件） ───
  async function save(): Promise<void> {
    setBusy(true);
    setMsg(null);
    try {
      let res: Response;
      if (ctx === 'global') res = await api('/api/persona-prompt', 'PUT', gcfg);
      else if (ctx === 'target') res = await api(`/api/relations/${encodeURIComponent(handle)}/${encodeURIComponent(relTarget)}`, 'PUT', relMap[relTarget] ?? {});
      else res = await api(`/api/persona-overrides/${encodeURIComponent(handle)}`, 'PUT', ovAll[handle] ?? {});
      setMsg(res.ok
        ? ctx === 'global' ? t('bridge.saved.global') : ctx === 'target' ? t('bridge.saved.target', { target: relTarget }) : t('bridge.saved.override')
        : t('bridge.saveFail', { status: res.status }));
    } catch (e) {
      setMsg(t('bridge.saveFail', { status: String(e) }));
    } finally {
      setBusy(false);
    }
  }

  // ─── 档操作 ───
  function addBand(): void {
    if (!cur) return;
    if (ctx === 'follow') { toOverride(); return; }
    // 枚举维度：给第一个还没写档的候选值开档（值签片也能加，这里兜「加一档」按钮语义）。
    if (cur.enumValues) {
      const used = new Set(bands.map((b) => b.value));
      const nextV = cur.enumValues.find((v) => !used.has(v));
      if (!nextV) return;
      setBands([...bands, { value: nextV, behavior: '' }]);
      setBandIdx(bands.length);
      return;
    }
    const [lo, hi] = cur.range;
    if (!bands.length) { setBands([{ min: lo, max: hi, behavior: '' }]); setBandIdx(0); return; }
    // 从数值最宽的一档中间切开
    let wi = 0;
    let wspan = -1;
    bands.forEach((b, i) => {
      const span = (b.max ?? hi) - (b.min ?? lo);
      if (span > wspan) { wspan = span; wi = i; }
    });
    const w = bands[wi]!;
    const wLo = w.min ?? lo;
    const wHi = w.max ?? hi;
    const mid = hi - lo <= 1 ? Math.round(((wLo + wHi) / 2) * 100) / 100 : Math.round((wLo + wHi) / 2);
    const next = [...bands];
    next[wi] = { ...w, max: mid };
    next.splice(wi + 1, 0, { min: mid, max: wHi, behavior: '' });
    setBands(next);
    setBandIdx(wi + 1);
  }
  function deleteBand(i: number): void {
    const next = bands.filter((_, j) => j !== i);
    setBands(next);
    setBandIdx(Math.max(0, i - 1));
  }

  const knownRefs: RefEntry[] = useMemo(
    () => buildKnownRefs(items.filter((x) => x.group === 'mood').map((x) => ({ zh: x.zh, key: x.key }))),
    [items],
  );

  if (!gcfg || !params || !cur) return <div className="p-3 text-sm text-(--text-dim)">{msg ?? t('bridge.loading')}</div>;

  const relTargets = Object.keys(relMap);
  const isEnumDim = !!cur.enumValues;
  const tryValue = tryV ?? (cur.range[0] + cur.range[1]) / 2;
  const hitIdx = isEnumDim
    ? -1
    : bands.findIndex((b) => b.value === undefined && tryValue >= (b.min ?? cur.range[0]) && tryValue <= (b.max ?? cur.range[1]));
  const mergedEntry = cur.group === 'mood' ? ({ ...params.global[cur.key], ...params.world[cur.key] } as RawEntry) : null;

  return (
    <div className="flex h-full text-(--text) text-sm">
      {/* ─── 左：参数列表 ─── */}
      <div className="w-56 shrink-0 border-r border-(--border) bg-(--glass-2) backdrop-blur-md overflow-y-auto py-2 flex flex-col">
        {(['alignment', 'traits', 'mood', 'rel'] as Group[]).map((g) => (
          <div key={g}>
            <div className="px-3 pt-2 pb-1 text-[11px] text-(--text-dim) tracking-wide">{GROUP_LABELS[g]}</div>
            {g === 'rel' && scope === 'npc' ? (
              <>
                {[{ id: '*', label: t('bridge.anyone'), fb: true }, ...relTargets.map((tg) => ({ id: tg, label: `@${tg}`, fb: false }))].map((tg) => {
                  const on = sel.group === 'rel' && relTarget === tg.id;
                  const has = tg.id === '*'
                    ? Object.values(ov.rel ?? {}).some((b) => !!b?.length)
                    : Object.values(relMap[tg.id] ?? {}).some((b) => !!b?.length);
                  return (
                    <div
                      key={tg.id}
                      className={`flex items-center gap-2 pl-6 pr-3 py-1.5 cursor-pointer transition-colors ${on ? 'text-(--accent)' : 'hover:bg-(--surface)'}`}
                      style={on ? { background: 'color-mix(in oklab, var(--accent) 14%, transparent)' } : undefined}
                      onClick={() => { setSel({ group: 'rel', key: 'affinity' }); setRelTarget(tg.id); setBandIdx(0); setTryV(null); }}
                    >
                      <span className="w-1.5 h-1.5 rounded-full shrink-0" style={has ? { background: 'var(--good)' } : { border: '1px solid var(--border)' }} />
                      <span className="flex-1 truncate text-xs">{tg.label}</span>
                      {tg.fb && <span className="text-[10px] text-(--text-faint) border border-(--border) rounded px-1">{t('bridge.fallbackTag')}</span>}
                    </div>
                  );
                })}
                <div
                  className="flex items-center gap-2 pl-6 pr-3 py-1.5 cursor-pointer text-(--accent) text-xs hover:bg-(--surface) transition-colors"
                  onClick={() => setPickOpen(true)}
                >
                  <span className="w-1.5 h-1.5 rounded-full border border-dashed border-(--accent) shrink-0" />
                  {t('bridge.pickSomeone')}
                </div>
              </>
            ) : (
              items.filter((x) => x.group === g).map((x) => {
                const on = sel.group === x.group && sel.key === x.key;
                const gb = (gcfg[x.group] ?? {})[x.key]?.length ?? 0;
                const ovHas = scope === 'npc' && !!ov[x.group as 'mood']?.[x.key];
                return (
                  <div
                    key={x.key}
                    className={`flex items-center gap-2 px-3 py-1.5 cursor-pointer transition-colors ${on ? 'text-(--accent)' : 'hover:bg-(--surface)'}`}
                    style={on ? { background: 'color-mix(in oklab, var(--accent) 14%, transparent)' } : undefined}
                    onClick={() => { setSel({ group: x.group, key: x.key }); setRelTarget('*'); setBandIdx(0); setTryV(null); }}
                  >
                    <span className="w-1.5 h-1.5 rounded-full shrink-0" style={ovHas ? { background: 'var(--warn)' } : gb ? { background: 'var(--good)' } : { border: '1px solid var(--border)' }} />
                    <span className="flex-1 truncate text-xs">
                      {x.zh}
                      {x.custom && <span className="ml-1 text-[10px] text-(--warn) border border-(--warn) rounded px-1">{t('bridge.customTag')}</span>}
                      {x.group === 'rel' && <span className="ml-1 text-[10px] text-(--text-faint) border border-(--border) rounded px-1">{t('bridge.genericTag')}</span>}
                    </span>
                    <span className="text-[10px] text-(--text-faint) font-mono">{x.key}</span>
                  </div>
                );
              })
            )}
          </div>
        ))}
        <div className="px-3 py-3 text-[11px] text-(--text-dim) leading-relaxed">
          {t('bridge.footer.pre')}<b className="text-(--text)">{t('bridge.footer.bold')}</b>{t('bridge.footer.post')}
        </div>
      </div>

      {/* ─── 右：工作区 ─── */}
      <div className="flex-1 min-w-0 overflow-y-auto">
        {/* 顶条：作用域 + 角色 + 保存 */}
        <div className="sticky top-0 z-10 bg-(--glass-2) backdrop-blur-md border-b border-(--border) px-3 py-2 flex items-center gap-2">
          <Segmented
            value={scope}
            onChange={(s) => { setScope(s); setBandIdx(0); }}
            options={[
              { value: 'global', label: t('bridge.scope.global') },
              { value: 'npc', label: t('bridge.scope.npc') },
            ]}
          />
          {scope === 'npc' && (
            <select className="ui-input" value={handle} onChange={(e) => { setFocusNpc(e.target.value); setRelTarget('*'); setBandIdx(0); }}>
              {(profiles ?? []).map((p) => <option key={p.handle} value={p.handle}>@{p.handle}</option>)}
            </select>
          )}
          <span className="text-[11px] text-(--text-dim)">
            {scope === 'global' ? t('bridge.scope.hint.global') : t('bridge.scope.hint.npc')}
          </span>
          <Button variant="primary" size="sm" className="ml-auto" disabled={busy || ctx === 'follow'} onClick={() => void save()}>
            {ctx === 'global' ? t('bridge.save.global') : ctx === 'target' ? t('bridge.save.target') : t('bridge.save.override')}
          </Button>
          {msg && <span className="text-[11px] text-(--text-dim)">{msg}</span>}
        </div>

        <div className="p-3 space-y-3">
          {/* 参数头 + 运作设置 */}
          <div className="flex items-baseline gap-2">
            <span className="text-base font-bold">{cur.zh}</span>
            <span className="text-[11px] text-(--text-dim) font-mono">{cur.key}</span>
            <span className="text-[11px] text-(--text-dim)">
              {isEnumDim ? t('bridge.enumLabel', { n: cur.enumValues!.length }) : t('bridge.rangeLabel', { lo: cur.range[0], hi: cur.range[1] })}
            </span>
            {!isEnumDim && <Button size="sm" icon="ri-add-line" className="ml-auto" onClick={addBand}>{t('bridge.addBand')}</Button>}
          </div>
          {cur.group === 'mood' && mergedEntry && (
            <DefCard
              paramKey={cur.key}
              merged={mergedEntry}
              isWorldEntry={cur.key in params.world}
              isCustom={!!cur.custom}
              knownRefs={knownRefs}
              onSaved={() => void reloadParams()}
            />
          )}
          {cur.group !== 'mood' && (
            <div className="text-[11px] text-(--text-dim)">
              {cur.group === 'rel'
                ? t('bridge.hint.rel')
                : cur.group === 'alignment'
                  ? t('bridge.hint.alignment')
                  : t('bridge.hint.traits')}
            </div>
          )}

          {/* 关系维度切换（角色作用域下左栏是"人"，维度在这里切） */}
          {isRel && scope === 'npc' && (
            <div className="flex items-center gap-2">
              <span className="text-[11px] text-(--text-dim)">{t('bridge.dimension')}</span>
              <Segmented
                value={sel.key}
                onChange={(k) => { setSel({ group: 'rel', key: k }); setBandIdx(0); setTryV(null); }}
                options={REL_NAMES.map((r) => ({ value: r.key, label: r.zh }))}
              />
            </div>
          )}

          {/* 关系语境行 */}
          {isRel && (
            <div className="text-[11px] text-(--text-dim)">
              {scope === 'global'
                ? t('bridge.rel.ctx.global')
                : relTarget === '*'
                  ? <>{t('bridge.rel.ctx.anyPre')}<b className="text-(--text)">{t('bridge.rel.ctx.anyBold', { handle })}</b>{t('bridge.rel.ctx.anyPost')}</>
                  : <>{t('bridge.rel.ctx.targetPre')}<b className="text-(--text)">{t('bridge.rel.ctx.targetBold', { handle, target: relTarget })}</b>{t('bridge.rel.ctx.targetPost')}</>}
            </div>
          )}

          {/* 跟随/覆盖开关（角色作用域、非指定对象） */}
          {scope === 'npc' && ctx !== 'target' && (
            <div className="flex items-center gap-2">
              <Segmented
                value={ctx === 'override' ? 'override' : 'follow'}
                onChange={(v) => (v === 'override' ? toOverride() : clearOverride())}
                options={[
                  { value: 'follow', label: t('bridge.followGlobal') },
                  { value: 'override', label: t('bridge.override') },
                ]}
              />
              {ctx === 'follow' && <span className="text-[11px] text-(--text-dim)">{t('bridge.follow.hint')}</span>}
            </div>
          )}

          {/* 枚举维度：值签片（有档=实心可选中；没档=虚框点击开档），代替标尺与试值滑块 */}
          {isEnumDim && (
            <div className="flex flex-wrap items-center gap-1.5">
              {cur.enumValues!.map((v) => {
                const bi = bands.findIndex((b) => b.value === v);
                const on = bi >= 0 && bi === bandIdx;
                return (
                  <button
                    key={v}
                    className={`px-2.5 py-1 rounded-lg border text-xs cursor-pointer transition-colors ${bi >= 0 ? 'border-(--accent)' : 'border-dashed border-(--border) text-(--text-dim) hover:text-(--accent) hover:border-(--accent)'}`}
                    style={on ? { background: 'var(--grad-accent)', color: 'var(--accent-ink)', borderColor: 'transparent' } : bi >= 0 ? { color: 'var(--accent)' } : undefined}
                    title={bi >= 0 ? t('bridge.enum.editTitle') : t('bridge.enum.addTitle')}
                    onClick={() => {
                      if (ctx === 'follow') { toOverride(); return; }
                      if (bi >= 0) setBandIdx(bi);
                      else { setBands([...bands, { value: v, behavior: '' }]); setBandIdx(bands.length); }
                    }}
                  >
                    {v}
                  </button>
                );
              })}
              <span className="text-[11px] text-(--text-dim)">{t('bridge.enum.hint')}</span>
            </div>
          )}

          {/* 标尺 + 试值（数值维度） */}
          {!isEnumDim && (
            <>
              <Ruler
                bands={bands}
                range={cur.range}
                selIdx={bandIdx}
                hitIdx={tryV === null ? -1 : hitIdx}
                readOnly={ctx === 'follow'}
                onSelect={setBandIdx}
                onChange={setBands}
              />
              <div className="flex items-center gap-2">
                <span className="text-[11px] text-(--text-dim) shrink-0">{t('bridge.tryValue')}</span>
                <input
                  type="range"
                  className="flex-1 accent-(--good)"
                  min={cur.range[0]} max={cur.range[1]} step={cur.range[1] - cur.range[0] <= 1 ? 0.01 : 1}
                  value={tryValue}
                  onChange={(e) => setTryV(Number(e.target.value))}
                />
                <span className="w-12 text-right tabular-nums text-xs" style={{ color: 'var(--good)' }}>
                  {cur.range[1] - cur.range[0] <= 1 ? tryValue.toFixed(2) : Math.round(tryValue)}
                </span>
                <span className="text-[11px] text-(--text-dim)">{t('bridge.tryHint')}</span>
              </div>
            </>
          )}

          {/* 档编辑 */}
          {bands.length === 0 ? (
            <div className="text-center py-8 text-(--text-dim)">
              <div className="mb-2">
                {ctx === 'target'
                  ? t('bridge.empty.target', { target: relTarget })
                  : isEnumDim
                    ? t('bridge.empty.enum', { name: cur.zh })
                    : t('bridge.empty.dim', { name: cur.zh, suffix: ctx === 'override' ? t('bridge.empty.overrideSuffix') : '' })}
              </div>
              {!isEnumDim && <Button variant="primary" size="sm" onClick={addBand}>{t('bridge.cutFirst')}</Button>}
            </div>
          ) : band ? (
            <BandEditor
              band={band}
              readOnly={ctx === 'follow'}
              onChange={(b) => setBands(bands.map((x, i) => (i === bandIdx ? b : x)))}
              onDelete={() => deleteBand(bandIdx)}
            />
          ) : (
            <div className="text-(--text-dim) text-xs">{t('bridge.pickBand')}</div>
          )}
        </div>
      </div>

      {pickOpen && (
        <AccountPicker
          exclude={[handle, ...relTargets]}
          onPick={(tg) => {
            setRelMap((prev) => ({ ...prev, [tg]: { affinity: [] } }));
            setSel({ group: 'rel', key: 'affinity' });
            setRelTarget(tg);
            setBandIdx(0);
            setPickOpen(false);
          }}
          onClose={() => setPickOpen(false)}
        />
      )}
    </div>
  );
}

/** 横标尺：一档一块（按数值定位），选中档两端有可拖拽的边界把手。 */
function Ruler({
  bands, range, selIdx, hitIdx, readOnly, onSelect, onChange,
}: {
  bands: PersonaBand[];
  range: [number, number];
  selIdx: number;
  hitIdx: number;
  readOnly: boolean;
  onSelect: (i: number) => void;
  onChange: (b: PersonaBand[]) => void;
}) {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  const [lo, hi] = range;
  const pct = (v: number): number => ((v - lo) / (hi - lo)) * 100;
  const fmt = (v: number): string => (hi - lo <= 1 ? v.toFixed(2) : String(Math.round(v)));

  function dragEdge(i: number, edge: 'min' | 'max', ev: React.MouseEvent): void {
    if (readOnly) return;
    ev.preventDefault();
    ev.stopPropagation();
    const rect = ref.current!.getBoundingClientRect();
    const eps = hi - lo <= 1 ? 0.02 : 1;
    // 起拖时锁定"贴在同一分界上的邻档"：相连的两档分界一起移动（拖开各自独立后不再回粘）。
    const start = bands[i]!;
    const startEdge = edge === 'min' ? (start.min ?? lo) : (start.max ?? hi);
    const buddy = bands.findIndex((x, j) =>
      j !== i && (edge === 'min' ? (x.max ?? hi) === startEdge : (x.min ?? lo) === startEdge),
    );
    const move = (e: MouseEvent): void => {
      let v = lo + ((e.clientX - rect.left) / rect.width) * (hi - lo);
      v = Math.max(lo, Math.min(hi, v));
      v = hi - lo <= 1 ? Math.round(v * 100) / 100 : Math.round(v);
      const b = bands[i]!;
      const bLo = b.min ?? lo;
      const bHi = b.max ?? hi;
      const nb = buddy >= 0 ? bands[buddy]! : null;
      const next = [...bands];
      if (edge === 'min') {
        // 钳位：本档不压扁；有邻档时邻档也不压扁。
        const floor = nb ? (nb.min ?? lo) + eps : lo;
        v = Math.max(floor, Math.min(v, bHi - eps));
        next[i] = { ...b, min: v };
        if (nb) next[buddy] = { ...nb, max: v };
      } else {
        const ceil = nb ? (nb.max ?? hi) - eps : hi;
        v = Math.min(ceil, Math.max(v, bLo + eps));
        next[i] = { ...b, max: v };
        if (nb) next[buddy] = { ...nb, min: v };
      }
      onChange(next);
    };
    const up = (): void => {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  }

  const selBand = bands[selIdx];

  return (
    <div>
      {/* 尺体 56px：8px 上留白 + 40px 档块（对齐 docs/下行桥编辑-mockup.html 的 .ruler/.rband） */}
      <div ref={ref} className="relative select-none" style={{ height: 56 }}>
        {/* 凹陷轨道：未被档覆盖的区间可读（空档=不产材料） */}
        <div className="absolute rounded-lg" style={{ left: 0, right: 0, top: 8, height: 40, background: 'var(--surface)' }} />
        {bands.map((b, i) => {
          const bLo = b.min ?? lo;
          const bHi = b.max ?? hi;
          const on = i === selIdx;
          return (
            <div
              key={i}
              className="absolute cursor-pointer overflow-hidden flex flex-col justify-center"
              style={{
                left: `${pct(bLo)}%`,
                width: `${Math.max(0, pct(bHi) - pct(bLo))}%`,
                top: 8,
                height: 40,
                padding: '0 8px',
                borderRadius: 8,
                border: `1px solid ${on ? 'var(--accent)' : 'var(--border)'}`,
                background: on ? 'color-mix(in oklab, var(--accent) 14%, transparent)' : 'var(--card)',
                boxShadow: i === hitIdx ? 'inset 0 0 0 2px var(--good)' : undefined,
              }}
              onClick={() => onSelect(i)}
            >
              <div className="text-xs font-semibold truncate">{b.name?.trim() || t('bridge.unnamedBand')}</div>
              <div className="text-[10px] text-(--text-faint) tabular-nums truncate">{fmt(bLo)} ~ {fmt(bHi)}</div>
            </div>
          );
        })}
        {/* 选中档的边界把手：边界上一根 3px 细杆（悬浮变蓝），浮在档块之上、不侵入内容（mockup .handle） */}
        {selBand && !readOnly && (['min', 'max'] as const).map((edge) => {
          const v = edge === 'min' ? (selBand.min ?? lo) : (selBand.max ?? hi);
          return (
            <div
              key={edge}
              className="absolute z-10 group flex justify-center cursor-ew-resize"
              style={{ left: `calc(${pct(v)}% - 5.5px)`, top: 2, height: 52, width: 11 }}
              onMouseDown={(e) => dragEdge(selIdx, edge, e)}
              title={t('bridge.dragBoundary')}
            >
              <span className="w-0.75 rounded bg-(--text-dim) group-hover:bg-(--accent)" />
            </div>
          );
        })}
      </div>
      <div className="relative h-4 text-[10px] text-(--text-faint) tabular-nums">
        {[0, 1, 2, 3, 4].map((k) => (
          <span key={k} className="absolute -translate-x-1/2" style={{ left: `${k * 25}%` }}>
            {fmt(lo + ((hi - lo) * k) / 4)}
          </span>
        ))}
      </div>
    </div>
  );
}

/** 指定某人：账号选择弹窗（roster 来自编辑器后端代理的公开账号列表）。 */
function AccountPicker({ exclude, onPick, onClose }: { exclude: string[]; onPick: (handle: string) => void; onClose: () => void }) {
  const { t } = useI18n();
  const [q, setQ] = useState('');
  const [users, setUsers] = useState<{ handle: string; displayName: string }[] | null>(null);
  useEffect(() => {
    void fetch(`${base()}/api/users?limit=100`)
      .then((r) => r.json())
      .then((d: { items?: { handle: string; displayName: string }[] }) => setUsers(d.items ?? []))
      .catch(() => setUsers([]));
  }, []);
  const list = (users ?? []).filter(
    (u) => !exclude.includes(u.handle) && (!q || u.handle.toLowerCase().includes(q.toLowerCase()) || u.displayName.toLowerCase().includes(q.toLowerCase())),
  );
  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center" onClick={onClose}>
      <div className="w-96 max-h-[80vh] bg-(--surface) border border-(--border) rounded-xl shadow-xl p-4 flex flex-col gap-2" onClick={(e) => e.stopPropagation()}>
        <div className="font-semibold text-sm">{t('bridge.picker.title')}</div>
        <input className="ui-input w-full" autoFocus placeholder={t('bridge.picker.ph')} value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="overflow-y-auto space-y-0.5">
          {users === null && <div className="text-(--text-dim) text-xs p-2">{t('bridge.picker.loading')}</div>}
          {list.map((u) => (
            <div key={u.handle} className="flex items-center gap-2.5 px-2 py-1.5 rounded-lg cursor-pointer hover:bg-(--surface) transition-colors" onClick={() => onPick(u.handle)}>
              <span className="w-8 h-8 rounded-full bg-(--card) border border-(--border) flex items-center justify-center font-bold text-xs shrink-0">
                {u.displayName?.[0] ?? u.handle[0]}
              </span>
              <span>
                <div className="text-xs font-semibold">{u.displayName}</div>
                <div className="text-[11px] text-(--text-dim)">@{u.handle}</div>
              </span>
            </div>
          ))}
          {users !== null && !list.length && <div className="text-(--text-dim) text-xs p-2">{t('bridge.picker.noMatch')}</div>}
        </div>
        <div className="flex justify-end"><Button size="sm" onClick={onClose}>{t('bridge.cancel')}</Button></div>
      </div>
    </div>
  );
}
