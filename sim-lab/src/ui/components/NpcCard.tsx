import type { MoodDim, NpcRuntime } from '../../engine/types';

/** 大数缩写：1234→1.2k、12345→1.2w。 */
function fmtCount(n: number): string {
  if (n >= 10000) return `${(n / 10000).toFixed(1)}w`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(Math.round(n));
}

const ARCH_ZH: Record<string, string> = { kol: 'KOL', active: '活跃', regular: '普通', lurker: '潜水' };

/**
 * NPC 卡：状态机的可视窗口——情绪五维条 + 当前 Activity 状态 + 关系 + 派生性格。
 * 这是「肉眼判断像不像活人」的主要界面。
 */

const MOOD_META: { dim: MoodDim; label: string; signed?: boolean; color: string }[] = [
  { dim: 'energy', label: '精力', color: '#1d9bf0' },
  { dim: 'valence', label: '情绪', signed: true, color: '#00ba7c' },
  { dim: 'volatility', label: '易燃', color: '#f4212e' },
  { dim: 'boredom', label: '无聊', color: '#ffb020' },
  { dim: 'confidence', label: '自信', color: '#b388ff' },
];

function Bar({ value, signed, color }: { value: number; signed?: boolean | undefined; color: string }) {
  // signed: -100..100 居中；否则 0..100 左起。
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
    <div className="bar-track">
      {signed && <div className="zero-mark" />}
      <div
        className="bar-fill"
        style={{ left: `${leftPct}%`, width: `${widthPct}%`, position: 'absolute', background: color }}
      />
    </div>
  );
}

export function NpcCard({ npc, nameOf }: { npc: NpcRuntime; nameOf: (id: number) => string }) {
  const rels = [...npc.relationships.entries()]
    .filter(([, e]) => Math.abs(e.affinity) >= 1 || e.salience > 0.05)
    .sort((a, b) => Math.abs(b[1].affinity) - Math.abs(a[1].affinity))
    .slice(0, 5);

  const p = npc.persona;
  return (
    <div className="npc">
      <div className="npc-head">
        <span className="npc-name">{npc.displayName}</span>
        <span className="npc-handle">@{npc.profile.handle}</span>
        <span className="npc-handle" title="发帖档位 · 粉丝量（注水主驱动）">
          {ARCH_ZH[npc.archetype] ?? npc.archetype} · {fmtCount(npc.followers)}粉
        </span>
        <span className={`state ${npc.activity.state}`}>{npc.activity.state}</span>
      </div>

      <div className="bars">
        {MOOD_META.map((m) => (
          <Row key={m.dim} label={m.label} value={npc.mood[m.dim]} signed={m.signed} color={m.color} />
        ))}
      </div>

      {rels.length > 0 && (
        <div className="rels">
          关系：
          {rels.map(([id, e]) => (
            <span key={id} className={e.affinity >= 0 ? 'rel-pos' : 'rel-neg'}>
              {' '}
              {nameOf(id)} {e.affinity >= 0 ? '+' : ''}
              {e.affinity.toFixed(0)}
            </span>
          ))}
        </div>
      )}

      <div className="persona">
        {npc.profile.factions.join('/')} · 善恶{npc.profile.alignment.morality} 秩序{npc.profile.alignment.lawfulness} ·
        好战{p.combativeness.toFixed(0)} 党性{p.partisanship.toFixed(0)} 找事{p.chaosSeeking.toFixed(0)}
      </div>
    </div>
  );
}

function Row({ label, value, signed, color }: { label: string; value: number; signed?: boolean | undefined; color: string }) {
  return (
    <>
      <span className="bar-label">{label}</span>
      <Bar value={value} signed={signed} color={color} />
      <span className="bar-val">{value.toFixed(0)}</span>
    </>
  );
}
