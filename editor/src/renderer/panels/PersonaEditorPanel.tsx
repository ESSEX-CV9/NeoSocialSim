import { useEffect, useState } from 'react';
import type { IDockviewPanelProps } from 'dockview';
import type { PersonaBand, PersonaOverride, PersonaOverrides, PersonaPromptConfig } from '@socialsim/shared';
import { useSandbox } from '../state/sandbox-bus.js';

/**
 * 人设话术编辑面板：把 NPC 的数值翻成"怎么演"的自然语言（喂 LLM，裸数字只给引擎）。
 * 顶部切「全局默认 / 某 NPC」；每维一行 min/max/话术（可加删档）。选 NPC 时每维有「跟随全局 / 自定义」开关。
 * 编辑器后端直读写 data/global-config/persona-prompt.json 与世界级 persona-overrides.json；模拟器生成时重读，存盘即热生效。
 * 移植自 sim-lab PersonaEditor，改用编辑器 token + 沙盒快照取 NPC 名册。
 */

type Group = 'alignment' | 'traits' | 'mood';
const GROUPS: Array<{ key: Group; title: string; labels: Record<string, string> }> = [
  { key: 'alignment', title: '立场', labels: { lawfulness: '守序↔混乱', morality: '善良↔邪恶' } },
  { key: 'traits', title: '性格', labels: { combativeness: '好战度', slangDensity: '黑话浓度', egoSize: '自我评价' } },
  { key: 'mood', title: '心情', labels: { valence: '心情好坏', confidence: '自信', boredom: '无聊', energy: '精力' } },
];

