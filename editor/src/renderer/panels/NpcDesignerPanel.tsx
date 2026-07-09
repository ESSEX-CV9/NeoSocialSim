import { useEffect, useState } from 'react';
import type { PanelProps } from './types.js';
import { DRIVING_MODES, type DrivingMode, type NpcProfile } from '@socialsim/shared';
import { useNpcProfiles, reloadNpcProfiles } from '../state/npc-bus.js';
import { useFocusNpc, setFocusNpc } from '../state/focus-store.js';
import { useActiveWorld } from '../hooks/useActiveWorld.js';
import { api } from './npc/ui.js';
import { btn, btnPrimary, Field, input } from '../ui.js';
import { IdentityTab } from './npc/IdentityTab.js';
import { NumbersTab } from './npc/NumbersTab.js';
import { RpTab } from './npc/RpTab.js';
import { LifelineTab } from './npc/LifelineTab.js';
import { MediaTab } from './npc/MediaTab.js';

/**
 * NPC 设计器面板（重做）：左账号列表 + 右五页签（身份 / 数值 / 人设RP / 生活线 / 媒体）。
 * 一个完整 NPC 定义分三层：身份层（world.db 账号资料）/ 数值层（npc-profiles.json）/ RP 资料层（npcs/<handle>/character.md）。
 * 媒体页管理该账号名下图库（上传/搜图存入），并供身份页挑头像/横幅。跨面板共享态走 npc-bus。
 */

export function NpcDesignerPanel(_props: PanelProps) {
  const { profiles, error } = useNpcProfiles();
  useEffect(() => {
    void reloadNpcProfiles();
  }, []);

  if (error && !profiles) return <div className="p-3.5"><p className="text-(--pink) text-sm">编辑器后端不可达：{error}</p></div>;
  if (!profiles) return <div className="p-3.5"><p className="text-(--dim) text-sm">加载中…</p></div>;
  return <NpcBrowser profiles={profiles} />;
}

function modeLabel(mode: DrivingMode): string {
  return DRIVING_MODES.find((m) => m.key === mode)?.label ?? mode;
}

function NpcBrowser({ profiles }: { profiles: NpcProfile[] }) {
  // 选中的账号走跨面板焦点 store（handle）——同工作区的下行桥等面板随之联动；建号态本地。
  const [creating, setCreating] = useState(false);
  const focusHandle = useFocusNpc();
  const sorted = [...profiles].sort((a, b) => a.userId - b.userId);
  const selected = focusHandle ? profiles.find((p) => p.handle === focusHandle) : undefined;

  return (
    <div className="flex h-full min-h-0">
      <div className="w-56 shrink-0 border-r border-(--border) flex flex-col min-h-0">
        <div className="p-2 shrink-0">
          <button className={`${btnPrimary} w-full`} onClick={() => setCreating(true)}>
            <i className="ri-user-add-line" /> 新建账号
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-2 pb-2 space-y-1 min-h-0">
          {sorted.map((p) => {
            const on = !creating && focusHandle === p.handle;
            return (
              <button
                key={p.userId}
                className={`w-full text-left px-2 py-1.5 rounded-lg border text-xs cursor-pointer ${on ? 'bg-(--chip) border-(--blue)' : 'bg-transparent border-(--border) hover:bg-(--chip)'}`}
                onClick={() => {
                  setCreating(false);
                  setFocusNpc(p.handle);
                }}
              >
                <div className="flex items-center gap-1.5">
                  <span className="truncate">@{p.handle}</span>
                  <span className="ml-auto text-[10px] text-(--dim)">{modeLabel(p.drivingMode)}</span>
                </div>
                <div className="text-(--dim) text-[11px] truncate">{(p.interests ?? []).join(' · ') || '—'}</div>
              </button>
            );
          })}
          {!sorted.length && <p className="text-(--dim) text-xs px-1 py-2">暂无被驱动账号，点「新建账号」。</p>}
        </div>
      </div>
      <div className="flex-1 min-w-0 min-h-0">
        {creating ? (
          <NewAccount
            onCreated={(h) => {
              setCreating(false);
              setFocusNpc(h);
            }}
          />
        ) : selected ? (
          <NpcTabs key={selected.handle} profiles={profiles} userId={selected.userId} />
        ) : (
          <p className="text-(--dim) text-xs p-3">选一个账号编辑，或点「新建账号」。</p>
        )}
      </div>
    </div>
  );
}

