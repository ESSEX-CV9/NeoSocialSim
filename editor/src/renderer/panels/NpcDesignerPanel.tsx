import { useEffect, useState } from 'react';
import { Button, useI18n } from '@socialsim/ui';
import type { PanelProps } from './types.js';
import { DRIVING_MODES, type DrivingMode, type NpcProfile } from '@socialsim/shared';
import { useNpcProfiles, reloadNpcProfiles } from '../state/npc-bus.js';
import { useFocusNpc, setFocusNpc } from '../state/focus-store.js';
import { useActiveWorld } from '../hooks/useActiveWorld.js';
import { api } from './npc/ui.js';
import { IdentityTab } from './npc/IdentityTab.js';
import { NumbersTab } from './npc/NumbersTab.js';
import { RpTab } from './npc/RpTab.js';
import { LifelineTab } from './npc/LifelineTab.js';
import { MediaTab } from './npc/MediaTab.js';

/**
 * NPC 设计器面板（重做）：左账号列表 + 右五页签（身份 / 数值 / 人设RP / 生活线 / 媒体）。
 * 一个完整 NPC 定义分三层：身份层（world.db 账号资料）/ 数值层（npc-profiles.json）/ RP 资料层（npcs/<handle>/character.md）。
 * 媒体页管理该账号名下图库（上传/搜图存入），并供身份页挑头像/横幅。跨面板共享态走 npc-bus。
 * 已按重构重建表现层：设计系统组件 + 令牌 + 全 i18n；账号列表/建号/页签逻辑复用。
 */

export function NpcDesignerPanel(_props: PanelProps) {
  const { t } = useI18n();
  const { profiles, error } = useNpcProfiles();
  useEffect(() => {
    void reloadNpcProfiles();
  }, []);

  if (error && !profiles) return <div className="p-3.5"><p className="text-(--crit) text-sm">{t('npc.backendUnreachable', { error })}</p></div>;
  if (!profiles) return <div className="p-3.5"><p className="text-(--text-dim) text-sm">{t('npc.loading')}</p></div>;
  return <NpcBrowser profiles={profiles} />;
}

function modeLabel(mode: DrivingMode): string {
  return DRIVING_MODES.find((m) => m.key === mode)?.label ?? mode;
}

function NpcBrowser({ profiles }: { profiles: NpcProfile[] }) {
  const { t } = useI18n();
  // 选中的账号走跨面板焦点 store（handle）——同工作区的下行桥等面板随之联动；建号态本地。
  const [creating, setCreating] = useState(false);
  const focusHandle = useFocusNpc();
  const sorted = [...profiles].sort((a, b) => a.userId - b.userId);
  const selected = focusHandle ? profiles.find((p) => p.handle === focusHandle) : undefined;

  return (
    <div className="flex h-full min-h-0">
      <div className="w-56 shrink-0 border-r border-(--border) flex flex-col min-h-0">
        <div className="p-2 shrink-0">
          <Button variant="primary" size="sm" icon="ri-user-add-line" className="w-full" onClick={() => setCreating(true)}>
            {t('npc.newAccount')}
          </Button>
        </div>
        <div className="flex-1 overflow-y-auto px-2 pb-2 space-y-1 min-h-0">
          {sorted.map((p) => {
            const on = !creating && focusHandle === p.handle;
            return (
              <button
                key={p.userId}
                className={`w-full text-left px-2 py-1.5 rounded-lg border text-xs cursor-pointer ${on ? 'bg-(--card) border-(--accent)' : 'bg-transparent border-(--border) hover:bg-(--card)'}`}
                onClick={() => {
                  setCreating(false);
                  setFocusNpc(p.handle);
                }}
              >
                <div className="flex items-center gap-1.5">
                  <span className="truncate">@{p.handle}</span>
                  <span className="ml-auto text-[10px] text-(--text-dim)">{modeLabel(p.drivingMode)}</span>
                </div>
                <div className="text-(--text-dim) text-[11px] truncate">{(p.interests ?? []).join(' · ') || '—'}</div>
              </button>
            );
          })}
          {!sorted.length && <p className="text-(--text-dim) text-xs px-1 py-2">{t('npc.noAccounts')}</p>}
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
          <p className="text-(--text-dim) text-xs p-3">{t('npc.selectOrCreate')}</p>
        )}
      </div>
    </div>
  );
}

function NewAccount({ onCreated }: { onCreated: (handle: string) => void }) {
  const { t } = useI18n();
  const [handle, setHandle] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function create(): Promise<void> {
    if (!handle.trim() || !displayName.trim()) {
      setMsg(t('npc.new.needFields'));
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      const res = await api('/api/npc-accounts', 'POST', { handle: handle.trim(), displayName: displayName.trim() });
      const data = (await res.json().catch(() => ({}))) as { id?: number; error?: string };
      if (!res.ok || typeof data.id !== 'number') {
        setMsg(t('npc.new.createFail', { error: data.error ?? res.status }));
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
      <p className="text-(--text-dim) text-xs">{t('npc.new.hint')}</p>
      <div>
        <label className="block text-(--text-dim) text-[11px] mb-1">{t('npc.new.handleLabel')}</label>
        <input className="ui-input w-full" value={handle} onChange={(e) => setHandle(e.target.value)} placeholder={t('npc.new.handlePh')} />
      </div>
      <div>
        <label className="block text-(--text-dim) text-[11px] mb-1">{t('npc.new.nameLabel')}</label>
        <input className="ui-input w-full" value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder={t('npc.new.namePh')} />
      </div>
      <div className="flex items-center gap-2">
        <Button variant="primary" size="sm" icon="ri-user-add-line" disabled={busy} onClick={() => void create()}>
          {t('npc.new.create')}
        </Button>
        {msg && <span className="text-(--text-dim) text-xs">{msg}</span>}
      </div>
    </div>
  );
}

type TabKey = 'identity' | 'numbers' | 'rp' | 'lifeline' | 'media';
const TABS: TabKey[] = ['identity', 'numbers', 'rp', 'lifeline', 'media'];

function NpcTabs({ profiles, userId }: { profiles: NpcProfile[]; userId: number }) {
  const { t } = useI18n();
  const [tab, setTab] = useState<TabKey>('identity');
  const world = useActiveWorld();
  const profile = profiles.find((p) => p.userId === userId);
  if (!profile) return <p className="text-(--text-dim) text-xs p-3">{t('npc.notExist')}</p>;

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="flex items-center gap-2 px-3 pt-2 shrink-0 border-b border-(--border)">
        <span className="text-sm">@{profile.handle}</span>
        <span className="text-(--text-dim) text-xs">(id {profile.userId})</span>
        <div className="ml-auto flex">
          {TABS.map((k) => (
            <button
              key={k}
              className={`px-3 py-1.5 text-xs cursor-pointer border-b-2 ${tab === k ? 'border-(--accent) text-(--text)' : 'border-transparent text-(--text-dim) hover:text-(--text)'}`}
              onClick={() => setTab(k)}
            >
              {t(`npc.tab.${k}`)}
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