const base = (): string => window.editor.backendUrl;
async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(`${base()}${path}`);
  return (await res.json()) as T;
}
async function putJson<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`${base()}${path}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return (await res.json()) as T;
}

export function PersonaEditorPanel(_props: IDockviewPanelProps) {
  const { snap } = useSandbox();
  const npcs = (snap?.npcs ?? []).map((n) => ({ handle: n.handle, displayName: n.displayName }));

  const [global, setGlobal] = useState<PersonaPromptConfig | null>(null);
  const [overrides, setOverrides] = useState<PersonaOverrides>({});
  const [target, setTarget] = useState<string>('global');
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    void getJson<PersonaPromptConfig>('/api/persona-prompt').then(setGlobal);
    void getJson<PersonaOverrides>('/api/persona-overrides').then(setOverrides).catch(() => setOverrides({}));
  }, []);

  if (!global) return <div className="p-3 text-sm text-(--dim)">加载人设话术…</div>;

  const isNpc = target !== 'global';
  const ov = isNpc ? overrides[target] : undefined;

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
    if (isNpc) setOverrides(await putJson<PersonaOverrides>(`/api/persona-overrides/${encodeURIComponent(target)}`, overrides[target] ?? {}));
    else setGlobal(await putJson<PersonaPromptConfig>('/api/persona-prompt', global));
    setSaved(true);
    setTimeout(() => setSaved(false), 1500);
  };

  const resetNpc = async () => {
    setOverrides(await putJson<PersonaOverrides>(`/api/persona-overrides/${encodeURIComponent(target)}`, {}));
  };

  const extraCustom = isNpc && ov?.extra !== undefined;
  const extraVal = extraCustom ? ov!.extra! : global.extra;

  const lbl = 'text-xs text-(--dim)';
  const inp = 'bg-(--chip) border border-(--border) rounded px-1.5 py-0.5 text-xs text-(--text)';

  return (
    <div className="flex flex-col h-full text-(--text)">
      <div className="px-3 py-2 border-b border-(--border)">
        <div className="text-xs text-(--text) flex items-center gap-2"><i className="ri-quill-pen-line" /> 人设话术</div>
        <div className={`${lbl} mt-1`}>每档 = 一句话术 + 它生效的数值区间（如 好战度≥65 说「脾气冲」）。话术喂给 LLM，min/max 留空=不限。</div>
      </div>

      <div className="flex items-center gap-2 px-3 py-2 border-b border-(--border)">
        <span className={lbl}>编辑对象</span>
        <select className={inp} value={target} onChange={(e) => setTarget(e.target.value)}>
          <option value="global">全局默认</option>
          {npcs.map((n) => (
            <option key={n.handle} value={n.handle}>
              {n.displayName}{overrides[n.handle] ? ' ●' : ''}
            </option>
          ))}
        </select>
        {!npcs.length && <span className={lbl}>（先在信息流面板加载世界以列出 NPC）</span>}
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {isNpc && <div className={lbl}>只改你要改的维度，其余跟随全局。改一两维=微调，全改=重写。</div>}

        {GROUPS.map((g) =>
          Object.keys({ ...g.labels, ...(global[g.key] ?? {}) }).map((dim) => {
            const custom = isCustom(g.key, dim);
            const bands = bandsOf(g.key, dim);
            return (
              <div key={`${g.key}.${dim}`} className="rounded-lg border border-(--border) bg-(--panel) p-2">
                <div className="flex items-center justify-between mb-1">
                  <span className="text-xs">
                    <span className="text-(--dim) mr-1">{g.title}</span>
                    <span className="text-(--text)">{g.labels[dim] ?? dim}</span>
                  </span>
                  {isNpc && (
                    <label className={`${lbl} flex items-center gap-1 cursor-pointer`}>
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
                  <div className={lbl}>跟随全局：{summarize(bands)}</div>
                ) : (
                  <BandRows bands={bands} onChange={(b) => editBands(g.key, dim, b)} />
                )}
              </div>
            );
          }),
        )}

        <div className="rounded-lg border border-(--border) bg-(--panel) p-2">
          <div className="flex items-center justify-between mb-1">
            <span className="text-xs text-(--text)">额外人设说明（自由发挥）</span>
            {isNpc && (
              <label className={`${lbl} flex items-center gap-1 cursor-pointer`}>
                <input type="checkbox" checked={extraCustom} onChange={(e) => setOvExtra(e.target.checked ? global.extra : undefined)} />
                自定义
              </label>
            )}
          </div>
          {isNpc && !extraCustom ? (
            <div className={lbl}>跟随全局：{global.extra || '（空）'}</div>
          ) : (
            <textarea
              className={`${inp} w-full`}
              rows={2}
              value={extraVal}
              onChange={(e) => (isNpc ? setOvExtra(e.target.value) : setGlobal({ ...global, extra: e.target.value }))}
            />
          )}
        </div>
      </div>

      <div className="flex items-center gap-3 px-3 py-2 border-t border-(--border)">
        <button
          className="px-3 py-1 text-xs rounded-lg bg-(--blue) border border-(--blue) text-white cursor-pointer"
          onClick={() => void onSave()}
        >
          {saved ? '已保存 ✓' : isNpc ? '保存该 NPC 覆盖' : '保存全局默认'}
        </button>
        {isNpc && ov && (
          <button className="text-xs text-(--dim) hover:text-(--text) cursor-pointer" onClick={() => void resetNpc()}>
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
  const inp = 'bg-(--chip) border border-(--border) rounded px-1.5 py-0.5 text-xs text-(--text)';
  return (
    <div className="space-y-1.5">
      {bands.map((b, i) => (
        <div key={i} className="space-y-1">
          <input
            className={`${inp} w-full`}
            placeholder="话术：命中这一档时怎么形容这个人（喂给 LLM）"
            value={b.text}
            onChange={(e) => update(i, { ...b, text: e.target.value })}
          />
          <div className="flex items-center gap-1 text-[11px] text-(--dim)">
            <span>命中区间</span>
            <input className={`${inp} w-14`} placeholder="≥min" value={b.min ?? ''} onChange={(e) => update(i, setNum(b, 'min', e.target.value))} />
            <span>~</span>
            <input className={`${inp} w-14`} placeholder="≤max" value={b.max ?? ''} onChange={(e) => update(i, setNum(b, 'max', e.target.value))} />
            <span className="opacity-70">留空=不限</span>
            <button className="ml-auto text-(--pink) cursor-pointer" onClick={() => onChange(bands.filter((_, j) => j !== i))}>✕ 删</button>
          </div>
        </div>
      ))}
      <button className="text-xs text-(--blue) cursor-pointer" onClick={() => onChange([...bands, { text: '' }])}>+ 加一档</button>
    </div>
  );
}

function summarize(bands: PersonaBand[]): string {
  return bands.map((b) => b.text).filter(Boolean).join(' / ') || '（无）';
}
function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}
