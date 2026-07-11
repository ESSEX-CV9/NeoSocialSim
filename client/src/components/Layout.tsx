import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { api } from '../api/endpoints';
import { useAuth } from '../auth/AuthContext';
import { DmStreamProvider } from '../features/messages/DmStreamContext';
import { useI18n } from '../i18n/I18nContext';
import { Avatar } from './Avatar';
import { Composer } from './Composer';
import { RightSidebar } from './RightSidebar';

function NavItem({
  to,
  icon,
  activeIcon,
  label,
  badge,
}: {
  to: string;
  icon: string;
  activeIcon?: string | undefined;
  label: string;
  badge?: number | undefined;
}) {
  return (
    <NavLink to={to} className="group flex w-fit min-[800px]:w-full">
      {({ isActive }) => (
        <span
          className={`flex items-center gap-5 rounded-full p-3 text-xl transition-colors duration-200 group-hover:bg-x-input min-[800px]:px-4 min-[800px]:py-2.5 ${
            isActive ? 'font-bold' : ''
          }`}
        >
          <span className="relative flex w-6 justify-center">
            <i className={`${isActive && activeIcon ? activeIcon : icon} text-[22px]`} />
            {badge !== undefined && badge > 0 && (
              <span className="absolute -top-1.5 -right-2 flex h-4 min-w-4 items-center justify-center rounded-full bg-x-blue px-1 text-[10px] font-bold text-white">
                {badge > 99 ? '99+' : badge}
              </span>
            )}
          </span>
          <span className="hidden text-[17px] min-[800px]:inline">{label}</span>
        </span>
      )}
    </NavLink>
  );
}

/** 手机底部标签栏的一格（纯图标 + 角标）。 */
function MobileNavItem({
  to,
  icon,
  activeIcon,
  badge,
}: {
  to: string;
  icon: string;
  activeIcon: string;
  badge?: number | undefined;
}) {
  return (
    <NavLink to={to} className="flex items-center p-3">
      {({ isActive }) => (
        <span className="relative flex w-6 justify-center">
          <i className={`${isActive ? activeIcon : icon} text-[22px]`} />
          {badge !== undefined && badge > 0 && (
            <span className="absolute -top-1.5 -right-2 flex h-4 min-w-4 items-center justify-center rounded-full bg-x-blue px-1 text-[10px] font-bold text-white">
              {badge > 99 ? '99+' : badge}
            </span>
          )}
        </span>
      )}
    </NavLink>
  );
}

