import { useState } from 'react';
import { useI18n } from '@socialsim/ui';
import type { PanelProps } from './types.js';
import { PanelBody } from '../shell/PanelBody.js';
import { ComingSoon } from './ComingSoon.js';
import { infoOn } from '../state/info-store.js';

/**
 * 搭世界枢纽（docs/editor-redesign.md §3/§5）：把整个世界共享的旋钮聚到一处，与单个实体
 * （角色/话题）的编辑物理分开。左侧子导航切世界旋钮，右侧渲染对应编辑面（复用现有面板）。
 * 已按重构重建表现层：走设计系统令牌 + 全 i18n（label/info 为文案键，见 i18n/messages.ts）。
 */

interface Knob {
  key: string;
  /** i18n 键（worldhub.<key>.label / .info）。 */
  icon: string;
  panel?: string;
  params?: Record<string, unknown>;
  coming?: string;
}

const KNOBS: Knob[] = [
  { key: 'lore', icon: 'ri-booklet-line', panel: 'lore' },
  { key: 'pools', icon: 'ri-stack-line', panel: 'pools' },
  { key: 'roster', icon: 'ri-group-2-line', panel: 'roster' },
  { key: 'media', icon: 'ri-image-2-line', panel: 'media' },
  { key: 'params', icon: 'ri-sliders-line', panel: 'params' },
  { key: 'topics', icon: 'ri-hashtag', panel: 'topics' },
  { key: 'factions', icon: 'ri-sword-line', panel: 'factions' },
  { key: 'tuning', icon: 'ri-equalizer-line', panel: 'tuning' },
  { key: 'aura', icon: 'ri-user-star-line', panel: 'aura' },
];

export function WorldSetupHub(_props: PanelProps) {
  const { t } = useI18n();
  const [sel, setSel] = useState('lore');
  const cur = KNOBS.find((k) => k.key === sel) ?? KNOBS[0]!;
  return (
    <div className="flex h-full min-h-0">
      {/* 左侧世界旋钮导航（玻璃质感，圆角选中行） */}
      <div className="w-48 shrink-0 border-r border-(--border) bg-(--glass-2) backdrop-blur-md overflow-y-auto py-2 px-1.5 flex flex-col gap-0.5">
        <div className="px-2.5 pt-0.5 pb-1.5 text-[10.5px] uppercase tracking-wide text-(--text-faint) font-medium">
          {t('worldhub.header')}
        </div>
        {KNOBS.map((k) => {
          const on = k.key === sel;
          const label = t(`worldhub.${k.key}.label`);
          return (
            <button
              key={k.key}
              onClick={() => setSel(k.key)}
              title={label}
              {...infoOn(t(`worldhub.${k.key}.info`))}
              className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-[10px] text-[12.5px] cursor-pointer transition-all duration-150 ${
                on ? 'text-(--accent) font-medium' : 'text-(--text-dim) hover:text-(--text) hover:bg-(--surface)'
              }`}
              style={on ? { background: 'color-mix(in oklab, var(--accent) 14%, transparent)' } : undefined}
            >
              <i className={`${k.icon} text-[15px]`} />
              <span className="flex-1 text-left truncate">{label}</span>
              {k.coming && <i className="ri-hammer-line text-[10px] opacity-50" />}
            </button>
          );
        })}
      </div>
      {/* 右侧内容：最小宽度地板，窄时横向滚动不挤压穿模 */}
      <div className="flex-1 min-w-0 min-h-0 overflow-auto">
        <div className="h-full min-w-[320px]">
          {cur.panel ? (
            <PanelBody type={cur.panel} params={cur.params} />
          ) : (
            <ComingSoon label={t(`worldhub.${cur.key}.label`)} hint={cur.coming} />
          )}
        </div>
      </div>
    </div>
  );
}
