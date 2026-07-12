import { useState } from 'react';
import { Button, useI18n } from '@socialsim/ui';
import type { PanelProps } from './types.js';
import { usePreview, reroll, getPreviewVars, setPreviewVars } from '../state/preview-bus.js';

/**
 * 预览器面板（独立面板）：订阅预览总线，随机模拟一条并**按槽位拆解**可视化——
 * 每个出现的槽贡献一段，用彩色虚线框 + 浅背景标出，下方连线标注它来自哪个组件；没出现的槽不显示。
 * 顶部提示本次用的语法（池子预览时即可看出随机选了哪套语法）。
 * 已按重构重建表现层：设计系统组件 + 令牌 + 全 i18n；可视化逻辑复用。
 */

// 按组件名散列取一个可辨识的强调色，让"同组件=同颜色"在拆解视图里对得上。
const PALETTE = ['var(--accent)', 'var(--accent-2)', 'var(--c3)', 'var(--good)', 'var(--warn)', 'var(--crit)'];
function colorOf(s: string): string {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return PALETTE[h % PALETTE.length]!;
}

export function PreviewerPanel(_props: PanelProps) {
  const { t } = useI18n();
  const st = usePreview();
  // slangDensity 预览变量：作用于含表达式概率（如 prob="slangDensity"）的槽位。空 = 用默认。
  const [sd, setSd] = useState<string>(() => {
    const v = getPreviewVars().slangDensity;
    return typeof v === 'number' ? String(v) : '';
  });
  function applySd(next: string): void {
    setSd(next);
    setPreviewVars(next === '' ? {} : { slangDensity: Number(next) });
  }
  return (
    <div className="flex flex-col h-full text-(--text)">
      <div className="flex flex-wrap items-center gap-2 px-3 py-2 border-b border-(--border) bg-(--glass-2) backdrop-blur-md text-xs">
        <i className="ri-eye-line text-(--accent)" />
        <span className="font-semibold">{t('previewer.title')}</span>
        {st.sample && (
          <Button size="sm" variant="ghost" icon="ri-refresh-line" className="ml-auto" onClick={reroll}>
            {t('previewer.reroll')}
          </Button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-3">
        <div className="flex items-center gap-2 mb-3 text-[11px] text-(--text-dim)">
          <span title={t('previewer.slangDensity.hint')}>{t('previewer.slangDensity.label')}</span>
          <input
            type="number"
            min={0}
            max={1}
            step="0.1"
            value={sd}
            placeholder={t('previewer.slangDensity.ph')}
            onChange={(e) => applySd(e.target.value)}
            className="ui-input w-16 text-xs"
          />
        </div>

        {st.loading && <p className="text-(--text-dim) text-sm">{t('previewer.assembling')}</p>}
        {!st.loading && st.msg && <p className="text-(--text-dim) text-sm">{st.msg}</p>}
        {!st.loading && !st.msg && !st.sample && <p className="text-(--text-dim) text-sm">{t('previewer.emptyHint')}</p>}

        {st.sample && (
          <div>
            <div className="text-[11px] text-(--text-dim) mb-2">
              {t('previewer.grammar')}
              <span className="text-(--text)">{st.sample.grammar}</span>
            </div>
            <div className="flex flex-wrap gap-2 items-start">
              {st.sample.segments.map((seg, i) => {
                if (seg.status === 'shown') {
                  const c = colorOf(seg.component ?? '');
                  return (
                    <div key={i} className="flex flex-col items-center">
                      <div
                        className="border border-dashed rounded-lg px-2 py-1 text-sm"
                        style={{ borderColor: c, background: `color-mix(in oklab, ${c} 13%, transparent)` }}
                      >
                        {seg.text}
                      </div>
                      <div className="w-px h-3" style={{ background: c }} />
                      <div className="text-[10px] whitespace-nowrap" style={{ color: c }}>{seg.component}</div>
                    </div>
                  );
                }
                // 未出现的槽：红色虚线框 + 候选组件（划掉）+ 原因
                const reason = seg.status === 'excluded' ? t('previewer.reason.excluded') : t('previewer.reason.dropped');
                return (
                  <div key={i} className="flex flex-col items-center opacity-80">
                    <div
                      className="border border-dashed rounded-lg px-2 py-1 text-sm line-through text-(--text-dim)"
                      style={{ borderColor: 'var(--crit)', background: 'color-mix(in oklab, var(--crit) 12%, transparent)' }}
                    >
                      {seg.components.join('/') || '—'}
                    </div>
                    <div className="w-px h-3" style={{ background: 'var(--crit)' }} />
                    <div className="text-[10px] whitespace-nowrap text-(--crit)">{reason}</div>
                  </div>
                );
              })}
            </div>
            <div className="text-sm mt-3 text-(--text-dim)">
              {t('previewer.composed')}
              <span className="text-(--text)">{st.sample.text}</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
