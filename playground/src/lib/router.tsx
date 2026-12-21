import { useSyncExternalStore, type MouseEvent, type ReactNode } from 'react';
import { config } from './config';
import { simulated } from './simulation';

const listeners = new Set<() => void>();

function subscribe(cb: () => void) {
  listeners.add(cb);
  window.addEventListener('popstate', cb);
  return () => {
    listeners.delete(cb);
    window.removeEventListener('popstate', cb);
  };
}

export function navigate(to: string, opts: { replace?: boolean } = {}) {
  const href = simulated ? `#${to}` : to;
  if (opts.replace) window.history.replaceState(null, '', href);
  else window.history.pushState(null, '', href);
  listeners.forEach((l) => l());
  if (!opts.replace) window.scrollTo(0, 0);
}

function currentPath() {
  return simulated ? window.location.hash.slice(1) || '/' : window.location.pathname + window.location.search;
}

export function redirectLocation() {
  return simulated ? new URL(currentPath(), config.playgroundUrl) : new URL(window.location.href);
}

export function useLocation(): { path: string; search: URLSearchParams } {
  const href = useSyncExternalStore(subscribe, currentPath);
  const url = new URL(href, window.location.origin);
  return { path: url.pathname, search: url.searchParams };
}

export function Link({ to, className, children, title }: { to: string; className?: string; children: ReactNode; title?: string }) {
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    navigate(to);
  };
  return (
    <a href={simulated ? `#${to}` : to} onClick={onClick} className={className} title={title}>
      {children}
    </a>
  );
}
