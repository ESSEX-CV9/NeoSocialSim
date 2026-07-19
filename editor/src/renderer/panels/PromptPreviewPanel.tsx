import { useEffect, useRef, useState } from 'react';
import { Button, useI18n } from '@socialsim/ui';
import type { PanelProps } from './types.js';
import { DRIVING_MODES, type PersonaDim, type PersonaDimBand } from '@socialsim/shared';
import { useNpcProfiles, reloadNpcProfiles } from '../state/npc-bus.js';
import { useActiveWorld } from '../hooks/useActiveWorld.js';
import { usePromptPreview, runPromptPreview, runPromptForReal, useStatusPreview, runStatusPreview } from '../state/prompt-preview-bus.js';

/**
 * 提示词预览面板（设计 docs/llm-layer/m5-editor-design.md §5）：选一个角色、用滑块把它的参数拨到一个假想状态，
 * 看模拟器下行桥真引擎拼出的完整提示词（逐块标来源），并能「真跑一次」让大模型就这段提示词写一条出来。
 *
 * 状态由滑块完全决定（每个维度都作为覆盖发给引擎），所以预览不受模拟器里该角色实时态漂移影响。
 * 维度含三组内置（善恶/秩序·性格·当下状态）+ 全部自定义参数（清单 #32）；未配下行桥档位的参数也出滑块，
 * 拨动暂不影响提示词、提示作者去「下行桥」给它加档。
 *
 * 已按重构重建表现层：设计系统组件（Button/.ui-input）+ 令牌 + 全 i18n；数据逻辑复用。
 */

function bandLabel(b: PersonaDimBand, fullRange: string): string {
  if (b.value !== undefined) return b.value;
  if (b.min !== undefined && b.max !== undefined) return `${b.min}~${b.max}`;
  if (b.min !== undefined) return `≥${b.min}`;
  if (b.max !== undefined) return `≤${b.max}`;
  return fullRange;
}

/** slangDensity 等 0~1 维度用细步长，其余整数步。 */
function stepOf(range: [number, number]): number {
  return range[1] - range[0] <= 1 ? 0.05 : 1;
}