export function Layout({ children }: { children: ReactNode }) {
  const { user, otherAccounts, switchAccount, logout } = useAuth();
  const { t } = useI18n();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [composeOpen, setComposeOpen] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  // 私信页占满中栏+右栏（X 同款双栏布局），其余页面保持三栏
  const wide = useLocation().pathname.startsWith('/messages');

  const unread = useQuery({
    queryKey: ['unread-count'],
    queryFn: api.unreadCount,
    enabled: !!user,
    refetchInterval: 30_000,
  });
  const dmUnread = useQuery({
    queryKey: ['dm-unread'],
    queryFn: api.dmUnreadCount,
    enabled: !!user,
    refetchInterval: 30_000,
  });
  const dmBadge = (dmUnread.data?.count ?? 0) + (dmUnread.data?.requestCount ?? 0);

  const handleSwitchAccount = async (index: number) => {
    setAccountMenuOpen(false);
    await switchAccount(index);
    queryClient.clear();
    navigate('/');
  };

  const handleLogout = () => {
    setAccountMenuOpen(false);
    logout();
    queryClient.clear();
    navigate('/');
  };

  /** 账号菜单面板（桌面锚在左栏头像上方 / 手机锚在底栏上方；pageLinks=手机专属页面入口）。 */
  function AccountMenuPanel({ positionClass, pageLinks = false }: { positionClass: string; pageLinks?: boolean }) {
    if (!user) return null;
    const close = () => setAccountMenuOpen(false);
    const itemClass =
      'flex w-full items-center gap-3 px-4 py-3 text-[15px] font-bold transition-colors duration-200 hover:bg-x-input';
    const go = (to: string) => {
      close();
      navigate(to);
    };
    return (
      <>
        <div className="fixed inset-0 z-20" onClick={close} />
        <div className={`${positionClass} w-64 overflow-hidden rounded-2xl border border-x-border bg-x-card py-2 shadow-lg`}>
          {pageLinks && (
            <>
              <button onClick={() => go(`/u/${user.handle}`)} className={itemClass}>
                <i className="ri-user-line text-[18px]" />
                {t('nav.profile')}
              </button>
              <button onClick={() => go('/bookmarks')} className={itemClass}>
                <i className="ri-bookmark-line text-[18px]" />
                {t('nav.bookmarks')}
              </button>
              <button onClick={() => go('/worlds')} className={itemClass}>
                <i className="ri-earth-line text-[18px]" />
                {t('nav.worlds')}
              </button>
              <div className="my-1 border-t border-x-border" />
            </>
          )}
          {otherAccounts.map((account) => (
            <button
              key={account.user.id}
              onClick={() => void handleSwitchAccount(account.index)}
              className="flex w-full items-center gap-3 px-4 py-3 transition-colors duration-200 hover:bg-x-input"
            >
              <Avatar handle={account.user.handle} avatarUrl={account.user.avatarUrl} size={32} />
              <div className="min-w-0 flex-1 text-left">
                <div className="truncate text-[15px] font-bold">{account.user.displayName}</div>
                <div className="truncate text-[13px] text-x-dim">@{account.user.handle}</div>
              </div>
            </button>
          ))}
          {otherAccounts.length > 0 && <div className="my-1 border-t border-x-border" />}
          <button onClick={() => go('/login?add=1')} className={itemClass}>
            <i className="ri-user-add-line text-[18px]" />
            {t('account.add')}
          </button>
          <button onClick={() => go('/settings')} className={itemClass}>
            <i className="ri-settings-3-line text-[18px]" />
            {t('account.settings')}
          </button>
          <button onClick={handleLogout} className={`${itemClass} text-x-red`}>
            <i className="ri-logout-box-r-line text-[18px]" />
            {t('account.logoutOf', { handle: user.handle })}
          </button>
        </div>
      </>
    );
  }

  return (
    <div className="mx-auto flex min-h-screen max-w-7xl">
      {/* 左栏：导航（手机隐藏，导航移到底部标签栏） */}
      <header className="sticky top-0 hidden h-screen w-18 flex-col items-center px-2 py-1 min-[500px]:flex min-[800px]:w-68.75 min-[800px]:items-stretch">
        <Link
          to="/"
          className="flex w-fit items-center gap-3 rounded-full p-3 text-2xl font-extrabold text-x-text transition-colors duration-200 hover:bg-x-input"
        >
          <i className="ri-base-station-fill text-x-blue" />
          <span className="hidden min-[800px]:inline">{t('app.name')}</span>
        </Link>
        <nav className="mt-1 flex flex-col items-center gap-5 min-[800px]:items-stretch">
          <NavItem to="/" icon="ri-home-5-line" activeIcon="ri-home-5-fill" label={t('nav.home')} />
          <NavItem
            to="/search"
            icon="ri-search-line"
            activeIcon="ri-search-fill"
            label={t('nav.explore')}
          />
          {user && (
            <NavItem
              to="/notifications"
              icon="ri-notification-2-line"
              activeIcon="ri-notification-2-fill"
              label={t('nav.notifications')}
              badge={unread.data?.count}
            />
          )}
          {user && (
            <NavItem
              to="/messages"
              icon="ri-mail-line"
              activeIcon="ri-mail-fill"
              label={t('nav.messages')}
              badge={dmBadge}
            />
          )}
          {user && (
            <NavItem
              to="/bookmarks"
              icon="ri-bookmark-line"
              activeIcon="ri-bookmark-fill"
              label={t('nav.bookmarks')}
            />
          )}
          {user && (
            <NavItem
              to="/scheduled"
              icon="ri-timer-line"
              activeIcon="ri-timer-fill"
              label={t('scheduled.nav')}
            />
          )}
          {user && (
            <NavItem
              to={`/u/${user.handle}`}
              icon="ri-user-line"
              activeIcon="ri-user-fill"
              label={t('nav.profile')}
            />
          )}
          <NavItem to="/worlds" icon="ri-earth-line" activeIcon="ri-earth-fill" label={t('nav.worlds')} />
        </nav>
        {user && (
          <button
            onClick={() => setComposeOpen(true)}
            className="mt-4 hidden w-[90%] rounded-full bg-x-blue py-3.5 text-[17px] font-bold text-white transition-colors duration-200 hover:bg-x-blue-dark min-[800px]:block"
          >
            {t('composer.send')}
          </button>
        )}
        <div className="relative mt-auto mb-2 flex flex-col items-center gap-2 min-[800px]:items-stretch min-[800px]:p-2">
          {user ? (
            <>
              <button
                onClick={() => setAccountMenuOpen((v) => !v)}
                className="flex w-full items-center gap-3 rounded-full p-2 text-left transition-colors duration-200 hover:bg-x-input"
              >
                <Avatar handle={user.handle} avatarUrl={user.avatarUrl} size={40} />
                <div className="hidden min-w-0 flex-1 min-[800px]:block">
                  <div className="truncate text-[15px] font-bold">{user.displayName}</div>
                  <div className="truncate text-[13px] text-x-dim">@{user.handle}</div>
                </div>
                <i className="ri-more-fill hidden px-1 text-[18px] text-x-text min-[800px]:inline" />
              </button>
              {accountMenuOpen && (
                <AccountMenuPanel positionClass="absolute bottom-full left-0 z-30 mb-2" />
              )}
            </>
          ) : (
            <Link
              to="/login"
              className="rounded-full bg-x-blue px-4 py-2.5 text-center font-bold text-white transition-colors duration-200 hover:bg-x-blue-dark"
            >
              <span className="hidden min-[800px]:inline">{t('nav.login')}</span>
              <i className="ri-login-box-line min-[800px]:hidden" />
            </Link>
          )}
        </div>
      </header>

      {/* 中栏：内容（私信页放宽并收起右栏；手机底部留出标签栏高度） */}
      <main className={`min-h-screen w-full border-x border-x-border pb-14 min-[500px]:pb-0 ${wide ? 'max-w-247' : 'max-w-150'}`}>
        <DmStreamProvider>{children}</DmStreamProvider>
      </main>

      {/* 右栏：搜索 + 趋势 + 推荐关注 + 世界折叠卡 + 页脚 */}
      {!wide && (
        <aside className="no-scrollbar sticky top-0 hidden h-screen w-87.5 flex-col gap-4 overflow-y-auto px-6 pb-3 min-[1100px]:flex">
          <RightSidebar />
        </aside>
      )}

      {/* 手机底部标签栏（X 移动版形态）：首页/搜索/通知/私信 + 头像开账号菜单（含页面入口） */}
      <nav className="fixed inset-x-0 bottom-0 z-40 flex h-14 items-center justify-around border-t border-x-border bg-x-bg min-[500px]:hidden">
        <MobileNavItem to="/" icon="ri-home-5-line" activeIcon="ri-home-5-fill" />
        <MobileNavItem to="/search" icon="ri-search-line" activeIcon="ri-search-fill" />
        {user && (
          <MobileNavItem
            to="/notifications"
            icon="ri-notification-2-line"
            activeIcon="ri-notification-2-fill"
            badge={unread.data?.count}
          />
        )}
        {user && (
          <MobileNavItem to="/messages" icon="ri-mail-line" activeIcon="ri-mail-fill" badge={dmBadge} />
        )}
        {user ? (
          <div className="relative">
            <button onClick={() => setAccountMenuOpen((v) => !v)} className="flex items-center p-2">
              <Avatar handle={user.handle} avatarUrl={user.avatarUrl} size={30} />
            </button>
            {accountMenuOpen && (
              <AccountMenuPanel positionClass="absolute right-0 bottom-full z-30 mb-2" pageLinks />
            )}
          </div>
        ) : (
          <Link to="/login" className="flex items-center p-3 text-[22px] text-x-blue">
            <i className="ri-login-box-line" />
          </Link>
        )}
      </nav>

      {/* 手机悬浮发帖钮 */}
      {user && (
        <button
          onClick={() => setComposeOpen(true)}
          aria-label={t('composer.send')}
          className="fixed right-4 bottom-18 z-40 flex size-14 items-center justify-center rounded-full bg-x-blue text-white shadow-lg transition-colors duration-200 hover:bg-x-blue-dark min-[500px]:hidden"
        >
          <i className="ri-quill-pen-line text-[22px]" />
        </button>
      )}

      {/* 发帖弹窗 */}
      {composeOpen && (
        <div
          onClick={() => setComposeOpen(false)}
          className="fixed inset-0 z-50 flex items-start justify-center bg-black/60 px-3 pt-10"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-xl rounded-2xl border border-x-border bg-x-bg"
          >
            <div className="flex items-center p-2">
              <button
                onClick={() => setComposeOpen(false)}
                className="flex size-9 items-center justify-center rounded-full transition-colors duration-200 hover:bg-x-input"
              >
                <i className="ri-close-line text-[18px]" />
              </button>
            </div>
            <Composer
              placeholder={t('composer.placeholder')}
              buttonText={t('composer.send')}
              autoFocus
              bordered={false}
              onPosted={(p) => {
                setComposeOpen(false);
                navigate(`/post/${p.id}`);
              }}
            />
          </div>
        </div>
      )}
    </div>
  );
}
