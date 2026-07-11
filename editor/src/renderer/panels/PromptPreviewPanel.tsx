import { useEffect, useRef, useState } from 'react';
import type { PanelProps } from './types.js';
import { DRIVING_MODES, type PersonaDim, type PersonaDimBand } from '@socialsim/shared';
import { useNpcProfiles, reloadNpcProfiles } from '../state/npc-bus.js';
import { usePromptPreview, runPromptPreview, runPromptForReal, useStatusPreview, runStatusPreview } from '../state/prompt-preview-bus.js';

/**
 * 提示词预览面板（设计 docs/llm-layer/m5-editor-design.md §5）：选一个角色、用滑块把它的参数拨到一个假想状态，
 * 看模拟器下行桥真引擎拼出的完整提示词（逐块标来源），并能「真跑一次」让大模型就这段提示词写一条出来。
 *
 * 状态由滑块完全决定（每个维度都作为覆盖发给引擎），所以预览不受模拟器里该角色实时态漂移影响。
 * 维度含三组内置（善恶/秩序·性格·当下状态）+ 全部自定义参数（清单 #32）；未配下行桥档位的参数也出滑块，
 * 拨动暂不影响提示词、提示作者去「下行桥」给它加档。
 */

const GROUP_LABEL: Record<PersonaDim['group'], string> = { alignment: '善恶/秩序', traits: '性格', mood: '当下状态' };
const DEFAULT_TASK = '发一条顶层帖，符合你的人设与当前状态。';

function bandLabel(b: PersonaDimBand): string {
  if (b.min !== undefined && b.max !== undefined) return `${b.min}~${b.max}`;
  if (b.min !== undefined) return `≥${b.min}`;
  if (b.max !== undefined) return `≤${b.max}`;
  return '全段';
}

/** slangDensity 等 0~1 维度用细步长，其余整数步。 */
function stepOf(range: [number, number]): number {
  return range[1] - range[0] <= 1 ? 0.05 : 1;
}