export function PromptPreviewPanel(_props: PanelProps) {
  const { t } = useI18n();
  const { profiles } = useNpcProfiles();
  const st = usePromptPreview();
  const [handle, setHandle] = useState('');
  const [task, setTask] = useState('');
  const [ov, setOv] = useState<Record<string, number | string>>({});
  const debTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const groupLabel: Record<PersonaDim['group'], string> = {
    alignment: t('promptpreview.group.alignment'),
    traits: t('promptpreview.group.traits'),
    mood: t('promptpreview.group.mood'),
  };
  const defaultTask = t('promptpreview.defaultTask');

  // 跟随活动世界：切世界后重拉名册，否则下拉仍列上个世界的 handle、「真跑一次」会打到错世界。
  const worldId = useActiveWorld().id;
  useEffect(() => { void reloadNpcProfiles(); }, [worldId]);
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

  function taskOrDefault(tk: string): string { return tk.trim() || defaultTask; }

  function preview(nextOv: Record<string, number | string>, nextTask: string): void {
    if (!handle) return;
    if (debTimer.current) clearTimeout(debTimer.current);
    debTimer.current = setTimeout(() => {
      void runPromptPreview({ handle, task: taskOrDefault(nextTask), overrides: nextOv });
    }, 120);
  }

  function onSlide(name: string, value: number | string): void {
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
    // 面板整体固定高、不外层滚动；两栏区 flex-1 min-h-0 才有确定高度，左右各自内部滚动（右侧预览不再被压矮）。
    <div className="p-3 h-full text-(--text) flex flex-col gap-3 overflow-hidden">
      {/* 选角色 + 任务 */}
      <div className="flex flex-wrap items-center gap-2 shrink-0">
        <h4 className="text-xs font-semibold flex items-center gap-1.5 text-(--text-dim)"><i className="ri-magic-line" /> {t('promptpreview.title')}</h4>
        <select
          value={handle}
          onChange={(e) => setHandle(e.target.value)}
          className="ui-input text-xs py-1"
        >
          {!profiles && <option>{t('promptpreview.loading')}</option>}
          {profiles?.length === 0 && <option value="">{t('promptpreview.noDriven')}</option>}
          {profiles?.map((p) => (
            <option key={p.handle} value={p.handle}>
              {t('promptpreview.accountOption', { handle: p.handle, mode: DRIVING_MODES.find((m) => m.key === p.drivingMode)?.label ?? p.drivingMode })}
            </option>
          ))}
        </select>
        <Button
          variant="primary"
          size="sm"
          icon="ri-play-line"
          disabled={!handle || st.run.loading}
          onClick={() => void runPromptForReal({ handle, task: taskOrDefault(task), overrides: ov })}
        >
          {st.run.loading ? t('promptpreview.running') : t('promptpreview.run')}
        </Button>
      </div>
      <input
        value={task}
        onChange={(e) => onTask(e.target.value)}
        placeholder={defaultTask}
        className="ui-input w-full text-xs shrink-0"
      />

      <div className="flex gap-3 flex-1 min-h-0">
        {/* 左：参数滑块 + 分档标尺 */}
        <div className="w-64 shrink-0 min-h-0 overflow-y-auto pr-1 flex flex-col gap-2">
          <div className="text-[11px] text-(--text-dim) shrink-0">{t('promptpreview.slidersHint')}</div>
          {dims.map((d) => (
            <div key={`${d.group}.${d.name}`} className="shrink-0 bg-(--surface) border border-(--border) rounded-[10px] p-2">
              <div className="flex items-center justify-between text-[11px] mb-1">
                <span className="text-(--text-dim)" title={`${groupLabel[d.group]} · ${d.name}`}>{d.zh ?? d.name}</span>
                {d.kind !== 'enum' && (
                  <span className="text-(--text)">{Number(ov[d.name] ?? d.value).toFixed(d.range[1] - d.range[0] <= 1 ? 2 : 0)}</span>
                )}
              </div>
              {d.kind === 'enum' ? (
                // 文本维度：有候选值出下拉；无候选值（开放文本）出输入框直接填。
                (d.values ?? []).length ? (
                  <select
                    className="ui-input w-full text-xs"
                    value={String(ov[d.name] ?? d.value)}
                    onChange={(e) => onSlide(d.name, e.target.value)}
                  >
                    {(d.values ?? []).map((v) => <option key={v} value={v}>{v}</option>)}
                    {!(d.values ?? []).includes(String(ov[d.name] ?? d.value)) && <option value={String(ov[d.name] ?? d.value)}>{String(ov[d.name] ?? d.value)}</option>}
                  </select>
                ) : (
                  <input
                    className="ui-input w-full text-xs"
                    value={String(ov[d.name] ?? d.value)}
                    onChange={(e) => onSlide(d.name, e.target.value)}
                  />
                )
              ) : (
                <input
                  type="range"
                  min={d.range[0]} max={d.range[1]} step={stepOf(d.range)}
                  value={Number(ov[d.name] ?? d.value)}
                  onChange={(e) => onSlide(d.name, Number(e.target.value))}
                  className="w-full accent-(--accent) cursor-pointer"
                />
              )}
              {d.bands.length > 0 ? (
                <div className="flex flex-wrap gap-1 mt-1">
                  {d.bands.map((b, i) => (
                    <span
                      key={i}
                      className={`text-[10px] px-1 rounded border ${b.hit ? 'border-(--accent) text-(--accent)' : 'border-(--border) text-(--text-dim)'}`}
                      style={b.hit ? { background: 'color-mix(in oklab, var(--accent) 14%, transparent)' } : undefined}
                    >
                      {bandLabel(b, t('promptpreview.fullRange'))}
                    </span>
                  ))}
                </div>
              ) : (
                <div className="text-[10px] text-(--text-dim) mt-1">{t('promptpreview.noBand')}</div>
              )}
            </div>
          ))}
          {!dims.length && !st.loading && <div className="text-[11px] text-(--text-dim)">{st.msg ?? t('promptpreview.pickChar')}</div>}
        </div>

        {/* 右：提示词逐块 + 真跑产出（高度不够时本栏内部滚动，不压矮各块） */}
        <div className="flex-1 min-w-0 min-h-0 overflow-y-auto flex flex-col gap-2">
          {st.loading && <p className="text-(--text-dim) text-sm">{t('promptpreview.buildingPrompt')}</p>}
          {!st.loading && st.msg && !st.resp && <p className="text-(--text-dim) text-sm">{st.msg}</p>}
          {st.resp?.sections.map((s, i) => (
            <div key={i} className="shrink-0 border border-(--border) rounded-[10px] overflow-hidden">
              <div className="flex items-center justify-between px-2 py-1 bg-(--card) text-[11px]">
                <span className="text-(--text) font-medium">{s.title}</span>
                <span className="text-(--text-dim)">{s.source}</span>
              </div>
              <pre className="px-2 py-1.5 text-xs text-(--text) whitespace-pre-wrap font-sans">{s.text}</pre>
            </div>
          ))}

          {(st.run.loading || st.run.text || st.run.msg) && (
            <div className="shrink-0 border border-(--accent) rounded-[10px] overflow-hidden mt-1">
              <div className="px-2 py-1 bg-(--card) text-[11px] text-(--accent) flex items-center gap-1"><i className="ri-sparkling-line" /> {t('promptpreview.realOutput')}</div>
              <div className="px-2 py-1.5 text-sm whitespace-pre-wrap">
                {st.run.loading ? <span className="text-(--text-dim)">{t('promptpreview.running')}</span> : (st.run.text ?? <span className="text-(--text-dim)">{st.run.msg}</span>)}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* 反向视图：贴一段"发生的事"，看 Status agent 怎么调参数 */}
      <StatusReverseView handle={handle} overrides={ov} />
    </div>
  );
}

/** 反向视图组件：输入事件 → Status agent 判断 → 参数变化。 */
function StatusReverseView({ handle, overrides }: { handle: string; overrides: Record<string, number | string> }) {
  const { t } = useI18n();
  const [event, setEvent] = useState('');
  const ss = useStatusPreview();

  function analyze(): void {
    if (!handle || !event.trim()) return;
    void runStatusPreview({ handle, event: event.trim(), overrides });
  }

  return (
    // 反向视图固定在底部、不撑爆面板：shrink-0 + 结果区各自内部滚动。
    <div className="border-t border-(--border) pt-3 mt-1 shrink-0 max-h-[38%] overflow-y-auto">
      <h4 className="text-xs font-semibold text-(--text-dim) flex items-center gap-1.5 mb-2">
        <i className="ri-arrow-go-back-line" /> {t('promptpreview.reverseTitle')}
      </h4>
      <div className="flex gap-2 items-end">
        <textarea
          value={event}
          onChange={(e) => setEvent(e.target.value)}
          placeholder={t('promptpreview.eventPh')}
          rows={2}
          className="ui-input flex-1 text-xs resize-y"
        />
        <Button
          variant="primary"
          size="sm"
          className="shrink-0"
          disabled={!handle || !event.trim() || ss.loading}
          onClick={analyze}
        >
          {ss.loading ? t('promptpreview.analyzing') : t('promptpreview.analyze')}
        </Button>
      </div>

      {ss.error && <p className="text-xs text-(--crit) mt-2">{ss.error}</p>}

      {ss.applied && ss.applied.length > 0 && (
        <div className="mt-2 border border-(--border) rounded-[10px] overflow-hidden">
          <div className="px-2 py-1 bg-(--card) text-[11px] text-(--text-dim)">{t('promptpreview.appliedChanges')}</div>
          <div className="px-2 py-1.5 text-xs space-y-1">
            {ss.applied.map((a, i) => (
              <div key={i} className="flex items-center gap-2">
                <span className="text-(--text) font-medium">{a.param}</span>
                <span className="text-(--text-dim)">
                  {typeof a.before === 'number' ? a.before.toFixed(1) : `「${a.before}」`} → {typeof a.after === 'number' ? a.after.toFixed(1) : `「${a.after}」`}
                </span>
                <span className="text-(--text-dim) text-[10px]">({a.note})</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {ss.rejected && ss.rejected.length > 0 && (
        <div className="mt-2 border border-(--crit)/40 rounded-[10px] overflow-hidden">
          <div className="px-2 py-1 bg-(--card) text-[11px] text-(--crit)">{t('promptpreview.rejectedOps')}</div>
          <div className="px-2 py-1.5 text-xs space-y-1">
            {ss.rejected.map((r, i) => (
              <div key={i} className="text-(--crit)">{t('promptpreview.rejectedItem', { param: r.param, reason: r.reason })}</div>
            ))}
          </div>
        </div>
      )}

      {ss.applied && ss.applied.length === 0 && !ss.error && (
        <p className="text-xs text-(--text-dim) mt-2">{t('promptpreview.noChange')}</p>
      )}
    </div>
  );
}
