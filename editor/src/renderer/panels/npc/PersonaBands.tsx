import { useEffect, useState } from 'react';
import type { PersonaBand, PersonaOverride, PersonaOverrides, PersonaPromptConfig } from '@socialsim/shared';
import { api, btn, btnPrimary, input } from './ui.js';

/**
 * 「心情翻译」编辑器（数值→喂 LLM 的人话分档桥）：把引擎内部数字（善恶/秩序、性格细项、当下心情）
 * 按区间翻成自然语言。裸数字只给引擎、翻译后的人话给 LLM。
 * 两作用域：全局默认（所有账号）/ 这个账号（覆盖某些维度，其余跟随全局）。
 *
 * 【将被下行桥编辑面板（BridgePanel）取代】此处仅维持最小可用：例帖只按纯文本行编辑
 * （写入按 genre=帖子；结构化编辑体裁/场景在新面板）。
 */

type Group = 'alignment' | 'traits' | 'mood';
const GROUPS: { key: Group; label: string; hint: string }[] = [
  { key: 'alignment', label: '善恶 / 秩序（双轴）', hint: '如 lawfulness / morality，-100..100' },
  { key: 'traits', label: '性格细项', hint: '如 combativeness / slangDensity / egoSize' },
  { key: 'mood', label: '当下心情（随模拟实时变）', hint: '如 valence / confidence / energy / boredom' },
];

function num(v: number | undefined): string {
  return v === undefined ? '' : String(v);
}
function parseNum(s: string): number | undefined {
  const t = s.trim();
  if (t === '') return undefined;
  const n = Number(t);
  return Number.isFinite(n) ? n : undefined;
}

/** 编辑一组「维度 → 分档表」。 */
function BandGroupEditor({
  value,
  onChange,
}: {
  value: Record<string, PersonaBand[]>;
  onChange: (v: Record<string, PersonaBand[]>) => void;
}) {
  const [newDim, setNewDim] = useState('');
  const dims = Object.keys(value);

  function setDim(dim: string, bands: PersonaBand[]): void {
    onChange({ ...value, [dim]: bands });
  }
  function removeDim(dim: string): void {
    const c = { ...value };
    delete c[dim];
    onChange(c);
  }

  return (
    <div className="space-y-2">
      {dims.map((dim) => (
        <div key={dim} className="border border-(--border) rounded-lg p-2">
          <div className="flex items-center gap-1 mb-1">
            <span className="text-xs font-mono">{dim}</span>
            <button className={`${btn} ml-auto`} onClick={() => removeDim(dim)} title="移除该维度">
              <i className="ri-delete-bin-line" />
            </button>
          </div>
          {(value[dim] ?? []).map((band, i) => {
            const patch = (p: Record<string, unknown>): void => {
              const bands = [...(value[dim] ?? [])];
              const merged = { ...bands[i]! } as Record<string, unknown>;
              for (const [k, v] of Object.entries(p)) {
                if (v === undefined) delete merged[k];
                else merged[k] = v;
              }
              bands[i] = merged as unknown as PersonaBand;
              setDim(dim, bands);
            };
            return (
              <div key={i} className="border border-(--border) rounded-md p-2 mb-1 space-y-1">
                <div className="flex items-center gap-1">
                  <span className="text-[11px] text-(--dim)">命中区间</span>
                  <input
                    className={`${input} w-14`}
                    placeholder="≥"
                    value={num(band.min)}
                    onChange={(e) => {
                      const min = parseNum(e.target.value);
                      const bands = [...(value[dim] ?? [])];
                      bands[i] = min === undefined ? stripMin(bands[i]!) : { ...bands[i]!, min };
                      setDim(dim, bands);
                    }}
                  />
                  <input
                    className={`${input} w-14`}
                    placeholder="≤"
                    value={num(band.max)}
                    onChange={(e) => {
                      const max = parseNum(e.target.value);
                      const bands = [...(value[dim] ?? [])];
                      bands[i] = max === undefined ? stripMax(bands[i]!) : { ...bands[i]!, max };
                      setDim(dim, bands);
                    }}
                  />
                  <button className={`${btn} ml-auto`} onClick={() => setDim(dim, (value[dim] ?? []).filter((_, j) => j !== i))} title="删这档">
                    <i className="ri-close-line" />
                  </button>
                </div>
                <textarea
                  className={`${input} w-full min-h-16 text-xs`}
                  placeholder="行为指导：这一档怎么说话/在乎什么/如何反应/避开什么（写满，别一句话）"
                  value={band.behavior}
                  onChange={(e) => patch({ behavior: e.target.value })}
                />
                <div className="flex gap-1">
                  <input
                    className={`${input} flex-1 text-xs`}
                    placeholder="语气（可选）"
                    value={band.tone ?? ''}
                    onChange={(e) => patch({ tone: e.target.value || undefined })}
                  />
                  <input
                    className={`${input} flex-1 text-xs`}
                    placeholder="爱聊（可选）"
                    value={band.topics ?? ''}
                    onChange={(e) => patch({ topics: e.target.value || undefined })}
                  />
                  <input
                    className={`${input} flex-1 text-xs`}
                    placeholder="底线 / 禁忌（可选）"
                    value={band.taboo ?? ''}
                    onChange={(e) => patch({ taboo: e.target.value || undefined })}
                  />
                </div>
                <textarea
                  className={`${input} w-full min-h-12 text-xs`}
                  placeholder="例帖（可选，一行一条；体裁/场景标注在下行桥编辑面板里配）"
                  value={(band.examples ?? []).map((x) => x.text).join('\n')}
                  onChange={(e) => {
                    const arr = e.target.value.split('\n').map((s) => s.trim()).filter(Boolean);
                    patch({ examples: arr.length ? arr.map((text) => ({ genre: '帖子' as const, text })) : undefined });
                  }}
                />
              </div>
            );
          })}
          <button className={btn} onClick={() => setDim(dim, [...(value[dim] ?? []), { behavior: '' }])}>
            <i className="ri-add-line" /> 加一档
          </button>
        </div>
      ))}
      <div className="flex items-center gap-1">
        <input
          className={`${input} w-40`}
          placeholder="新维度名（如 valence）"
          value={newDim}
          onChange={(e) => setNewDim(e.target.value)}
        />
        <button
          className={btn}
          onClick={() => {
            const d = newDim.trim();
            if (d && !(d in value)) setDim(d, [{ behavior: '' }]);
            setNewDim('');
          }}
        >
          <i className="ri-add-line" /> 加维度
        </button>
      </div>
    </div>
  );
}

