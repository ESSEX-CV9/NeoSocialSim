import { useState } from 'react';
import type { PanelProps } from './types.js';
import { PanelBody } from '../shell/PanelBody.js';
import { ComingSoon } from './ComingSoon.js';
import { infoOn } from '../state/info-store.js';

/**
 * 搭世界枢纽（docs/editor-redesign.md §3/§5）：把整个世界共享的旋钮聚到一处，
 * 与单个实体（角色/话题）的编辑物理分开。左侧子导航切世界旋钮，右侧渲染对应编辑面。
 * 已实现的复用现有面板；话题/派系/调参/参数定义先占位为「待建」引导。
 */

interface Knob {
  key: string;
  label: string;
  icon: string;
  info: string;
  panel?: string;
  params?: Record<string, unknown>;
  coming?: string;
}

const KNOBS: Knob[] = [
  { key: 'lore', label: '设定文档', icon: 'ri-booklet-line', info: '世界观设定，大模型生成内容时按需查阅。', panel: 'lore' },
  { key: 'pools', label: '内容池', icon: 'ri-stack-line', info: '最廉价的兜底内容——模板碎片拼句，只在没有大模型内容时用。', panel: 'pools' },
  { key: 'roster', label: '人口·锚点', icon: 'ri-group-2-line', info: '氛围人口册与锚点氛围号声明（新闻号/机构号这类常驻面孔）。', panel: 'roster' },
  { key: 'media', label: '媒体库', icon: 'ri-image-2-line', info: '全世界媒体的聚合总览——谁的号存了什么图/视频。单账号图库管理在建角色的媒体页签。', panel: 'media' },
  {
    key: 'params',
    label: '参数定义',
    icon: 'ri-sliders-line',
    info: '定义角色内心由哪些数字构成、怎么随时间变、大模型能不能动。',
    panel: 'params',
  },
  {
    key: 'topics',
    label: '话题',
    icon: 'ri-hashtag',
    info: '话题档案：背景、常聊角度、典型看法、说话习惯、例帖、受众词与指定名单——批量写手对圈子的全部认知。',
    panel: 'topics',
  },
  {
    key: 'factions',
    label: '派系与对立',
    icon: 'ri-sword-line',
    info: '角色属于哪些圈子、哪些圈子互为对家——决定兴趣与立场对立。',
    panel: 'factions',
  },
  {
    key: 'tuning',
    label: '确定性调参',
    icon: 'ri-equalizer-line',
    info: '心情回落速率、发帖概率、撕架门槛等世界旋钮；内容节奏档（世界每真实小时冒多少条）在 pace 组。',
    panel: 'tuning',
  },
  {
    key: 'aura',
    label: '真人玩家',
    icon: 'ri-user-star-line',
    info: '真人玩家的光环档位（世界有多捧他的帖）与设定档（他在这世界里是谁，喂剧情 agent 与 NPC 备料）。',
    panel: 'aura',
  },
];

export function WorldSetupHub(_props: PanelProps) {
  const [sel, setSel] = useState('lore');
  const cur = KNOBS.find((k) => k.key === sel) ?? KNOBS[0]!;
  return (
    <div className="flex h-full min-h-0">
      <div className="w-44 shrink-0 border-r border-(--border) bg-(--panel2) overflow-y-auto py-2">
        <div className="px-3 pb-1.5 text-[11px] text-(--dim)">世界旋钮 · 整个世界共享</div>
        {KNOBS.map((k) => {
          const on = k.key === sel;
          return (
            <button
              key={k.key}
              onClick={() => setSel(k.key)}
              {...infoOn(k.info)}
              className={`w-full flex items-center gap-2 px-3 py-1.5 text-xs cursor-pointer ${
                on ? 'bg-[#15202b] text-(--blue) shadow-[inset_3px_0_0_var(--blue)]' : 'text-(--text) hover:bg-[#1a1d22]'
              }`}
            >
              <i className={k.icon} />
              <span className="flex-1 text-left truncate">{k.label}</span>
              {k.coming && <i className="ri-hammer-line text-[10px] opacity-50" />}
            </button>
          );
        })}
      </div>
      {/* 同外壳栏：给面板内容最小宽度地板，窄时横向滚动不挤压穿模。 */}
      <div className="flex-1 min-w-0 min-h-0 overflow-auto">
        <div className="h-full min-w-80">
          {cur.panel ? <PanelBody type={cur.panel} params={cur.params} /> : <ComingSoon label={cur.label} hint={cur.coming} />}
        </div>
      </div>
    </div>
  );
}
