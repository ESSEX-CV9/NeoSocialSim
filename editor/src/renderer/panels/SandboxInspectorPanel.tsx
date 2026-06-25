import type { IDockviewPanelProps } from 'dockview';
import type { SandboxNpcDto } from '@socialsim/shared';
import { useSandbox, setSelectedNpc } from '../state/sandbox-bus.js';

/**
 * 沙盒 NPC 内态检视器：选中一个 NPC，看它当下的"心里在想什么"——
 * 情绪五维 / 此刻在做什么（活动态）/ 和谁有交情 / 性格 / 短记忆。肉眼判断像不像活人的主要窗口。
 */

const STATE_ZH: Record<string, string> = {
  Offline: '离线', Lurking: '潜水', Browsing: '浏览', Composing: '发帖中',
  InThread: '追串', Beefing: '对线', Hyped: '亢奋', Tilted: '破防',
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

function fmtCount(n: number): string {
  if (n >= 10000) return `${(n / 10000).toFixed(1)}w`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(Math.round(n));
}

export function SandboxInspectorPanel(_props: IDockviewPanelProps) {
  const { snap, selectedNpc } = useSandbox();
  const npcs = snap?.npcs ?? [];
  const nameOf = (id: number): string => npcs.find((n) => n.userId === id)?.displayName ?? `#${id}`;
  const npc = npcs.find((n) => n.userId === selectedNpc) ?? npcs[0];

  if (!snap?.loaded) {
    return <div className="p-3 text-(--dim) text-sm">沙盒未加载。在信息流面板「加载当前世界」后选一个 NPC 查看其内态。</div>;
  }

  return (
    <div className="p-3 h-full overflow-y-auto text-(--text)">
      {/* NPC 选择条 */}
      <div className="flex flex-wrap gap-1.5 mb-3">
        {npcs.map((n) => (
          <button
            key={n.userId}
            onClick={() => setSelectedNpc(n.userId)}
            className={`px-2 py-0.5 text-xs rounded-lg border cursor-pointer ${
              n.userId === npc?.userId
                ? 'bg-(--blue) border-(--blue) text-white'
                : 'bg-(--chip) border-(--border) text-(--text) hover:bg-[#2a2e33]'
            }`}
          >
            {n.displayName}
          </button>
        ))}
      </div>

      {npc && <NpcDetail npc={npc} nameOf={nameOf} />}
    </div>
  );
}

function NpcDetail({ npc, nameOf }: { npc: SandboxNpcDto; nameOf: (id: number) => string }) {
  const p = npc.persona;
  const rels = npc.relationships.filter((e) => Math.abs(e.affinity) >= 1 || e.salience > 0.05).slice(0, 8);
  return (
    <div>
      <div className="flex items-center gap-2 mb-1">
        <span className="text-sm font-semibold">{npc.displayName}</span>
        <span className="text-xs text-(--dim)">@{npc.handle}</span>
        <span className="ml-auto text-xs px-1.5 py-0.5 rounded bg-(--chip) border border-(--border)" style={{ color: 'var(--blue)' }}>
          {STATE_ZH[npc.activity.state] ?? npc.activity.state}
        </span>
      </div>
      <div className="text-[11px] text-(--dim) mb-3">
        {ARCH_ZH[npc.archetype] ?? npc.archetype} · {fmtCount(npc.followers)} 粉 · {npc.factions.join('/')}
      </div>

      {/* 情绪五维 */}
      <h5 className="text-xs font-semibold text-(--dim) mb-1.5">心情</h5>
      <div className="space-y-1 mb-3">
        {MOOD_META.map((m) => (
          <MoodRow key={m.key} label={m.label} value={npc.mood[m.key]} signed={m.signed} color={m.color} />
        ))}
      </div>

      {/* 性格 */}
      <h5 className="text-xs font-semibold text-(--dim) mb-1.5">性格</h5>
      <div className="text-[11px] text-(--dim) mb-3 leading-relaxed">
        善恶 {npc.alignment.morality} · 秩序 {npc.alignment.lawfulness} · 好战 {p.combativeness} · 党性 {p.partisanship}
        {' '}· 找事 {p.chaosSeeking} · 玻璃心 {p.insecurity} · 社交需求 {p.socialNeed} · 耐心 {p.attentionSpan}
      </div>

      {/* 关系 */}
      <h5 className="text-xs font-semibold text-(--dim) mb-1.5">关系</h5>
      {rels.length === 0 ? (
        <p className="text-[11px] text-(--dim) mb-3">还没和谁建立交情。</p>
      ) : (
        <div className="flex flex-wrap gap-1.5 mb-3">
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

      {/* 短记忆 */}
      <h5 className="text-xs font-semibold text-(--dim) mb-1.5">最近经历</h5>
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
