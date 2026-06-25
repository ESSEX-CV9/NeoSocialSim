import { useState } from 'react';
import type { IDockviewPanelProps } from 'dockview';
import type { SandboxNpcDto } from '@socialsim/shared';
import { useSandbox, setSelectedNpc } from '../state/sandbox-bus.js';

/**
 * 沙盒 NPC 内态检视器（紧凑名册 + 行内展开）：一行一个 NPC，可搜索/排序、一眼扫全部（适配 10–40 号）；
 * 点行就地展开该号完整内态（心情五维 / 性格 / 关系 / 短记忆）。肉眼判断像不像活人的主要窗口。
 */

const STATE_ZH: Record<string, string> = {
  Offline: '离线', Lurking: '潜水', Browsing: '浏览', Composing: '发帖中',
  InThread: '追串', Beefing: '对线', Hyped: '亢奋', Tilted: '破防',
};
const STATE_COLOR: Record<string, string> = {
  Offline: 'var(--dim)', Lurking: 'var(--dim)', Browsing: 'var(--blue)', Composing: 'var(--blue)',
  InThread: '#56d4bb', Beefing: 'var(--pink)', Hyped: 'var(--amber)', Tilted: '#b388ff',
};
/** 排序时的"活跃强度"优先级（数大越靠前）。 */
const STATE_RANK: Record<string, number> = {
  Beefing: 8, InThread: 7, Hyped: 6, Composing: 5, Browsing: 4, Tilted: 3, Lurking: 2, Offline: 1,
};
const ARCH_ZH: Record<string, string> = { kol: 'KOL', active: '活跃', regular: '普通', lurker: '潜水' };
const MEM_ZH: Record<string, string> = {
  liked_received: '被赞', reply_received: '被回复', replied_to: '回复了', own_post_dead: '帖子没人理',
};

const MOOD_META: { key: keyof SandboxNpcDto['mood']; label: string; signed?: boolean; color: string }[] = [
  { key: 'energy', label: '精力', color: 'var(--blue)' },
  { key: 'valence', label: '心情', signed: true, color: 'var(--green)' },
  { key: 'volatility', label: '易燃', color: 'var(--pink)' },
  { key: 'boredom', label: '无聊', color: 'var(--amber)' },
  { key: 'confidence', label: '自信', color: '#b388ff' },
];
/** 名册行里的迷你心情条（单字标签）。 */
const MINI = [
  { key: 'energy' as const, ch: '精', color: 'var(--blue)' },
  { key: 'valence' as const, ch: '心', signed: true, color: 'var(--green)' },
  { key: 'volatility' as const, ch: '燃', color: 'var(--pink)' },
  { key: 'confidence' as const, ch: '信', color: '#b388ff' },
];

type SortKey = 'default' | 'state' | 'valence' | 'followers';

function fmtCount(n: number): string {
  if (n >= 10000) return `${(n / 10000).toFixed(1)}w`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(Math.round(n));
}

export function SandboxInspectorPanel(_props: IDockviewPanelProps) {
  const { snap, selectedNpc } = useSandbox();
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<SortKey>('default');

  if (!snap?.loaded) {
    return <div className="p-3 text-(--dim) text-sm">沙盒未加载。在信息流面板「加载当前世界」后在此查看 NPC 内态。</div>;
  }

  const npcs = snap.npcs;
  const nameOf = (id: number): string => npcs.find((n) => n.userId === id)?.displayName ?? `#${id}`;
  const onlineCount = npcs.filter((n) => n.activity.state !== 'Offline').length;

  const ql = q.trim().toLowerCase();
  let rows = ql
    ? npcs.filter((n) => n.displayName.toLowerCase().includes(ql) || n.handle.toLowerCase().includes(ql))
    : npcs.slice();
  if (sort === 'state') rows.sort((a, b) => (STATE_RANK[b.activity.state] ?? 0) - (STATE_RANK[a.activity.state] ?? 0));
  else if (sort === 'valence') rows.sort((a, b) => b.mood.valence - a.mood.valence);
  else if (sort === 'followers') rows.sort((a, b) => b.followers - a.followers);

  const selCls = 'bg-(--chip) border-(--border) text-(--text)';

  return (
    <div className="flex flex-col h-full text-(--text)">
      {/* 搜索 + 排序 + 计数 */}
      <div className="flex items-center gap-2 p-2 border-b border-(--border)">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="搜索 NPC…"
          className="flex-1 min-w-0 px-2 py-1 text-xs rounded-lg bg-(--chip) border border-(--border) text-(--text) outline-none"
        />
        <select
          value={sort}
          onChange={(e) => setSort(e.target.value as SortKey)}
          className="px-1.5 py-1 text-xs rounded-lg bg-(--chip) border border-(--border) text-(--text) cursor-pointer"
        >
          <option value="default">顺序</option>
          <option value="state">按状态</option>
          <option value="valence">按心情</option>
          <option value="followers">按粉丝</option>
        </select>
      </div>
      <div className="px-2.5 py-1 text-[11px] text-(--dim) border-b border-[#15171b]">
        共 {npcs.length} 人 · {onlineCount} 在线{ql && ` · 命中 ${rows.length}`}
      </div>

      {/* 名册：一行一 NPC，点行展开 */}
      <div className="flex-1 overflow-y-auto">
        {rows.map((n) => {
          const open = n.userId === selectedNpc;
          return (
            <div key={n.userId} className="border-b border-[#15171b]">
              <button
                onClick={() => setSelectedNpc(open ? null : n.userId)}
                className={`w-full flex items-center gap-2 px-2.5 py-1.5 text-left cursor-pointer hover:bg-[#1a1d21] ${open ? selCls : ''}`}
              >
                <i className={`ri-arrow-${open ? 'down' : 'right'}-s-line text-(--dim) shrink-0`} />
                <span className="text-xs font-medium truncate w-20 shrink-0">{n.displayName}</span>
                <span
                  className="text-[10px] px-1 py-0.5 rounded shrink-0"
                  style={{ color: STATE_COLOR[n.activity.state], background: '#ffffff10' }}
                >
                  {STATE_ZH[n.activity.state] ?? n.activity.state}
                </span>
                <span className="flex items-center gap-1.5 ml-auto shrink-0">
                  {MINI.map((m) => (
                    <MiniBar key={m.key} ch={m.ch} value={n.mood[m.key]} signed={m.signed} color={m.color} />
                  ))}
                </span>
              </button>
              {open && <NpcDetail npc={n} nameOf={nameOf} />}
            </div>
          );
        })}
        {rows.length === 0 && <p className="p-3 text-(--dim) text-sm">没有匹配的 NPC。</p>}
      </div>
    </div>
  );
}

