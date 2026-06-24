import { useEffect, useState } from 'react';
import type { NpcRuntime } from '../../engine/types';
import type { PersonaBand, PersonaOverrides, PersonaPromptConfig } from '../../agent-protocol';
import { fetchPersonaOverrides, fetchPersonaPrompt, savePersonaOverride, savePersonaPrompt } from '../agent-client';

/**
 * 人设话术友好编辑器（替掉裸 JSON）。
 * 顶部切「全局默认 / 某 NPC」；每个维度一行 min/max/话术（可加删档）。
 * 选 NPC 时每维有「跟随全局 / 自定义」开关：改一两维=局部微调，全改=整个重写（同一机制，无模式之分）。
 */

type Group = 'alignment' | 'traits' | 'mood';
const GROUPS: Array<{ key: Group; title: string; labels: Record<string, string> }> = [
  { key: 'alignment', title: '立场', labels: { lawfulness: '守序↔混乱', morality: '善良↔邪恶' } },
  { key: 'traits', title: '性格', labels: { combativeness: '好战度', slangDensity: '黑话浓度', egoSize: '自我评价' } },
  { key: 'mood', title: '心情', labels: { valence: '心情好坏', confidence: '自信', boredom: '无聊', energy: '精力' } },
];

export function PersonaEditor({ npcs }: { npcs: NpcRuntime[] }) {
  const [global, setGlobal] = useState<PersonaPromptConfig | null>(null);
  const [overrides, setOverrides] = useState<PersonaOverrides>({});
  const [target, setTarget] = useState<string>('global');
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    void fetchPersonaPrompt().then(setGlobal);
    void fetchPersonaOverrides().then(setOverrides);
  }, []);

  if (!global) return <div className="agent-note">加载人设话术…</div>;

  const isNpc = target !== 'global';
  const ov = isNpc ? overrides[target] : undefined;

  // 取某维当前展示的档：NPC 自定义→覆盖值；否则→全局值。
  const bandsOf = (group: Group, dim: string): PersonaBand[] => {
    if (isNpc && ov?.[group]?.[dim] !== undefined) return ov[group]![dim]!;
    return global[group]?.[dim] ?? [];
  };
  const isCustom = (group: Group, dim: string): boolean => isNpc && ov?.[group]?.[dim] !== undefined;

  const setGlobalBands = (group: Group, dim: string, bands: PersonaBand[]) =>
    setGlobal((g) => (g ? { ...g, [group]: { ...g[group], [dim]: bands } } : g));

  const setOvBands = (group: Group, dim: string, bands: PersonaBand[] | undefined) =>
    setOverrides((prev) => {
      const cur = { ...(prev[target] ?? {}) };
      const grp = { ...(cur[group] ?? {}) };
      if (bands === undefined) delete grp[dim];
      else grp[dim] = bands;
      if (Object.keys(grp).length === 0) delete cur[group];
      else cur[group] = grp;
      return { ...prev, [target]: cur };
    });

  const setOvExtra = (val: string | undefined) =>
    setOverrides((prev) => {
      const cur = { ...(prev[target] ?? {}) };
      if (val === undefined) delete cur.extra;
      else cur.extra = val;
      return { ...prev, [target]: cur };
    });

  const editBands = (group: Group, dim: string, bands: PersonaBand[]) =>
    isNpc ? setOvBands(group, dim, bands) : setGlobalBands(group, dim, bands);

  const onSave = async () => {
    if (isNpc) setOverrides(await savePersonaOverride(target, overrides[target] ?? {}));
    else setGlobal(await savePersonaPrompt(global));
    setSaved(true);
    setTimeout(() => setSaved(false), 1500);
  };

  const resetNpc = async () => {
    setOverrides(await savePersonaOverride(target, {}));
  };

  const extraCustom = isNpc && ov?.extra !== undefined;
  const extraVal = extraCustom ? ov!.extra! : global.extra;

  return (
    <div className="persona-edit">
      <div className="agent-subhead">人设话术（数值→表演指导，作者可改可扩）</div>
      <div className="agent-note">每一档 = 一句话术 + 它生效的数值区间（如 好战度 ≥65 时说"脾气冲"）。话术是喂给 LLM 的，min/max 留空=不限。</div>

      <div className="agent-row">
        <label>编辑对象</label>
        <select value={target} onChange={(e) => setTarget(e.target.value)}>
          <option value="global">全局默认</option>
          {npcs.map((n) => (
            <option key={n.profile.handle} value={n.profile.handle}>
              {n.displayName}
              {overrides[n.profile.handle] ? ' ●' : ''}
            </option>
          ))}
        </select>
      </div>
      {isNpc && <div className="agent-note">只改你要改的维度，其余跟随全局。改一两维=微调，全改=重写。</div>}

      {GROUPS.map((g) =>
        Object.keys({ ...g.labels, ...(global[g.key] ?? {}) }).map((dim) => {
          const custom = isCustom(g.key, dim);
          const bands = bandsOf(g.key, dim);
          return (
            <div className="pe-dim" key={`${g.key}.${dim}`}>
              <div className="pe-dim-head">
                <span className="pe-dim-label">
                  <span className="pe-grp">{g.title}</span> {g.labels[dim] ?? dim}
                </span>
                {isNpc && (
                  <label className="pe-toggle">
                    <input
                      type="checkbox"
                      checked={custom}
                      onChange={(e) => setOvBands(g.key, dim, e.target.checked ? clone(global[g.key]?.[dim] ?? []) : undefined)}
                    />
                    自定义
                  </label>
                )}
              </div>
              {isNpc && !custom ? (
                <div className="pe-inherit">跟随全局：{summarize(bands)}</div>
              ) : (
                <BandRows bands={bands} onChange={(b) => editBands(g.key, dim, b)} />
              )}
            </div>
          );
        }),
      )}

      <div className="pe-dim">
        <div className="pe-dim-head">
          <span className="pe-dim-label">额外人设说明（自由发挥）</span>
          {isNpc && (
            <label className="pe-toggle">
              <input
                type="checkbox"
                checked={extraCustom}
                onChange={(e) => setOvExtra(e.target.checked ? global.extra : undefined)}
              />
              自定义
            </label>
          )}
        </div>
        {isNpc && !extraCustom ? (
          <div className="pe-inherit">跟随全局：{global.extra || '（空）'}</div>
        ) : (
          <textarea
            rows={2}
            value={extraVal}
            onChange={(e) => (isNpc ? setOvExtra(e.target.value) : setGlobal({ ...global, extra: e.target.value }))}
          />
        )}
      </div>

      <div className="pe-actions">
        <button onClick={onSave}>{saved ? '已保存 ✓' : isNpc ? '保存该 NPC 覆盖' : '保存全局默认'}</button>
        {isNpc && ov && (
          <button className="link" onClick={() => void resetNpc()}>
            重置（全跟随全局）
          </button>
        )}
      </div>
    </div>
  );
}

