import { config, endpoints } from '../lib/config';
import { basicAuthHeader } from '../lib/http';
import { t } from '../lib/i18n';
import { audOf, decodeJwt } from '../lib/jwt';
import { checkProof } from './dpop';
import { verify } from './keys';
import { dispatch } from './runtime';
import { clients, now, type Reply, type RequestData } from './state';

type Service = 'orders-api' | 'inventory-api';
type Payload = Record<string, unknown>;
type Check = { name: string; ok: boolean; detail: string };
export type Authorized = { token: string; claims: Payload; checks: Check[] };

export function caller(claims: Payload) {
  const keys = ['sub', 'preferred_username', 'azp', 'client_id', 'aud', 'scope', 'act', 'may_act', 'exp'];
  return Object.fromEntries(keys.filter((k) => claims[k] !== undefined).map((k) => [k, claims[k]]));
}

export function postOidc(from: Service, url: string, label: string, params: URLSearchParams, runId?: string) {
  return dispatch({
    from,
    to: 'keycloak',
    label,
    runId,
    method: 'POST',
    url,
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      authorization: basicAuthHeader(from, clients[from].secret!),
      accept: 'application/json',
    },
    body: params.toString(),
  });
}

export async function authorizeResource(
  req: RequestData,
  service: Service,
  role: string,
  mode: 'local' | 'introspect' | 'dpop',
): Promise<Authorized | Reply> {
  const checks: Check[] = [];
  const scheme = mode === 'dpop' ? 'DPoP' : 'Bearer';
  let claims: Payload | undefined;

  function reject(error: string, description: string, status = 401, headers?: Record<string, string>): Reply {
    const body = { error, error_description: description, checks };
    if (mode === 'dpop') {
      return {
        status,
        headers: { ...headers, 'www-authenticate': `DPoP realm="${service}", error="${error}", algs="ES256"` },
        body,
      };
    }
    return {
      status,
      headers: { 'www-authenticate': `Bearer realm="${service}", error="${error}", error_description="${description}"` },
      body: { service, ...body, caller: claims && caller(claims) },
    };
  }

  const token = req.headers.get('authorization')?.match(mode === 'dpop' ? /^DPoP\s+(\S+)$/i : /^Bearer\s+(\S+)$/i)?.[1];
  checks.push({
    name: t('Authorization ヘッダー', 'Authorization header'),
    ok: !!token,
    detail: token ? t(`${scheme} トークンあり`, `${scheme} token present`) : t(`${scheme} トークンがありません`, `No ${scheme} token`),
  });
  if (!token) return reject('invalid_request', `${scheme} token missing`);

  if (mode === 'introspect') {
    const result = await postOidc(
      service,
      endpoints().introspect,
      t('イントロスペクション (トークンは有効?)', 'Introspection (is the token active?)'),
      new URLSearchParams({ token, token_type_hint: 'access_token' }),
      req.runId,
    );
    const body = result.body as Payload;
    const name = t('イントロスペクション', 'introspection');
    if (result.status !== 200) {
      checks.push({ name, ok: false, detail: `HTTP ${result.status} ${JSON.stringify(body)}` });
      return reject('invalid_token', 'introspection failed', 503);
    }
    if (body.active !== true) {
      checks.push({
        name,
        ok: false,
        detail: t(`active: false (失効・期限切れ・ログアウト済み、または aud に ${service} が含まれない)`, `active: false (revoked, expired, logged out, or ${service} is not in aud)`),
      });
      return reject('invalid_token', 'Token is not active');
    }
    checks.push({ name, ok: true, detail: `active: true (client_id=${String(body.client_id)})` });
    if (body.token_type === 'DPoP' || body.typ === 'DPoP' || (body.cnf as { jkt?: string } | undefined)?.jkt) {
      return reject('invalid_token', 'DPoP token cannot be used as Bearer');
    }
    if (body.typ && body.typ !== 'Bearer') return reject('invalid_token', 'Not an access token');
    claims = body;
  } else {
    // Local verification deliberately does not consult session or revocation state.
    const decoded = decodeJwt(token);
    if (!decoded?.header || !decoded.payload) {
      checks.push({ name: t('形式', 'format'), ok: false, detail: t('JWT として解析できません', 'Cannot be parsed as a JWT') });
      return reject('invalid_token', 'Malformed token');
    }
    // The API only has the public signing key. Never accept a realm-internal HMAC token.
    const { alg, kid } = decoded.header;
    const verified = alg === 'RS256' ? await verify(token) : null;
    const signature = t('署名', 'signature');
    if (!verified) {
      // verify also enforces iss and exp. Unverified claims can only explain a rejection.
      const { iss, exp } = decoded.payload;
      if (alg === 'RS256' && typeof iss === 'string' && iss !== config.issuer) {
        checks.push({ name: 'iss', ok: false, detail: `${iss} ≠ ${config.issuer}` });
        return reject('invalid_token', 'Invalid issuer');
      }
      const time = now();
      if (alg === 'RS256' && typeof exp === 'number' && exp <= time) {
        checks.push({ name: 'exp', ok: false, detail: t(`${time - exp} 秒前に期限切れ`, `expired ${time - exp} seconds ago`) });
        return reject('invalid_token', 'Token expired');
      }
      checks.push({ name: signature, ok: false, detail: t('署名が不正です', 'Invalid signature') });
      return reject('invalid_token', 'Invalid signature');
    }
    claims = verified;
    const remaining = Number(claims.exp) - now();
    checks.push(
      { name: signature, ok: true, detail: t(`JWKS の公開鍵で検証 OK (kid=${kid}, alg=${alg})`, `Verified with the JWKS public key (kid=${kid}, alg=${alg})`) },
      { name: 'iss', ok: true, detail: config.issuer },
      { name: 'exp', ok: remaining > 0, detail: remaining > 0 ? t(`あと ${remaining} 秒有効`, `valid for ${remaining} more seconds`) : t('有効期限切れ', 'Token expired') },
    );
    if (!(remaining > 0)) return reject('invalid_token', 'Token expired');
    const jkt = (claims.cnf as { jkt?: string } | undefined)?.jkt;
    const typeOk = claims.typ === scheme && (mode === 'dpop' ? !!jkt : !jkt);
    checks.push({
      name: 'typ', ok: typeOk,
      detail: typeOk ? t(`${scheme} (アクセストークン)`, `${scheme} (access token)`) : t(`typ=${claims.typ}。${scheme} として使用できません`, `typ=${claims.typ}: cannot be used as ${scheme}`),
    });
    if (!typeOk) return reject('invalid_token', 'Not an access token');
    const aud = audOf(claims);
    const inAudience = aud.includes(service);
    const list = `aud=[${aud.join(', ')}]`;
    checks.push({
      name: 'aud', ok: inAudience,
      detail: inAudience
        ? t(`${list} に ${service} が含まれる`, `${list} contains ${service}`)
        : t(`${list} に ${service} が含まれない (この API 向けのトークンではない)`, `${list} does not contain ${service} (the token is not meant for this API)`),
    });
    if (!inAudience) return reject('invalid_token', `Audience ${service} required`);
    if (mode === 'dpop') {
      const proof = await checkProof(req, token, jkt, true);
      if ('error' in proof) {
        const { error, error_description } = proof.error.body as { error: string; error_description: string };
        if (error === 'use_dpop_nonce') {
          checks.push({ name: 'DPoP', ok: true, detail: 'dpop+jwt · ES256 · P-256' });
          return reject(error, t('DPoP-Nonce を入れて新しい証明を作ってください', error_description), 401, proof.error.headers);
        }
        checks.push({ name: 'DPoP', ok: false, detail: error_description });
        return reject(error, error_description);
      }
      checks.push(
        { name: 'DPoP', ok: true, detail: 'dpop+jwt · ES256 · P-256' },
        { name: 'cnf.jkt · htm · htu · ath · iat', ok: true, detail: `${req.method} ${req.url.origin}${req.url.pathname}` },
        { name: 'jti · nonce', ok: true, detail: t('新しい証明と注文 API の nonce', 'Fresh proof and orders API nonce') },
      );
    }
  }

  const roles = (claims.resource_access as Record<string, { roles: string[] }> | undefined)?.[service]?.roles ?? [];
  const allowed = roles.includes(role);
  const path = `resource_access.${service}.roles`;
  checks.push({
    name: t('ロール', 'role'), ok: allowed,
    detail: allowed
      ? t(`${path} に ${role} がある`, `${path} contains ${role}`)
      : t(`${path} = [${roles.join(', ')}] に ${role} がない`, `${path} = [${roles.join(', ')}] does not contain ${role}`),
  });
  if (!allowed) return reject('insufficient_scope', `role ${role} required`, 403);
  return { token, claims, checks };
}
