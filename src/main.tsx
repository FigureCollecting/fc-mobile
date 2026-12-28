import { render } from 'preact';
import './styles/global.css';
// Import theme store for side-effect (applies saved theme on load)
import './stores/theme';
import { App } from './app';
import { ErrorBoundary } from './components/ui/ErrorBoundary';
import { dismissPreSplash } from './pwa/preSplash';
import { startServiceWorker } from './pwa/updates';
import { releaseReplacedVNodes } from './utils/releaseReplacedVNodes';
import { startAccountPrefs } from './local/accountPrefs';
import { startAccountPicks } from './local/accountPicks';
import { errorReportsEnabled } from './config/features';
import { watchPictureSizes } from './config/serverFeatures';
import { reloadOnAccountChange } from './auth/restore';

// ACCT-SWITCH: a page the back-forward cache restores after the account changed elsewhere reloads
reloadOnAccountChange(window);
// MEM-1: before the first render, so no vnode a component replaces keeps the DOM it removed
releaseReplacedVNodes();
// SC-MOBILE-PREFS: the theme, case look, recent searches and photo picks follow the signed-in account
startAccountPrefs();
startAccountPicks();
// LGMOB-2: error reports (capture, drafts, sender), a lazy chunk; nothing at all in a build without VITE_ERROR_REPORTS
if (errorReportsEnabled()) void import('./report/start').then((m) => m.startErrorReports(window));

render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>,
  document.getElementById('app')!,
);

dismissPreSplash();
startServiceWorker();
// IMG-S1-D: whether the server has the photos' smaller copies
watchPictureSizes();