export function PromptPreviewPanel(_props: PanelProps) {
  const { profiles } = useNpcProfiles();
  const st = usePromptPreview();
  const [handle, setHandle] = useState('');
  const [task, setTask] = useState('');
  const [ov, setOv] = useState<Record<string, number>>({});
  const debTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => { void reloadNpcProfiles(); }, []);
  // 档案到位且未选时默认选第一个。
  useEffect(() => {
    if (!handle && profiles?.length) setHandle(profiles[0]!.handle);
  }, [profiles, handle]);
  // 换角色：清覆盖、用空覆盖拉一次（引擎返回该角色当前态作为初值）。
  useEffect(() => {
    if (!handle) return;
    setOv({});
    void runPromptPreview({ handle, task: taskOrDefault(task) });
  }, [handle]); // eslint-disable-line react-hooks/exhaustive-deps
  // 空覆盖拉回后，用返回的各维度当前值给滑块播种（之后预览完全由滑块决定）。
  useEffect(() => {
    if (st.resp && st.resp.dims.length && Object.keys(ov).length === 0) {
      setOv(Object.fromEntries(st.resp.dims.map((d) => [d.name, d.value])));
    }
  }, [st.resp]); // eslint-disable-line react-hooks/exhaustive-deps

  function taskOrDefault(t: string): string { return t.trim() || DEFAULT_TASK; }

  function preview(nextOv: Record<string, number>, nextTask: string): void {
    if (!handle) return;
    if (debTimer.current) clearTimeout(debTimer.current);
    debTimer.current = setTimeout(() => {
      void runPromptPreview({ handle, task: taskOrDefault(nextTask), overrides: nextOv });
    }, 120);
  }

  function onSlide(name: string, value: number): void {
    const next = { ...ov, [name]: value };
    setOv(next);
    preview(next, task);
  }

  function onTask(next: string): void {
    setTask(next);
    preview(ov, next);
  }

  const dims = st.resp?.dims ?? [];

  return (
    <div className="p-3 h-full text-(--text) overflow-y-auto flex flex-col gap-3">
      {/* 选角色 + 任务 */}
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="text-xs font-semibold flex items-center gap-1.5 text-(--dim)"><i className="ri-magic-line" /> 提示词预览</h4>
        <select
          value={handle}
          onChange={(e) => setHandle(e.target.value)}
          className="bg-(--chip) border border-(--border) rounded px-2 py-1 text-xs text-(--text) outline-none focus:border-(--blue)"
        >
          {!profiles && <option>加载中…</option>}
          {profiles?.length === 0 && <option value="">（无被驱动账号）</option>}
          {profiles?.map((p) => (
            <option key={p.handle} value={p.handle}>
              @{p.handle}（{DRIVING_MODES.find((m) => m.key === p.drivingMode)?.label ?? p.drivingMode}）
            </option>
          ))}
        </select>
        <button
          className="px-2 py-1 text-xs rounded-lg bg-(--blue) text-white hover:opacity-90 cursor-pointer disabled:opacity-50"
          disabled={!handle || st.run.loading}
          onClick={() => void runPromptForReal({ handle, task: taskOrDefault(task), overrides: ov })}
        >
          <i className="ri-play-line" /> {st.run.loading ? '生成中…' : '真跑一次'}
        </button>
      </div>
      <input
        value={task}
        onChange={(e) => onTask(e.target.value)}
        placeholder={DEFAULT_TASK}
        className="w-full bg-(--chip) border border-(--border) rounded px-2 py-1 text-xs text-(--text) outline-none focus:border-(--blue)"
      />

      <div className="flex gap-3 flex-1 min-h-0">
        {/* 左：参数滑块 + 分档标尺 */}
        <div className="w-64 shrink-0 overflow-y-auto pr-1 flex flex-col gap-2">
          <div className="text-[11px] text-(--dim)">拨参数构造假想状态（含自定义参数）：</div>
          {dims.map((d) => (
            <div key={`${d.group}.${d.name}`} className="bg-(--chip) border border-(--border) rounded p-2">
              <div className="flex items-center justify-between text-[11px] mb-1">
                <span className="text-(--dim)" title={`${GROUP_LABEL[d.group]} · ${d.name}`}>{d.zh ?? d.name}</span>
                <span className="text-(--text)">{(ov[d.name] ?? d.value).toFixed(d.range[1] - d.range[0] <= 1 ? 2 : 0)}</span>
              </div>
              <input
                type="range"
                min={d.range[0]} max={d.range[1]} step={stepOf(d.range)}
                value={ov[d.name] ?? d.value}
                onChange={(e) => onSlide(d.name, Number(e.target.value))}
                className="w-full accent-(--blue) cursor-pointer"
              />
              {d.bands.length > 0 ? (
                <div className="flex flex-wrap gap-1 mt-1">
                  {d.bands.map((b, i) => (
                    <span
                      key={i}
                      className="text-[10px] px-1 rounded border"
                      style={b.hit
                        ? { borderColor: 'var(--blue)', background: 'rgba(108,182,255,0.18)', color: 'var(--text)' }
                        : { borderColor: 'var(--border)', color: 'var(--dim)' }}
                    >
                      {bandLabel(b)}
                    </span>
                  ))}
                </div>
              ) : (
                <div className="text-[10px] text-(--dim) mt-1">未配下行桥档位——去「下行桥」给它加档后拨动才影响提示词</div>
              )}
            </div>
          ))}
          {!dims.length && !st.loading && <div className="text-[11px] text-(--dim)">{st.msg ?? '选一个角色查看其参数。'}</div>}
        </div>

        {/* 右：提示词逐块 + 真跑产出 */}
        <div className="flex-1 min-w-0 overflow-y-auto flex flex-col gap-2">
          {st.loading && <p className="text-(--dim) text-sm">拼提示词中…</p>}
          {!st.loading && st.msg && !st.resp && <p className="text-(--dim) text-sm">{st.msg}</p>}
          {st.resp?.sections.map((s, i) => (
            <div key={i} className="border border-(--border) rounded">
              <div className="flex items-center justify-between px-2 py-1 bg-(--chip) text-[11px]">
                <span className="text-(--text) font-medium">{s.title}</span>
                <span className="text-(--dim)">{s.source}</span>
              </div>
              <pre className="px-2 py-1.5 text-xs text-(--text) whitespace-pre-wrap font-sans">{s.text}</pre>
            </div>
          ))}

          {(st.run.loading || st.run.text || st.run.msg) && (
            <div className="border border-(--blue) rounded mt-1">
              <div className="px-2 py-1 bg-(--chip) text-[11px] text-(--blue) flex items-center gap-1"><i className="ri-sparkling-line" /> 真跑产出</div>
              <div className="px-2 py-1.5 text-sm whitespace-pre-wrap">
                {st.run.loading ? <span className="text-(--dim)">生成中…</span> : (st.run.text ?? <span className="text-(--dim)">{st.run.msg}</span>)}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* 反向视图：贴一段“发生的事”，看 Status agent 怎么调参数 */}
      <StatusReverseView handle={handle} overrides={ov} />
    </div>
  );
}

