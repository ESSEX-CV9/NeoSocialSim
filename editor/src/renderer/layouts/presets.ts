import type { DockviewApi } from 'dockview';
import { panelById } from '../panels/registry.js';

/**
 * 推荐布局：默认以面板类型从左到右铺并列窗格；个别预设可给 build 自定义二维布局。
 * 面板未实现的先用占位组件呈现。
 */
export interface Preset {
  id: string;
  name: string;
  panes: string[];
  /** 自定义布局构建器（覆盖默认的横排 panes）。 */
  build?: (api: DockviewApi) => void;
}

export const PRESETS: Preset[] = [
  // 观察：控制台顶部通栏；下方时间轴(宽) | 检视器(窄)并排。
  { id: 'observe', name: '观察', panes: ['console', 'timeline', 'inspector'], build: buildObserve },
  { id: 'npc', name: 'NPC 建设', panes: ['npc', 'inspector'] },
  { id: 'pools', name: '内容池', panes: ['pools', 'pools', 'preview'], build: buildPools },
  { id: 'sandbox', name: '模拟沙盒', panes: ['sandbox', 'sandbox-npc'], build: buildSandbox },
  // LLM：左 LLM 配置 | 中 Agent 观测 | 右 信息流。
  { id: 'llm', name: 'LLM', panes: ['llm', 'sandbox-agent', 'sandbox'] },
  { id: 'lore', name: '设定', panes: ['lore', 'inspector'] },
];

export const DEFAULT_PRESET = PRESETS[0]!;

/** 应用一个预设：有 build 用 build，否则横排 panes。 */
export function applyPreset(api: DockviewApi, preset: Preset): void {
  if (preset.build) {
    api.clear();
    preset.build(api);
  } else {
    applyPanes(api, preset.panes);
  }
}

/** 清空并按面板类型从左到右铺设窗格。 */
export function applyPanes(api: DockviewApi, panes: string[]): void {
  api.clear();
  let prevId: string | undefined;
  panes.forEach((type, i) => {
    const def = panelById[type];
    const panel = api.addPanel({
      id: `pane-${i + 1}`,
      component: 'pane-host',
      title: def?.title ?? type,
      params: { panelType: type },
      ...(prevId ? { position: { referencePanel: prevId, direction: 'right' as const } } : {}),
    });
    prevId = panel.id;
  });
}

/** 内容池布局：左 内容池（语法）| 右上 内容池（组件）/ 右下 预览器。 */
function buildPools(api: DockviewApi): void {
  api.clear();
  const base = (id: string, type: string, params: Record<string, unknown>) => ({
    id,
    component: 'pane-host',
    title: panelById[type]?.title ?? type,
    params: { panelType: type, ...params },
  });
  api.addPanel(base('pane-1', 'pools', { tab: 'grammar' }));
  // 右侧再开一个内容池面板，默认组件 tab（便于把组件拖进左边语法槽位）。
  const right = api.addPanel({ ...base('pane-2', 'pools', { tab: 'component' }), position: { referencePanel: 'pane-1', direction: 'right' } });
  // 预览器贴在右侧面板下方。
  api.addPanel({ ...base('pane-3', 'preview', {}), position: { referencePanel: right.id, direction: 'below' } });
}

/**
 * 模拟沙盒布局：左列上=信息流(宽高) / 下=[沙盒 Agent | LLM 配置] 页签；右列=[沙盒 NPC | 人设话术] 页签(窄)。
 * 同组页签 = addPanel 不带 direction、referencePanel 指向组内任一面板。
 */
function buildSandbox(api: DockviewApi): void {
  api.clear();
  const base = (id: string, type: string) => ({
    id,
    component: 'pane-host',
    title: panelById[type]?.title ?? type,
    params: { panelType: type },
  });
  // 左上：信息流。
  const feed = api.addPanel(base('pane-1', 'sandbox'));
  // 右栏：沙盒 NPC + 人设话术（同组页签），窄、贯穿全高。
  const npc = api.addPanel({ ...base('pane-2', 'sandbox-npc'), position: { referencePanel: feed.id, direction: 'right' } });
  api.addPanel({ ...base('pane-3', 'persona'), position: { referencePanel: npc.id } });
  // 左下：沙盒 Agent + LLM 配置（同组页签）。
  const agent = api.addPanel({ ...base('pane-4', 'sandbox-agent'), position: { referencePanel: feed.id, direction: 'below' } });
  api.addPanel({ ...base('pane-5', 'llm'), position: { referencePanel: agent.id } });
  try {
    npc.api.setSize({ width: 360 }); // 右栏窄
    const totalH = api.height > 0 ? api.height : window.innerHeight - 72;
    feed.api.setSize({ height: Math.round(totalH * 0.58) }); // 左列信息流占上方约 3/5
  } catch {
    /* 容器尺寸未就绪时忽略，用默认比例 */
  }
}

/** 观察布局：控制台顶部通栏；下方 时间轴(宽) | 检视器(窄) 并排。 */
function buildObserve(api: DockviewApi): void {
  const base = (id: string, type: string) => ({
    id,
    component: 'pane-host',
    title: panelById[type]?.title ?? type,
    params: { panelType: type },
  });

  api.addPanel(base('pane-1', 'console'));
  // 时间轴在控制台正下方撑满底部整行；默认要占总高 3/5（控制台占 2/5）。
  const timeline = api.addPanel({ ...base('pane-2', 'timeline'), position: { referencePanel: 'pane-1', direction: 'below' } });
  // 检视器贴在时间轴右侧，较窄。
  const inspector = api.addPanel({ ...base('pane-3', 'inspector'), position: { referencePanel: timeline.id, direction: 'right' } });
  try {
    inspector.api.setSize({ width: 300 }); // 检视器窄栏
    // 时间轴占总高 3/5：容器高用 dockview 测得的高度，未就绪则退回视口高减去顶栏/状态条。
    const totalH = api.height > 0 ? api.height : window.innerHeight - 72;
    timeline.api.setSize({ height: Math.round(totalH * 0.6) });
  } catch {
    /* 容器尺寸未就绪时忽略，用默认比例 */
  }
}