function stripMin(b: PersonaBand): PersonaBand {
  const { min: _min, ...rest } = b;
  return rest as PersonaBand;
}
function stripMax(b: PersonaBand): PersonaBand {
  const { max: _max, ...rest } = b;
  return rest as PersonaBand;
}

export function PersonaBands({ handle }: { handle: string }) {
  const [scope, setScope] = useState<'global' | 'npc'>('global');
  const [global, setGlobal] = useState<PersonaPromptConfig | null>(null);
  const [override, setOverride] = useState<PersonaOverride>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function load(): Promise<void> {
    try {
      const g = (await (await api('/api/persona-prompt', 'GET')).json()) as PersonaPromptConfig;
      setGlobal(g);
      const ovs = (await (await api('/api/persona-overrides', 'GET')).json()) as PersonaOverrides;
      setOverride(ovs[handle] ?? {});
    } catch {
      setMsg('读取失败');
    }
  }
  useEffect(() => {
    void load();
  }, [handle]);

  function groupValue(g: Group): Record<string, PersonaBand[]> {
    if (scope === 'global') return global?.[g] ?? {};
    return override[g] ?? {};
  }
  function setGroupValue(g: Group, v: Record<string, PersonaBand[]>): void {
    if (scope === 'global') {
      setGlobal((prev) => ({ ...(prev ?? { alignment: {}, traits: {}, mood: {}, extra: '' }), [g]: v }));
    } else {
      setOverride((prev) => ({ ...prev, [g]: v }));
    }
  }

  async function save(): Promise<void> {
    setBusy(true);
    setMsg(null);
    try {
      if (scope === 'global') {
        if (!global) return;
        const res = await api('/api/persona-prompt', 'PUT', global);
        setMsg(res.ok ? '已保存全局默认' : `保存失败：${res.status}`);
      } else {
        const res = await api(`/api/persona-overrides/${encodeURIComponent(handle)}`, 'PUT', override);
        setMsg(res.ok ? '已保存此账号覆盖' : `保存失败：${res.status}`);
      }
    } finally {
      setBusy(false);
    }
  }

  if (!global) return <p className="text-(--dim) text-xs">加载中…</p>;

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <div className="flex rounded-lg overflow-hidden border border-(--border)">
          {(['global', 'npc'] as const).map((s) => (
            <button
              key={s}
              className={`px-2 py-1 text-xs cursor-pointer ${scope === s ? 'bg-(--blue) text-white' : 'bg-(--chip) text-(--text)'}`}
              onClick={() => setScope(s)}
            >
              {s === 'global' ? '全局默认' : '这个账号'}
            </button>
          ))}
        </div>
        <button className={btnPrimary} disabled={busy} onClick={() => void save()}>
          <i className="ri-save-line" /> 保存翻译
        </button>
        {msg && <span className="text-(--dim) text-[11px]">{msg}</span>}
      </div>
      <p className="text-(--dim) text-[11px]">
        {scope === 'global'
          ? '改这里影响所有账号。区间命中即把该档人话喂给 LLM；裸数字不进提示词。'
          : '只覆盖这个账号的某些维度，其余维度仍跟全局。留空 = 全跟随全局。'}
      </p>
      {GROUPS.map((g) => (
        <div key={g.key}>
          <div className="text-[11px] text-(--dim) mt-2 mb-1">
            {g.label} <span className="opacity-60">— {g.hint}</span>
          </div>
          <BandGroupEditor value={groupValue(g.key)} onChange={(v) => setGroupValue(g.key, v)} />
        </div>
      ))}
    </div>
  );
}
