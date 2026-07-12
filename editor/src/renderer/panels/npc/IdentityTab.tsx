import { useEffect, useState } from 'react';
import { Button, useI18n } from '@socialsim/ui';
import type { UserProfile, VerifiedType } from '@socialsim/shared';
import { api, mediaFileUrl, type MediaItem } from './ui.js';
import { MediaPickerModal } from './MediaTab.js';

/**
 * 身份页：粉丝/路人可见的账号资料——头像 / 横幅 / 昵称 / 简介 / 认证。
 * 这些属真人也有的身份数据、存在 world.db（不进 NPC 档案）；经编辑器后端 login-as 票据以该号身份改。
 * 已按重构重建表现层：设计系统组件 + 令牌 + 全 i18n；读写/挑图逻辑复用。
 */

/** 模拟时间毫秒 ↔ datetime-local 值（本地时区口径，与 parseSimDate 一致） */
function msToLocalInput(ms: number | null): string {
  if (ms == null) return '';
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function IdentityTab({ userId, handle, worldId }: { userId: number; handle: string; worldId: string | null }) {
  const { t } = useI18n();
  const VERIFIED: { value: VerifiedType; label: string }[] = [
    { value: 'none', label: t('npc.identity.verified.none') },
    { value: 'personal', label: t('npc.identity.verified.personal') },
    { value: 'org', label: t('npc.identity.verified.org') },
  ];

  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [displayName, setDisplayName] = useState('');
  const [bio, setBio] = useState('');
  const [verified, setVerified] = useState<VerifiedType>('none');
  const [verifiedAtInput, setVerifiedAtInput] = useState('');
  const [verifiedAtDirty, setVerifiedAtDirty] = useState(false);
  const [followerCount, setFollowerCount] = useState('');
  const [initialFollowerCount, setInitialFollowerCount] = useState('');
  const [avatarMediaId, setAvatarMediaId] = useState<number | null>(null);
  const [bannerMediaId, setBannerMediaId] = useState<number | null>(null);
  const [picking, setPicking] = useState<'avatar' | 'banner' | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function applyProfile(u: UserProfile): void {
    setProfile(u);
    setDisplayName(u.displayName);
    setBio(u.bio);
    setVerified(u.verified);
    setVerifiedAtInput(msToLocalInput(u.verifiedAt));
    setVerifiedAtDirty(false);
    setFollowerCount(String(u.followerCount));
    setInitialFollowerCount(String(u.followerCount));
    setAvatarMediaId(u.avatarMediaId);
    setBannerMediaId(u.bannerMediaId);
  }

  useEffect(() => {
    let alive = true;
    setMsg(null);
    void (async () => {
      const res = await api(`/api/users/${encodeURIComponent(handle)}`, 'GET');
      const data = (await res.json().catch(() => ({}))) as { user?: UserProfile };
      if (alive && res.ok && data.user) applyProfile(data.user);
      else if (alive) setMsg(t('npc.identity.loadFail'));
    })();
    return () => {
      alive = false;
    };
  }, [handle]); // eslint-disable-line react-hooks/exhaustive-deps

  /** 设头像/横幅立即 PATCH（即时反馈），其余文本字段走「保存」。 */
  async function patchMedia(kind: 'avatar' | 'banner', item: MediaItem): Promise<void> {
    const body = kind === 'avatar' ? { avatarMediaId: item.id } : { bannerMediaId: item.id };
    const res = await api(`/api/npc/${userId}/identity`, 'PATCH', body);
    const data = (await res.json().catch(() => ({}))) as { user?: UserProfile };
    if (res.ok && data.user) {
      applyProfile(data.user);
      setMsg(kind === 'avatar' ? t('npc.identity.avatarUpdated') : t('npc.identity.bannerUpdated'));
    } else {
      setMsg(t('npc.identity.updateFail'));
    }
  }

  async function save(): Promise<void> {
    setBusy(true);
    setMsg(null);
    try {
      const verifiedAtMs = verifiedAtInput ? new Date(verifiedAtInput).getTime() : NaN;
      const res = await api(`/api/npc/${userId}/identity`, 'PATCH', {
        displayName: displayName.trim(),
        bio,
        verified,
        ...(verified !== 'none' && verifiedAtDirty && Number.isFinite(verifiedAtMs)
          ? { verifiedAt: verifiedAtMs }
          : {}),
        // 自定义粉丝数：仅改动过且为合法非负整数时提交（绝对写入，避免未触碰即重写造成漂移；与客户端「编辑资料」同口径）。
        ...(followerCount !== initialFollowerCount && /^\d+$/.test(followerCount.trim())
          ? { injectedFollowerCount: Number(followerCount.trim()) }
          : {}),
      });
      const data = (await res.json().catch(() => ({}))) as { user?: UserProfile; error?: string };
      if (res.ok && data.user) {
        applyProfile(data.user);
        setMsg(t('npc.identity.saved'));
      } else {
        setMsg(t('npc.identity.saveFail', { error: data.error ?? res.status }));
      }
    } finally {
      setBusy(false);
    }
  }

  if (!profile && !msg) return <p className="text-(--text-dim) text-xs p-3">{t('npc.identity.loading')}</p>;

  return (
    <div className="space-y-3 p-3 max-w-2xl">
      {/* 横幅 + 头像（头像叠在横幅左下、下缘外探，故外层不裁剪；裁剪只作用在横幅图层） */}
      <div>
        <div className="relative h-28 mb-4">
          {/* 横幅裁剪层（圆角 + overflow-hidden 只裹横幅图，不裹头像） */}
          <div className="absolute inset-0 rounded-lg overflow-hidden border border-(--border) bg-(--card)">
            {bannerMediaId != null ? (
              <img src={mediaFileUrl(bannerMediaId, worldId)} alt="" className="w-full h-full object-cover" />
            ) : (
              <div className="w-full h-full grid place-items-center text-(--text-dim) text-xs">{t('npc.identity.noBanner')}</div>
            )}
          </div>
          <Button size="sm" icon="ri-image-edit-line" className="absolute top-1 right-1 z-10" onClick={() => setPicking('banner')}>
            {t('npc.identity.changeBanner')}
          </Button>
          {/* 头像叠在横幅左下、下缘外探（外层无 overflow-hidden 故完整显示） */}
          <div className="absolute -bottom-4 left-3 z-10">
            <div className="w-16 h-16 rounded-full overflow-hidden border-2 border-(--surface) bg-(--card) grid place-items-center">
              {avatarMediaId != null ? (
                <img src={mediaFileUrl(avatarMediaId, worldId)} alt="" className="w-full h-full object-cover" />
              ) : (
                <i className="ri-user-line text-(--text-dim) text-xl" />
              )}
            </div>
          </div>
        </div>
        <div className="flex justify-end mt-1">
          <Button size="sm" icon="ri-image-edit-line" onClick={() => setPicking('avatar')}>
            {t('npc.identity.changeAvatar')}
          </Button>
        </div>
      </div>

      <div>
        <label className="block text-(--text-dim) text-[11px] mb-1">{t('npc.identity.nameLabel')}</label>
        <input className="ui-input w-full" value={displayName} onChange={(e) => setDisplayName(e.target.value)} maxLength={50} />
      </div>
      <div>
        <label className="block text-(--text-dim) text-[11px] mb-1">{t('npc.identity.bioLabel')}</label>
        <textarea className="ui-input w-full h-20 resize-y" value={bio} onChange={(e) => setBio(e.target.value)} maxLength={500} />
      </div>
      <div>
        <label className="block text-(--text-dim) text-[11px] mb-1">{t('npc.identity.verifiedLabel')}</label>
        <select className="ui-input w-44" value={verified} onChange={(e) => setVerified(e.target.value as VerifiedType)}>
          {VERIFIED.map((v) => (
            <option key={v.value} value={v.value}>
              {v.label}
            </option>
          ))}
        </select>
      </div>
      {verified !== 'none' && (
        <div>
          <label className="block text-(--text-dim) text-[11px] mb-1">{t('npc.identity.verifiedAtLabel')}</label>
          <input
            type="datetime-local"
            className="ui-input w-56"
            value={verifiedAtInput}
            onChange={(e) => {
              setVerifiedAtInput(e.target.value);
              setVerifiedAtDirty(true);
            }}
          />
          <p className="text-(--text-dim) text-[11px] mt-1">{t('npc.identity.verifiedAtHint')}</p>
        </div>
      )}
      <div>
        <label className="block text-(--text-dim) text-[11px] mb-1">{t('npc.identity.followerLabel')}</label>
        <input
          type="number"
          min={0}
          step={1}
          className="ui-input w-44"
          value={followerCount}
          onChange={(e) => setFollowerCount(e.target.value)}
        />
        <p className="text-(--text-dim) text-[11px] mt-1">{t('npc.identity.followerHint')}</p>
      </div>

      <div className="flex items-center gap-2 pt-1">
        <Button variant="primary" size="sm" icon="ri-save-line" disabled={busy} onClick={() => void save()}>
          {t('npc.identity.save')}
        </Button>
        {msg && <span className="text-(--text-dim) text-xs">{msg}</span>}
      </div>
      <p className="text-(--text-dim) text-[11px]">{t('npc.identity.mediaHint')}</p>

      {picking && (
        <MediaPickerModal
          userId={userId}
          worldId={worldId}
          title={picking === 'avatar' ? t('npc.identity.pickAvatar') : t('npc.identity.pickBanner')}
          onPick={(item) => void patchMedia(picking, item)}
          onClose={() => setPicking(null)}
        />
      )}
    </div>
  );
}
