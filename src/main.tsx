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

// MEM-1: before the first render, so no vnode a component replaces keeps the DOM it removed
releaseReplacedVNodes();
// SC-MOBILE-PREFS: the theme, case look and recent searches follow the signed-in account
startAccountPrefs();

render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>,
  document.getElementById('app')!,
);

dismissPreSplash();
startServiceWorker();
