import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { I18nProvider } from '@socialsim/ui';
import { App } from './App.js';
import { messages } from './i18n/messages.js';
import 'remixicon/fonts/remixicon.css';
import 'dockview-react/dist/styles/dockview.css';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <I18nProvider messages={messages} defaultLocale="zh-CN">
      <App />
    </I18nProvider>
  </StrictMode>,
);
