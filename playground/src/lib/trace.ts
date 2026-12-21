import { useSyncExternalStore } from 'react';
import { langHeader } from './i18n';
import { simulated } from './simulation';

// server/trace.ts と同じ形
export type TraceRequest = {
  method: string;
  url: string;
  actualUrl?: string;
  headers: Record<string, string>;
  body?: string;
};

export type TraceResponse = {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  body: string;
};

export type TraceEntry = {
  id: string;
  ts: number;
  runId?: string;
  from: string;
  to: string;
  kind: 'http' | 'redirect' | 'incoming' | 'note';
  label: string;
  request?: TraceRequest;
  response?: TraceResponse;
  durationMs?: number;
  error?: string;
};

let entries: TraceEntry[] = [];
const listeners = new Set<() => void>();
let started = false;

function emit() {
  listeners.forEach((l) => l());
}

function merge(incoming: TraceEntry[]) {
  const byId = new Map(entries.map((e) => [e.id, e]));
  for (const e of incoming) byId.set(e.id, e);
  entries = [...byId.values()].sort((a, b) => a.ts - b.ts);
  emit();
}

function start() {
  if (simulated || started) return;
  started = true;
  const es = new EventSource('/api/trace/stream');
  es.addEventListener('entry', (ev) => merge([JSON.parse((ev as MessageEvent<string>).data) as TraceEntry]));
  es.addEventListener('clear', () => {
    entries = [];
    emit();
  });
  void fetch('/api/trace')
    .then((r) => r.json() as Promise<{ entries: TraceEntry[] }>)
    .then((d) => merge(d.entries));
}

function subscribe(cb: () => void) {
  start();
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** トレース全件 (古い順)。SSE で自動更新される */
export function useTrace(): TraceEntry[] {
  return useSyncExternalStore(subscribe, () => entries);
}

/** ブラウザ側で起きたこと (リダイレクトなど) をトレースに記録する */
export async function addTrace(entry: Partial<TraceEntry> & { label: string }): Promise<TraceEntry> {
  if (simulated) {
    const saved: TraceEntry = {
      from: 'browser', to: 'keycloak', kind: 'note', ts: performance.timeOrigin + performance.now(),
      ...entry, id: crypto.randomUUID(),
    };
    if (entries.length >= 500) entries = entries.slice(1);
    merge([saved]);
    return saved;
  }
  const res = await fetch('/api/trace', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...langHeader() },
    body: JSON.stringify(entry),
  });
  const saved = (await res.json()) as TraceEntry;
  merge([saved]);
  return saved;
}

export async function clearTrace() {
  if (simulated) {
    entries = [];
    emit();
    return;
  }
  await fetch('/api/trace', { method: 'DELETE' });
}

export function newRunId(): string {
  return crypto.randomUUID();
}