function NewAccount({ onCreated }: { onCreated: (handle: string) => void }) {
  const [handle, setHandle] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function create(): Promise<void> {
    if (!handle.trim() || !displayName.trim()) {
      setMsg('需填 handle 与昵称。');
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      const res = await api('/api/npc-accounts', 'POST', { handle: handle.trim(), displayName: displayName.trim() });
      const data = (await res.json().catch(() => ({}))) as { id?: number; error?: string };
      if (!res.ok || typeof data.id !== 'number') {
        setMsg(`建号失败：${data.error ?? res.status}`);
        return;
      }
      await reloadNpcProfiles();
      onCreated(handle.trim());
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="p-3 space-y-3 max-w-md">
      <p className="text-(--dim) text-xs">建号后即可在各页签里编身份 / 数值 / 人设 / 生活线 / 媒体。命名要像真实用户——含 bot、npc、sim 等字样或机械的序号后缀会被拒绝。</p>
      <Field label="handle（@ 用户名）">
        <input className={`${input} w-full`} value={handle} onChange={(e) => setHandle(e.target.value)} placeholder="如 aeri_cos" />
      </Field>
      <Field label="昵称">
        <input className={`${input} w-full`} value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="如 Aeri 艾莉" />
      </Field>
      <div className="flex items-center gap-2">
        <button className={btnPrimary} disabled={busy} onClick={() => void create()}>
          <i className="ri-user-add-line" /> 创建账号
        </button>
        {msg && <span className="text-(--dim) text-xs">{msg}</span>}
      </div>
    </div>
  );
}

type TabKey = 'identity' | 'numbers' | 'rp' | 'lifeline' | 'media';
const TABS: { key: TabKey; label: string }[] = [
  { key: 'identity', label: '身份' },
  { key: 'numbers', label: '数值' },
  { key: 'rp', label: '人设RP' },
  { key: 'lifeline', label: '生活线' },
  { key: 'media', label: '媒体' },
];

function NpcTabs({ profiles, userId }: { profiles: NpcProfile[]; userId: number }) {
  const [tab, setTab] = useState<TabKey>('identity');
  const world = useActiveWorld();
  const profile = profiles.find((p) => p.userId === userId);
  if (!profile) return <p className="text-(--dim) text-xs p-3">账号不存在或已删除。</p>;

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="flex items-center gap-2 px-3 pt-2 shrink-0 border-b border-(--border)">
        <span className="text-sm">@{profile.handle}</span>
        <span className="text-(--dim) text-xs">(id {profile.userId})</span>
        <div className="ml-auto flex">
          {TABS.map((t) => (
            <button
              key={t.key}
              className={`px-3 py-1.5 text-xs cursor-pointer border-b-2 ${tab === t.key ? 'border-(--blue) text-(--text)' : 'border-transparent text-(--dim) hover:text-(--text)'}`}
              onClick={() => setTab(t.key)}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto">
        {tab === 'identity' && <IdentityTab userId={userId} handle={profile.handle} worldId={world.id} />}
        {tab === 'numbers' && <NumbersTab profile={profile} />}
        {tab === 'rp' && <RpTab handle={profile.handle} />}
        {tab === 'lifeline' && <LifelineTab handle={profile.handle} userId={userId} />}
        {tab === 'media' && <MediaTab userId={userId} worldId={world.id} />}
      </div>
    </div>
  );
}