function BandRows({ bands, onChange }: { bands: PersonaBand[]; onChange: (b: PersonaBand[]) => void }) {
  const update = (i: number, next: PersonaBand) => onChange(bands.map((b, j) => (j === i ? next : b)));
  // 改 min/max：重建 band（exactOptionalPropertyTypes 下不能给可选键赋 undefined，空值要删键）。
  const setNum = (b: PersonaBand, key: 'min' | 'max', s: string): PersonaBand => {
    const next: PersonaBand = { text: b.text };
    if (b.min !== undefined) next.min = b.min;
    if (b.max !== undefined) next.max = b.max;
    const v = s.trim() === '' ? undefined : Number(s);
    if (v === undefined) delete next[key];
    else next[key] = v;
    return next;
  };
  return (
    <div className="pe-bands">
      {bands.map((b, i) => (
        <div className="pe-band" key={i}>
          <input
            className="pe-text"
            placeholder="话术：命中这一档时，怎么形容这个人（这句会喂给 LLM）"
            value={b.text}
            onChange={(e) => update(i, { ...b, text: e.target.value })}
          />
          <div className="pe-cond">
            <span className="pe-cond-label">命中区间</span>
            <input className="pe-num" placeholder="≥min" value={b.min ?? ''} onChange={(e) => update(i, setNum(b, 'min', e.target.value))} />
            <span className="pe-cond-sep">~</span>
            <input className="pe-num" placeholder="≤max" value={b.max ?? ''} onChange={(e) => update(i, setNum(b, 'max', e.target.value))} />
            <span className="pe-cond-hint">（留空=不限）</span>
            <button className="pe-x" onClick={() => onChange(bands.filter((_, j) => j !== i))}>✕ 删</button>
          </div>
        </div>
      ))}
      <button className="pe-add" onClick={() => onChange([...bands, { text: '' }])}>+ 加一档</button>
    </div>
  );
}

function summarize(bands: PersonaBand[]): string {
  const t = bands.map((b) => b.text).filter(Boolean).join(' / ');
  return t || '（无）';
}

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}
