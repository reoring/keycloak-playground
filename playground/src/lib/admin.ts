import { langHeader } from './i18n';
import { simulated, simulator } from './simulation';

/**
 * playground サーバーが playground-backend のサービスアカウントで代理実行する Keycloak Admin REST API (/api/admin/*)。
 * path は /api/admin/ より後ろ (例: 'sessions', 'events?max=200')。失敗したらサーバーの error メッセージで例外にする。
 */
export async function adminApi<T>(path: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE' = 'GET', body?: unknown): Promise<T> {
  if (simulated) return structuredClone(await simulator.admin(path, method, body)) as T;
  const res = await fetch(`/api/admin/${path}`, {
    method,
    headers: { ...langHeader(), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  const json = (text ? JSON.parse(text) : undefined) as (T & { error?: string }) | undefined;
  if (!res.ok) throw new Error(json?.error ?? `HTTP ${res.status}`);
  return json as T;
}