/** 名册行里的迷你心情条：单字标签 + 一小段彩条。 */
function MiniBar({ ch, value, signed, color }: { ch: string; value: number; signed?: boolean | undefined; color: string }) {
  const pct = signed ? Math.min(100, Math.abs(value)) : Math.max(0, Math.min(100, value));
  return (
    <span className="flex items-center gap-0.5" title={`${ch} ${value}`}>
      <span className="text-[9px] text-(--dim)">{ch}</span>
      <span className="relative inline-block w-5 h-1.5 rounded-sm bg-(--chip) overflow-hidden">
        <span className="absolute left-0 top-0 bottom-0 rounded-sm" style={{ width: `${pct}%`, background: color }} />
      </span>
    </span>
  );
}

function NpcDetail({ npc, nameOf }: { npc: SandboxNpcDto; nameOf: (id: number) => string }) {
  const p = npc.persona;
  const rels = npc.relationships.filter((e) => Math.abs(e.affinity) >= 1 || e.salience > 0.05).slice(0, 8);
  return (
    <div className="px-3 pb-3 pt-1 bg-[#15171b]">
      <div className="text-[11px] text-(--dim) mb-2">
        @{npc.handle} · {ARCH_ZH[npc.archetype] ?? npc.archetype} · {fmtCount(npc.followers)} 粉 · {npc.factions.join('/')}
      </div>

      <h5 className="text-[11px] font-semibold text-(--dim) mb-1">心情</h5>
      <div className="space-y-1 mb-2.5">
        {MOOD_META.map((m) => (
          <MoodRow key={m.key} label={m.label} value={npc.mood[m.key]} signed={m.signed} color={m.color} />
        ))}
      </div>

      <h5 className="text-[11px] font-semibold text-(--dim) mb-1">性格</h5>
      <div className="text-[11px] text-(--dim) mb-2.5 leading-relaxed">
        善恶 {npc.alignment.morality} · 秩序 {npc.alignment.lawfulness} · 好战 {p.combativeness} · 党性 {p.partisanship}
        {' '}· 找事 {p.chaosSeeking} · 玻璃心 {p.insecurity} · 社交 {p.socialNeed} · 耐心 {p.attentionSpan}
      </div>

      <h5 className="text-[11px] font-semibold text-(--dim) mb-1">关系</h5>
      {rels.length === 0 ? (
        <p className="text-[11px] text-(--dim) mb-2.5">还没和谁建立交情。</p>
      ) : (
        <div className="flex flex-wrap gap-1.5 mb-2.5">
          {rels.map((e) => (
            <span
              key={e.otherId}
              className="text-[11px] px-1.5 py-0.5 rounded bg-(--chip) border border-(--border)"
              style={{ color: e.affinity >= 0 ? 'var(--green)' : 'var(--pink)' }}
              title={`熟悉度 ${e.salience}`}
            >
              {nameOf(e.otherId)} {e.affinity >= 0 ? '+' : ''}{e.affinity}
            </span>
          ))}
        </div>
      )}

      <h5 className="text-[11px] font-semibold text-(--dim) mb-1">最近经历</h5>
      {npc.memory.length === 0 ? (
        <p className="text-[11px] text-(--dim)">暂无。</p>
      ) : (
        <ul className="text-[11px] text-(--dim) space-y-0.5">
          {npc.memory.slice(-6).reverse().map((m, i) => (
            <li key={i}>
              {MEM_ZH[m.type] ?? m.type}
              {m.from !== undefined && ` · 来自 ${nameOf(m.from)}`}
              {m.to !== undefined && ` · 对 ${nameOf(m.to)}`}
              {m.sentiment && ` (${m.sentiment === 'hostile' ? '敌意' : m.sentiment === 'friendly' ? '友好' : '中性'})`}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function MoodRow({ label, value, signed, color }: { label: string; value: number; signed?: boolean | undefined; color: string }) {
  let leftPct: number;
  let widthPct: number;
  if (signed) {
    const half = Math.min(50, (Math.abs(value) / 100) * 50);
    leftPct = value >= 0 ? 50 : 50 - half;
    widthPct = half;
  } else {
    leftPct = 0;
    widthPct = Math.max(0, Math.min(100, value));
  }
  return (
    <div className="flex items-center gap-2">
      <span className="text-[11px] text-(--dim) w-8 shrink-0">{label}</span>
      <div className="relative flex-1 h-2 rounded bg-(--chip) overflow-hidden">
        {signed && <div className="absolute top-0 bottom-0 w-px bg-(--border)" style={{ left: '50%' }} />}
        <div className="absolute top-0 bottom-0 rounded" style={{ left: `${leftPct}%`, width: `${widthPct}%`, background: color }} />
      </div>
      <span className="text-[11px] tabular-nums w-8 text-right">{value}</span>
    </div>
  );
}
