import { randomUUID } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import { toInternalUrl, toPublicUrl } from './config.ts';

export type TraceRequest = {
  method: string;
  /** ブラウザから見た URL (localhost:8080 / localhost:3000) */
  url: string;
  /** サーバーが実際に接続した URL (compose 内部名)。url と同じなら省略 */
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
  /** 開始時刻 (epoch ms) */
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

export type NewTraceEntry = Omit<TraceEntry, 'id' | 'ts'> & { ts?: number };

const MAX_ENTRIES = 500;
const MAX_BODY = 256 * 1024;
const entries: TraceEntry[] = [];
const subscribers = new Set<ServerResponse>();

function broadcast(event: string, data: unknown) {
  const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of subscribers) res.write(frame);
}

export function addEntry(input: NewTraceEntry): TraceEntry {
  const entry: TraceEntry = { ...input, id: randomUUID(), ts: input.ts ?? Date.now() };
  entries.push(entry);
  if (entries.length > MAX_ENTRIES) entries.splice(0, entries.length - MAX_ENTRIES);
  broadcast('entry', entry);
  return entry;
}

export function listEntries(): TraceEntry[] {
  return entries;
}

export function clearEntries() {
  entries.length = 0;
  broadcast('clear', {});
}

export function subscribe(res: ServerResponse) {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
  });
  res.write(': connected\n\n');
  subscribers.add(res);
  const ping = setInterval(() => res.write(': ping\n\n'), 15000);
  res.on('close', () => {
    clearInterval(ping);
    subscribers.delete(res);
  });
}

export type TracedFetchInput = {
  from: string;
  to: string;
  label: string;
  runId?: string;
  method: string;
  /** 表示用 URL (http://localhost:8080/...) か、内部 URL。どちらでもよい */
  url: string;
  headers?: Record<string, string>;
  body?: string;
};

export type TracedResult = { entry: TraceEntry; status: number; text: string; json: unknown };

/**
 * Keycloak や mock API への HTTP 呼び出しを実行し、リクエスト/レスポンスをトレースに記録する。
 * Keycloak の URL は compose 内部の URL に読み替えて送るが、記録はブラウザから見える URL で残す。
 */
export async function tracedFetch(input: TracedFetchInput): Promise<TracedResult> {
  const publicUrl = toPublicUrl(input.url);
  const actualUrl = toInternalUrl(publicUrl) ?? input.url;
  const headers = input.headers ?? {};
  const request: TraceRequest = {
    method: input.method,
    url: publicUrl,
    ...(actualUrl !== publicUrl ? { actualUrl } : {}),
    headers,
    ...(input.body !== undefined ? { body: input.body } : {}),
  };
  // シーケンス図で「交換のレスポンス → 次のリクエスト」の順序を正しく並べるため、開始時刻と所要時間はミリ秒未満まで持つ
  const t0 = performance.now();
  const started = performance.timeOrigin + t0;
  try {
    const res = await fetch(actualUrl, {
      method: input.method,
      headers: { ...headers, ...(input.runId ? { 'x-playground-run': input.runId } : {}) },
      body: input.method === 'GET' || input.method === 'HEAD' ? undefined : input.body,
      redirect: 'manual',
    });
    const text = await res.text();
    const response: TraceResponse = {
      status: res.status,
      statusText: res.statusText,
      headers: Object.fromEntries(res.headers),
      body: text.length > MAX_BODY ? text.slice(0, MAX_BODY) + '\n…(truncated)' : text,
    };
    const entry = addEntry({
      ts: started,
      runId: input.runId,
      from: input.from,
      to: input.to,
      kind: 'http',
      label: input.label,
      request,
      response,
      durationMs: performance.now() - t0,
    });
    let json: unknown = undefined;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        json = undefined;
      }
    }
    return { entry, status: res.status, text, json };
  } catch (err) {
    const message = err instanceof Error ? `${err.message}${err.cause ? ` (${String(err.cause)})` : ''}` : String(err);
    const entry = addEntry({
      ts: started,
      runId: input.runId,
      from: input.from,
      to: input.to,
      kind: 'http',
      label: input.label,
      request,
      durationMs: performance.now() - t0,
      error: message,
    });
    return { entry, status: 0, text: '', json: undefined };
  }
}
