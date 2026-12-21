import { createRoot } from 'react-dom/client';
import { App } from '../App';
import { config, endpoints } from '../lib/config';
import { navigate } from '../lib/router';
import { attachSimulator } from '../lib/simulation';
import { admin } from './admin';
import { Interaction, interact } from './authorize';
import { send } from './runtime';
import './online.css';

attachSimulator({ send, admin, interact });

// No simulated login or signing key survives a reload. Discard stale callback/decoder drafts too.
for (const key of Object.keys(sessionStorage)) {
  if (/^kc-playground\.(pending|result|jwt-tool|delegation|exchange|clients)\./.test(key)) sessionStorage.removeItem(key);
}

// Console references in the lessons open their interactive equivalent in the same realm.
function consolePage(url: URL) {
  if (url.href.startsWith(endpoints().accountConsole) || url.hash.includes('/sessions')) return '/inspect/sessions';
  if (url.hash.includes('/events')) return '/inspect/events';
  if (url.hash.includes('/client-scopes')) return '/oidc/scopes';
  if (url.hash.includes('/keys') || url.href === endpoints().discovery || url.href === endpoints().certs) return '/inspect/discovery';
  return '/oidc/clients';
}

const root = document.getElementById('root')!;
root.addEventListener('click', (event) => {
  const link = event.target instanceof Element && event.target.closest('a');
  if (!link || event.defaultPrevented) return;
  const url = new URL(link.href);
  if (url.origin !== config.keycloakUrl) return;
  event.preventDefault();
  navigate(consolePage(url));
});
createRoot(root).render(<><App /><Interaction /></>);
