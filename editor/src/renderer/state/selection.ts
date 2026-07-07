import { useSyncExternalStore } from 'react';
import type { TimelineBlock } from '../panels/timeline-model.js';
import type { StoryItem } from '../panels/timeline-story.js';

/**
 * 跨面板选中态：时间轴点选一个块，检视器面板订阅展示其详情。
 * 两类选中互斥——账号维度的帖子/互动块（block）与剧情维度的旁白/生活线/意向（story），
 * 设置任一即清空另一。面板各自独立挂载，用模块级 pub/sub 单例做共享态，避免跨 dockview 面板传 props。
 */

/** 剧情维度选中：条目 + 所在轨道显示名（laneName 供检视器标头；item.lane 是 handle，写入用）。 */
export interface StorySelection {
  item: StoryItem;
  laneName: string;
}

let selected: TimelineBlock | null = null;
let selectedStory: StorySelection | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  for (const l of listeners) l();
}

/** 设置（或清空）当前选中的块，通知所有订阅面板。 */
export function setSelectedBlock(b: TimelineBlock | null): void {
  selected = b;
  if (b) selectedStory = null;
  notify();
}

/** 设置（或清空）当前选中的剧情条目（旁白/生活线/意向），通知所有订阅面板。 */
export function setSelectedStory(s: StorySelection | null): void {
  selectedStory = s;
  if (s) selected = null;
  notify();
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

function getSnapshot(): TimelineBlock | null {
  return selected;
}

function getStorySnapshot(): StorySelection | null {
  return selectedStory;
}

/** 订阅当前选中的块（null 表示未选）。 */
export function useSelectedBlock(): TimelineBlock | null {
  return useSyncExternalStore(subscribe, getSnapshot);
}

/** 订阅当前选中的剧情条目（null 表示未选）。 */
export function useSelectedStory(): StorySelection | null {
  return useSyncExternalStore(subscribe, getStorySnapshot);
}
