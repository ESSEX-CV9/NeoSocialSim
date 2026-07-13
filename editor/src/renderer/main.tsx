import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { I18nProvider, useI18n } from '@socialsim/ui';
import { App } from './App.js';
import { ErrorBoundary } from './shell/ErrorBoundary.js';
import { messages } from './i18n/messages.js';
import 'remixicon/fonts/remixicon.css';
import 'dockview-react/dist/styles/dockview.css';
import './index.css';

/** 顶层兜底：连外壳（rail/顶栏）都崩时也显示可读错误 + 重试，而不是整页只剩背景图。 */
function Root() {
  const { t } = useI18n();
  return (
    <ErrorBoundary title={t('err.boundary.title')} hint={t('err.boundary.hint')} retryLabel={t('err.boundary.retry')}>
      <App />
    </ErrorBoundary>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <I18nProvider messages={messages} defaultLocale="zh-CN">
      <Root />
    </I18nProvider>
  </StrictMode>,
);
