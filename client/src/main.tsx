import 'remixicon/fonts/remixicon.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import type { UserProfile, UserSummary } from '@socialsim/shared';
import App from './App';
import './index.css';
import { getAccounts, setAccounts, setActiveIndex, type StoredAccount } from './api/http';

/**
 * 编辑器「进去玩」登录交接：地址带 #login=<token> 时（编辑器用 login-as 票据拼的 URL），
 * 用它拉本人资料、以「追加」方式写进多账号存储并设为活动号，再洗掉 hash——落地即已登录该号，
 * 已登录的其它账号不受影响（网站本就是多账号）。token 无效/过期就当没带，不阻塞正常启动。
 */
async function consumeLoginHandoff(): Promise<void> {
  const m = /[#&]login=([^&]+)/.exec(window.location.hash);
  if (!m) return;
  const token = decodeURIComponent(m[1]!);
  // 无论成败都先把 token 从地址栏抹掉，不留痕。
  history.replaceState(null, '', window.location.pathname + window.location.search);
  try {
    const res = await fetch('/api/users/me', { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) return;
    const { user } = (await res.json()) as { user: UserProfile };
    const summary: UserSummary = {
      id: user.id,
      handle: user.handle,
      displayName: user.displayName,
      avatarUrl: user.avatarUrl,
      verified: user.verified ?? 'none',
    };
    const rest = getAccounts().filter((a) => a.user.id !== user.id);
    const entry: StoredAccount = { token, user: summary };
    setAccounts([...rest, entry]);
    setActiveIndex(rest.length);
  } catch {
    /* 网络错误：当没带 token，走常规启动 */
  }
}

void consumeLoginHandoff().then(() => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
});
