import { useEffect, useState } from 'react';
import type { UserProfile, VerifiedType } from '@socialsim/shared';
import { api, mediaFileUrl, type MediaItem } from './ui.js';
import { btn, btnPrimary, Field, input } from '../../ui.js';
import { MediaPickerModal } from './MediaTab.js';

/**
 * 身份页：粉丝/路人可见的账号资料——头像 / 横幅 / 昵称 / 简介 / 认证。
 * 这些属真人也有的身份数据、存在 world.db（不进 NPC 档案）；经编辑器后端 login-as 票据以该号身份改。
 */

const VERIFIED: { value: VerifiedType; label: string }[] = [
  { value: 'none', label: '无' },
  { value: 'personal', label: '个人（蓝标）' },
  { value: 'org', label: '机构（金标）' },
];

/** 模拟时间毫秒 ↔ datetime-local 值（本地时区口径，与 parseSimDate 一致） */
function msToLocalInput(ms: number | null): string {
  if (ms == null) return '';
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function IdentityTab({ userId, handle, worldId }: { userId: number; handle: string; worldId: string | null }) {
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
      else if (alive) setMsg('读取资料失败');
    })();
    return () => {
      alive = false;
    };
  }, [handle]);

  /** 设头像/横幅立即 PATCH（即时反馈），其余文本字段走「保存」。 */
  async function patchMedia(kind: 'avatar' | 'banner', item: MediaItem): Promise<void> {
    const body = kind === 'avatar' ? { avatarMediaId: item.id } : { bannerMediaId: item.id };
    const res = await api(`/api/npc/${userId}/identity`, 'PATCH', body);
    const data = (await res.json().catch(() => ({}))) as { user?: UserProfile };
    if (res.ok && data.user) {
      applyProfile(data.user);
      setMsg(kind === 'avatar' ? '已更新头像' : '已更新横幅');
    } else {
      setMsg('更新失败');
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
        setMsg('已保存');
      } else {
        setMsg(`保存失败：${data.error ?? res.status}`);
      }
    } finally {
      setBusy(false);
    }
  }

  if (!profile && !msg) return <p className="text-(--dim) text-xs p-3">加载中…</p>;

  return (
    <div className="space-y-3 p-3 max-w-2xl">
      {/* 横幅 + 头像 */}
      <div>
        <div className="relative rounded-lg overflow-hidden border border-(--border) bg-(--chip) h-28">
          {bannerMediaId != null ? (
            <img src={mediaFileUrl(bannerMediaId, worldId)} alt="" className="w-full h-full object-cover" />
          ) : (
            <div className="w-full h-full grid place-items-center text-(--dim) text-xs">无横幅</div>
          )}
          <button className={`${btn} absolute top-1 right-1`} onClick={() => setPicking('banner')}>
            <i className="ri-image-edit-line" /> 换横幅
          </button>
          {/* 头像叠在横幅左下 */}
          <div className="absolute -bottom-0 left-3 translate-y-1/3">
            <div className="w-16 h-16 rounded-full overflow-hidden border-2 border-(--bg) bg-(--chip) grid place-items-center">
              {avatarMediaId != null ? (
                <img src={mediaFileUrl(avatarMediaId, worldId)} alt="" className="w-full h-full object-cover" />
              ) : (
                <i className="ri-user-line text-(--dim) text-xl" />
              )}
            </div>
          </div>
        </div>
        <div className="flex justify-end mt-1">
          <button className={btn} onClick={() => setPicking('avatar')}>
            <i className="ri-image-edit-line" /> 换头像
          </button>
        </div>
      </div>

      <Field label="昵称">
        <input className={`${input} w-full`} value={displayName} onChange={(e) => setDisplayName(e.target.value)} maxLength={50} />
      </Field>
      <Field label="简介">
        <textarea className={`${input} w-full h-20 resize-y`} value={bio} onChange={(e) => setBio(e.target.value)} maxLength={500} />
      </Field>
      <Field label="认证标">
        <select className={`${input} w-44`} value={verified} onChange={(e) => setVerified(e.target.value as VerifiedType)}>
          {VERIFIED.map((v) => (
            <option key={v.value} value={v.value}>
              {v.label}
            </option>
          ))}
        </select>
      </Field>
      {verified !== 'none' && (
        <Field label="认证时间">
          <input
            type="datetime-local"
            className={`${input} w-56`}
            value={verifiedAtInput}
            onChange={(e) => {
              setVerifiedAtInput(e.target.value);
              setVerifiedAtDirty(true);
            }}
          />
          <p className="text-(--dim) text-[11px] mt-1">世界内的模拟时间；不改则保持原值，新设认证未填时取世界当前时间。</p>
        </Field>
      )}
      <Field label="自定义粉丝数">
        <input
          type="number"
          min={0}
          step={1}
          className={`${input} w-44`}
          value={followerCount}
          onChange={(e) => setFollowerCount(e.target.value)}
        />
        <p className="text-(--dim) text-[11px] mt-1">主页显示的粉丝数直接设成这个值；真实关注仍会在其上累加。不改则保持原样。</p>
      </Field>

      <div className="flex items-center gap-2 pt-1">
        <button className={btnPrimary} disabled={busy} onClick={() => void save()}>
          <i className="ri-save-line" /> 保存资料
        </button>
        {msg && <span className="text-(--dim) text-xs">{msg}</span>}
      </div>
      <p className="text-(--dim) text-[11px]">头像/横幅从这个账号的图库里挑（媒体页可上传/搜图存入）；选定即时生效。</p>

      {picking && (
        <MediaPickerModal
          userId={userId}
          worldId={worldId}
          title={picking === 'avatar' ? '挑一张设为头像' : '挑一张设为横幅'}
          onPick={(item) => void patchMedia(picking, item)}
          onClose={() => setPicking(null)}
        />
      )}
    </div>
  );
}
