import { compactVerify, createRemoteJWKSet, decodeJwt, decodeProtectedHeader, type JWTPayload } from 'jose';
import { adminInternal, clientSecrets, issuer, oidcInternal, oidcPublic } from './config.ts';
import { verifyProof, type ProofRequest } from './dpop.ts';
import { t } from './i18n.ts';
import { tracedFetch } from './trace.ts';

export const basicAuth = (clientId: keyof typeof clientSecrets) =>
  'Basic ' + Buffer.from(`${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecrets[clientId])}`).toString('base64');

// ---------------------------------------------------------------- Admin REST API

let adminToken: { value: string; expiresAt: number } | null = null;

async function getAdminToken(): Promise<string> {
  if (adminToken && adminToken.expiresAt > Date.now() + 15_000) return adminToken.value;
  const res = await fetch(`${oidcInternal}/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: basicAuth('playground-backend') },
    body: 'grant_type=client_credentials',
  });
  if (!res.ok) {
    const detail = `${res.status} ${await res.text()}`;
    throw new Error(t(`playground-backend の client_credentials に失敗しました: ${detail}`, `client_credentials for playground-backend failed: ${detail}`));
  }
  const json = (await res.json()) as { access_token: string; expires_in: number };
  adminToken = { value: json.access_token, expiresAt: Date.now() + json.expires_in * 1000 };
  return json.access_token;
}

export class AdminApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/**
 * 管理用トークンでリクエストする。401 なら (Keycloak の作り直しなどで) トークンが無効になったとみなし、取り直して 1 回だけ再試行する。
 */
async function withAdminToken<T extends { status: number }>(call: (token: string) => Promise<T>): Promise<T> {
  const first = await call(await getAdminToken());
  if (first.status !== 401) return first;
  adminToken = null;
  return call(await getAdminToken());
}

/** Admin REST API をトレースせずに呼ぶ (ポーリングされる一覧系)。 */
export async function admin<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await withAdminToken((token) =>
    fetch(`${adminInternal}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }),
  );
  const text = await res.text();
  if (!res.ok) throw new AdminApiError(res.status, `${method} ${path} → ${res.status} ${text}`);
  return (text ? JSON.parse(text) : undefined) as T;
}

/** 学習用に見せたい Admin REST API 呼び出しはトレースに残す。 */
export async function tracedAdmin<T = unknown>(label: string, method: string, path: string, body?: unknown): Promise<T> {
  const r = await withAdminToken((token) =>
    tracedFetch({
      from: 'playground-admin',
      to: 'keycloak',
      label,
      method,
      url: `${adminInternal}${path}`,
      headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }),
  );
  if (r.status < 200 || r.status >= 300) throw new AdminApiError(r.status || 502, `${method} ${path} → ${r.status} ${r.entry.error ?? r.text}`);
  return r.json as T;
}

// UUID はキャッシュしない: docker compose で Keycloak だけ作り直すとレルムが再インポートされ、ID が変わるため
export async function clientUuid(clientId: string): Promise<string> {
  const list = await admin<Array<{ id: string }>>('GET', `/clients?clientId=${encodeURIComponent(clientId)}`);
  if (!list[0]) throw new AdminApiError(404, t(`client ${clientId} が見つかりません`, `client ${clientId} not found`));
  return list[0].id;
}

export async function userId(username: string): Promise<string> {
  const list = await admin<Array<{ id: string }>>('GET', `/users?exact=true&username=${encodeURIComponent(username)}`);
  if (!list[0]) throw new AdminApiError(404, t(`user ${username} が見つかりません`, `user ${username} not found`));
  return list[0].id;
}

// ---------------------------------------------------------------- Token validation (resource server side)

const jwks = createRemoteJWKSet(new URL(`${oidcInternal}/certs`), { cooldownDuration: 5_000 });

export type Check = { name: string; ok: boolean; detail: string };

export type SignatureResult = {
  header: Record<string, unknown>;
  payload: JWTPayload;
  valid: boolean;
  error?: string;
};

