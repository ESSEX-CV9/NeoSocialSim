import { useEffect, useState } from 'react';
import { Button, useI18n } from '@socialsim/ui';
import { base } from '../npc/ui.js';

/** 选账号弹窗（roster 来自编辑器后端代理的公开账号列表；从旧下行桥面板抽出，供「变量」面板的适用名单复用）。 */
export function AccountPicker({ exclude, onPick, onClose }: { exclude: string[]; onPick: (handle: string) => void; onClose: () => void }) {
  const { t } = useI18n();
  const [q, setQ] = useState('');
  const [users, setUsers] = useState<{ handle: string; displayName: string }[] | null>(null);
  useEffect(() => {
    void fetch(`${base()}/api/users?limit=100`)
      .then((r) => r.json())
      .then((d: { items?: { handle: string; displayName: string }[] }) => setUsers(d.items ?? []))
      .catch(() => setUsers([]));
  }, []);
  const list = (users ?? []).filter(
    (u) => !exclude.includes(u.handle) && (!q || u.handle.toLowerCase().includes(q.toLowerCase()) || u.displayName.toLowerCase().includes(q.toLowerCase())),
  );
  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center" onClick={onClose}>
      <div className="w-96 max-h-[80vh] bg-(--surface) border border-(--border) rounded-xl shadow-xl p-4 flex flex-col gap-2" onClick={(e) => e.stopPropagation()}>
        <div className="font-semibold text-sm">{t('variables.picker.title')}</div>
        <input className="ui-input w-full" autoFocus placeholder={t('bridge.picker.ph')} value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="overflow-y-auto space-y-0.5">
          {users === null && <div className="text-(--text-dim) text-xs p-2">{t('bridge.picker.loading')}</div>}
          {list.map((u) => (
            <div key={u.handle} className="flex items-center gap-2.5 px-2 py-1.5 rounded-lg cursor-pointer hover:bg-(--surface) transition-colors" onClick={() => onPick(u.handle)}>
              <span className="w-8 h-8 rounded-full bg-(--card) border border-(--border) flex items-center justify-center font-bold text-xs shrink-0">
                {u.displayName?.[0] ?? u.handle[0]}
              </span>
              <span>
                <div className="text-xs font-semibold">{u.displayName}</div>
                <div className="text-[11px] text-(--text-dim)">@{u.handle}</div>
              </span>
            </div>
          ))}
          {users !== null && !list.length && <div className="text-(--text-dim) text-xs p-2">{t('bridge.picker.noMatch')}</div>}
        </div>
        <div className="flex justify-end"><Button size="sm" onClick={onClose}>{t('bridge.cancel')}</Button></div>
      </div>
    </div>
  );
}