/** 反向视图组件：输入事件 → Status agent 判断 → 参数变化。 */
function StatusReverseView({ handle, overrides }: { handle: string; overrides: Record<string, number> }) {
  const [event, setEvent] = useState('');
  const ss = useStatusPreview();

  function analyze(): void {
    if (!handle || !event.trim()) return;
    void runStatusPreview({ handle, event: event.trim(), overrides });
  }

  return (
    <div className="border-t border-(--border) pt-3 mt-1">
      <h4 className="text-xs font-semibold text-(--dim) flex items-center gap-1.5 mb-2">
        <i className="ri-arrow-go-back-line" /> 反向预览：一件事会怎么改这个角色的参数
      </h4>
      <div className="flex gap-2 items-end">
        <textarea
          value={event}
          onChange={(e) => setEvent(e.target.value)}
          placeholder="输入“发生的事”，如：被一群人围着嘲讽“就会恰饭”，原帖还被大佬阴阳转发"
          rows={2}
          className="flex-1 bg-(--chip) border border-(--border) rounded px-2 py-1 text-xs text-(--text) outline-none focus:border-(--blue) resize-y"
        />
        <button
          className="px-3 py-1.5 text-xs rounded-lg bg-(--blue) text-white hover:opacity-90 cursor-pointer disabled:opacity-50 shrink-0"
          disabled={!handle || !event.trim() || ss.loading}
          onClick={analyze}
        >
          {ss.loading ? '分析中…' : '分析'}
        </button>
      </div>

      {ss.error && <p className="text-xs text-red-400 mt-2">{ss.error}</p>}

      {ss.applied && ss.applied.length > 0 && (
        <div className="mt-2 border border-(--border) rounded">
          <div className="px-2 py-1 bg-(--chip) text-[11px] text-(--dim)">已应用的参数变化</div>
          <div className="px-2 py-1.5 text-xs space-y-1">
            {ss.applied.map((a, i) => (
              <div key={i} className="flex items-center gap-2">
                <span className="text-(--text) font-medium">{a.param}</span>
                <span className="text-(--dim)">{a.before.toFixed(1)} → {a.after.toFixed(1)}</span>
                <span className="text-(--dim) text-[10px]">({a.note})</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {ss.rejected && ss.rejected.length > 0 && (
        <div className="mt-2 border border-red-800/40 rounded">
          <div className="px-2 py-1 bg-(--chip) text-[11px] text-red-400">被拒绝的操作</div>
          <div className="px-2 py-1.5 text-xs space-y-1">
            {ss.rejected.map((r, i) => (
              <div key={i} className="text-red-400">{r.param}：{r.reason}</div>
            ))}
          </div>
        </div>
      )}

      {ss.applied && ss.applied.length === 0 && !ss.error && (
        <p className="text-xs text-(--dim) mt-2">状态回写判断这件事无需调整参数。</p>
      )}
    </div>
  );
}