export async function verifySignature(token: string): Promise<SignatureResult> {
  const header = decodeProtectedHeader(token) as Record<string, unknown>;
  const payload = decodeJwt(token);
  try {
    await compactVerify(token, jwks);
    return { header, payload, valid: true };
  } catch (err) {
    return { header, payload, valid: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export type ValidationMode = 'local' | 'introspect';

export type ValidationResult = {
  ok: boolean;
  status: number;
  error?: 'invalid_token' | 'insufficient_scope' | 'invalid_request' | 'invalid_dpop_proof' | 'use_dpop_nonce';
  nonce?: string;
  errorDescription?: string;
  checks: Check[];
  claims?: Record<string, unknown>;
};

type Access = Record<string, { roles?: string[] }>;

function roleCheck(claims: Record<string, unknown>, client: string, role: string): Check {
  const roles = (claims.resource_access as Access | undefined)?.[client]?.roles ?? [];
  return {
    name: t('ロール', 'role'),
    ok: roles.includes(role),
    detail: roles.includes(role)
      ? t(`resource_access.${client}.roles に ${role} がある`, `resource_access.${client}.roles contains ${role}`)
      : t(`resource_access.${client}.roles = [${roles.join(', ')}] に ${role} がない`, `resource_access.${client}.roles = [${roles.join(', ')}] does not contain ${role}`),
  };
}

/**
 * リソースサーバーとしてのアクセストークン検証。
 * local: JWKS で署名を検証し、iss / exp / typ / aud をローカルで確認 (Keycloak に問い合わせない)
 * introspect: Keycloak のイントロスペクションエンドポイントに active かどうか問い合わせる
 */
export async function validateAccessToken(
  authorization: string | undefined,
  opts: { audience: 'orders-api' | 'inventory-api'; role: string; runId?: string } & (
    | { mode: ValidationMode }
    | { mode: 'dpop'; request: ProofRequest }
  ),
): Promise<ValidationResult> {
  const checks: Check[] = [];
  const scheme = opts.mode === 'dpop' ? 'DPoP' : 'Bearer';
  const token = authorization?.match(opts.mode === 'dpop' ? /^DPoP\s+(\S+)$/i : /^Bearer\s+(\S+)$/i)?.[1];
  if (!token) {
    checks.push({ name: t('Authorization ヘッダー', 'Authorization header'), ok: false, detail: t(`${scheme} トークンがありません`, `No ${scheme} token`) });
    return { ok: false, status: 401, error: 'invalid_request', errorDescription: `${scheme} token missing`, checks };
  }
  checks.push({ name: t('Authorization ヘッダー', 'Authorization header'), ok: true, detail: t(`${scheme} トークンあり`, `${scheme} token present`) });

  if (opts.mode === 'introspect') {
    const r = await tracedFetch({
      from: opts.audience,
      to: 'keycloak',
      label: t('イントロスペクション (トークンは有効?)', 'Introspection (is the token active?)'),
      runId: opts.runId,
      method: 'POST',
      url: `${oidcPublic}/token/introspect`,
      headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: basicAuth(opts.audience), accept: 'application/json' },
      body: new URLSearchParams({ token, token_type_hint: 'access_token' }).toString(),
    });
    const body = (r.json ?? {}) as Record<string, unknown>;
    if (r.status !== 200) {
      checks.push({ name: t('イントロスペクション', 'introspection'), ok: false, detail: `HTTP ${r.status} ${r.entry.error ?? r.text}` });
      return { ok: false, status: 503, error: 'invalid_token', errorDescription: 'introspection failed', checks };
    }
    if (body.active !== true) {
      checks.push({
        name: t('イントロスペクション', 'introspection'),
        ok: false,
        detail: t(
          `active: false (失効・期限切れ・ログアウト済み、または aud に ${opts.audience} が含まれない)`,
          `active: false (revoked, expired, logged out, or ${opts.audience} is not in aud)`,
        ),
      });
      return { ok: false, status: 401, error: 'invalid_token', errorDescription: 'Token is not active', checks };
    }
    checks.push({ name: t('イントロスペクション', 'introspection'), ok: true, detail: `active: true (client_id=${String(body.client_id)})` });
    if (body.token_type === 'DPoP' || body.typ === 'DPoP' || (body.cnf as { jkt?: string } | undefined)?.jkt) {
      return { ok: false, status: 401, error: 'invalid_token', errorDescription: 'DPoP token cannot be used as Bearer', checks };
    }
    const role = roleCheck(body, opts.audience, opts.role);
    checks.push(role);
    if (!role.ok) return { ok: false, status: 403, error: 'insufficient_scope', errorDescription: `role ${opts.role} required`, checks, claims: body };
    return { ok: true, status: 200, checks, claims: body };
  }

  let sig: SignatureResult;
  try {
    sig = await verifySignature(token);
  } catch {
    checks.push({ name: t('形式', 'format'), ok: false, detail: t('JWT として解析できません', 'Cannot be parsed as a JWT') });
    return { ok: false, status: 401, error: 'invalid_token', errorDescription: 'Malformed token', checks };
  }
  const claims = sig.payload as Record<string, unknown>;
  checks.push({
    name: t('署名', 'signature'),
    ok: sig.valid,
    detail: sig.valid
      ? t(`JWKS の公開鍵で検証 OK (kid=${String(sig.header.kid)}, alg=${String(sig.header.alg)})`, `Verified with the JWKS public key (kid=${String(sig.header.kid)}, alg=${String(sig.header.alg)})`)
      : t(`署名が不正: ${sig.error}`, `Invalid signature: ${sig.error}`),
  });
  if (!sig.valid) return { ok: false, status: 401, error: 'invalid_token', errorDescription: 'Invalid signature', checks, claims };

  const issOk = claims.iss === issuer;
  checks.push({ name: 'iss', ok: issOk, detail: issOk ? `${issuer}` : `${String(claims.iss)} ≠ ${issuer}` });
  if (!issOk) return { ok: false, status: 401, error: 'invalid_token', errorDescription: 'Invalid issuer', checks, claims };

  const now = Math.floor(Date.now() / 1000);
  const exp = typeof claims.exp === 'number' ? claims.exp : 0;
  checks.push({ name: 'exp', ok: exp > now, detail: exp > now ? t(`あと ${exp - now} 秒有効`, `valid for ${exp - now} more seconds`) : t(`${now - exp} 秒前に期限切れ`, `expired ${now - exp} seconds ago`) });
  if (exp <= now) return { ok: false, status: 401, error: 'invalid_token', errorDescription: 'Token expired', checks, claims };

  const typOk = claims.typ === scheme && (scheme === 'DPoP' || !(claims.cnf as { jkt?: string } | undefined)?.jkt);
  checks.push({
    name: 'typ',
    ok: typOk,
    detail: typOk
      ? t(`${scheme} (アクセストークン)`, `${scheme} (access token)`)
      : t(`typ=${String(claims.typ)}。${scheme} として使用できません`, `typ=${String(claims.typ)}: cannot be used as ${scheme}`),
  });
  if (!typOk) return { ok: false, status: 401, error: 'invalid_token', errorDescription: 'Not an access token', checks, claims };

  const aud = claims.aud === undefined ? [] : Array.isArray(claims.aud) ? (claims.aud as string[]) : [String(claims.aud)];
  const audOk = aud.includes(opts.audience);
  checks.push({
    name: 'aud',
    ok: audOk,
    detail: audOk
      ? t(`aud=[${aud.join(', ')}] に ${opts.audience} が含まれる`, `aud=[${aud.join(', ')}] contains ${opts.audience}`)
      : t(`aud=[${aud.join(', ')}] に ${opts.audience} が含まれない (このAPI向けのトークンではない)`, `aud=[${aud.join(', ')}] does not contain ${opts.audience} (the token is not meant for this API)`),
  });
  if (!audOk) return { ok: false, status: 401, error: 'invalid_token', errorDescription: `Audience ${opts.audience} required`, checks, claims };

  if (opts.mode === 'dpop') {
    const failure = await verifyProof(opts.request, token, claims.cnf, checks);
    if (failure) return failure;
  }
  const role = roleCheck(claims, opts.audience, opts.role);
  checks.push(role);
  if (!role.ok) return { ok: false, status: 403, error: 'insufficient_scope', errorDescription: `role ${opts.role} required`, checks, claims };
  return { ok: true, status: 200, checks, claims };
}
