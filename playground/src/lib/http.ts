import { langHeader, t } from './i18n';
import { CLIENTS } from './realm';
import { simulated, simulator } from './simulation';
import type { TraceEntry } from './trace';

/** 編集できるパラメータ / ヘッダーの 1 行 */
export type Row = {
  key: string;
  value: string;
  /** false なら送らない (チェックボックスで切り替え) */
  enabled?: boolean;
  /** 行の下に出す説明 */
  hint?: string;
};

export type RequestSpec = {
  /** シーケンス図のレーン: 誰が送るか */
  from: string;
  /** 送り先のレーン。省略時は URL から推定 */
  to?: string;
  /** トレースに出す名前 */
  label: string;
  method: 'GET' | 'POST';
  url: string;
  headers?: Row[];
  /** GET ならクエリ、POST なら application/x-www-form-urlencoded のボディ */
  params?: Row[];
};

export type BuiltRequest = { method: string; url: string; headers: Record<string, string>; body?: string };

const active = (rows: Row[] | undefined) => (rows ?? []).filter((r) => r.enabled !== false && r.key);

export function buildRequest(spec: RequestSpec): BuiltRequest {
  const headers = Object.fromEntries(active(spec.headers).map((r) => [r.key, r.value]));
  const params = new URLSearchParams(active(spec.params).map((r) => [r.key, r.value]));
  if (spec.method === 'GET') {
    const query = params.toString();
    const url = query ? `${spec.url}${spec.url.includes('?') ? '&' : '?'}${query}` : spec.url;
    return { method: 'GET', url, headers };
  }
  const hasContentType = Object.keys(headers).some((k) => k.toLowerCase() === 'content-type');
  return {
    method: 'POST',
    url: spec.url,
    headers: hasContentType ? headers : { 'Content-Type': 'application/x-www-form-urlencoded', ...headers },
    body: params.toString(),
  };
}

/** playground サーバー経由で Keycloak / mock API に送る。結果はトレースにも残る */
export async function send(spec: RequestSpec, runId?: string): Promise<TraceEntry> {
  const built = buildRequest(spec);
  if (simulated) return simulator.send({ ...built, from: spec.from, to: spec.to, label: spec.label, runId });
  const res = await fetch('/api/send', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...langHeader() },
    body: JSON.stringify({ ...built, from: spec.from, to: spec.to, label: spec.label, runId }),
  });
  const json = (await res.json()) as TraceEntry & { error?: string };
  if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
  return json;
}

/** レスポンスボディを JSON として読む (JSON でなければ undefined) */
export function responseJson<T = Record<string, unknown>>(entry: TraceEntry | null | undefined): T | undefined {
  const body = entry?.response?.body;
  if (!body) return undefined;
  try {
    return JSON.parse(body) as T;
  } catch {
    return undefined;
  }
}

export function basicAuthHeader(clientId: string, secret: string): string {
  return 'Basic ' + btoa(`${encodeURIComponent(clientId)}:${encodeURIComponent(secret)}`);
}

export type ClientAuthMethod = 'client_secret_basic' | 'client_secret_post';

/**
 * クライアント認証の行を作る。
 * public クライアント: client_id をパラメータで送るだけ (秘密を持たない)
 * confidential クライアント: Basic 認証ヘッダー、または client_id + client_secret をボディで送る
 */
export function clientAuthRows(clientId: string, method: ClientAuthMethod = 'client_secret_basic'): { headers: Row[]; params: Row[] } {
  const client = CLIENTS[clientId];
  if (!client?.secret) {
    return {
      headers: [],
      params: [{ key: 'client_id', value: clientId, hint: t('public クライアントは client_id だけを送る (秘密を持てない)', 'A public client sends only client_id (it cannot keep a secret)') }],
    };
  }
  if (method === 'client_secret_post') {
    return {
      headers: [],
      params: [
        { key: 'client_id', value: clientId, hint: t('client_secret_post: クライアント認証情報をボディで送る', 'client_secret_post: client credentials go in the body') },
        { key: 'client_secret', value: client.secret, hint: t('confidential クライアントのシークレット', 'The confidential client secret') },
      ],
    };
  }
  return {
    headers: [{ key: 'Authorization', value: basicAuthHeader(clientId, client.secret), hint: `client_secret_basic: Base64(${clientId}:${client.secret})` }],
    params: [],
  };
}
