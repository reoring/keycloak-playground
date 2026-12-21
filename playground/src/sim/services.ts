import { config, endpoints } from '../lib/config';
import { t } from '../lib/i18n';
import { audOf, decodeJwt } from '../lib/jwt';
import { GRANT, TOKEN_TYPE } from '../lib/realm';
import { checkProof } from './dpop';
import { authorizeResource, caller, postOidc, type Authorized } from './resource-auth';
import { dispatch } from './runtime';
import { delegation, fail, getSession, ok, record, sessionFor, users, type Client, type Reply, type RequestData } from './state';
import { active, claims, issue, validateScope, type Grant } from './tokens';

// A proof-bound token cannot be presented as a bearer credential for exchange.
async function exchangeToken(raw: string | null) {
  const token = raw ? await active(raw) : null;
  return token?.typ === 'Bearer' && !token.cnf ? token : null;
}

export async function exchange(req: RequestData, client: Client): Promise<Reply> {
  const { params } = req;
  const { clientId, attributes } = client;
  const requested = params.get('requested_token_type') ?? TOKEN_TYPE.access;
  const scope = params.get('scope')?.trim() ?? '';
  const audiences = params.getAll('audience');
  const details: Record<string, string> = { requested_token_type: requested, scope, audience: audiences.join(' ') };
  let username: string | undefined;
  let sid: string | undefined;

  function reject(reason: string | Reply) {
    const reply = typeof reason === 'string' ? fail('invalid_request', reason) : reason;
    const { error, error_description } = reply.body as { error: string; error_description: string };
    details.reason = error_description;
    record('TOKEN_EXCHANGE_ERROR', clientId, username, details, error, sid);
    return reply;
  }

  if (client.publicClient || attributes['standard.token.exchange.enabled'] !== 'true') {
    return reject('Standard token exchange is not enabled for the requested client');
  }
  if (params.get('subject_token_type') !== TOKEN_TYPE.access) return reject("Parameter 'subject_token' supports access tokens only");
  if (requested !== TOKEN_TYPE.access && requested !== TOKEN_TYPE.id && requested !== TOKEN_TYPE.refresh) {
    return reject('Unsupported requested_token_type');
  }
  const subject = await exchangeToken(params.get('subject_token'));
  if (!subject) return reject('Invalid token');
  const user = Object.values(users).find((u) => u.id === subject.sub);
  if (!user) return reject('Invalid token');
  username = user.username;
  sid = typeof subject.sid === 'string' ? subject.sid : undefined;
  details.subject_token_client_id = String(subject.azp);

  let act: Grant['act'];
  let maxExp = Number(subject.exp);
  if (params.has('actor_token')) {
    if (params.get('actor_token_type') !== TOKEN_TYPE.access) return reject("Parameter 'actor_token' supports access tokens only");
    if (requested !== TOKEN_TYPE.access) return reject('Delegation supports access tokens only');
    const actor = await exchangeToken(params.get('actor_token'));
    if (!actor || actor.act || actor.may_act) return reject('Invalid actor_token');
    details.actor = String(actor.azp);
    details.actor_type = 'client';
    details.actor_id = String(actor.sub);
    if (actor.azp !== clientId && !audOf(actor).includes(clientId)) {
      return reject(fail('access_denied', 'Client is not within the token audience', 403));
    }
    const mayAct = subject.may_act as { sub: string; client_id: string } | undefined;
    const serviceAccount = users[`service-account-${clientId}`];
    if (
      subject.act || !mayAct || mayAct.client_id !== clientId || mayAct.sub !== actor.sub ||
      actor.azp !== clientId || actor.client_id !== clientId || serviceAccount?.id !== actor.sub
    ) {
      return reject('Invalid may_act claim in the subject_token');
    }
    if (!delegation.enabled || !delegation.granted || !client.serviceAccountsEnabled) {
      return reject(fail('access_denied', 'Client is not allowed to delegate', 403));
    }
    act = { sub: actor.sub, client_id: clientId };
    maxExp = Math.min(maxExp, Number(actor.exp));
  } else {
    if (subject.may_act || subject.act) return reject('Subject token with a delegation claim is not allowed for standard token exchange');
    if (params.has('actor_token_type')) return reject('Missing parameter: actor_token');
  }
  if (subject.azp !== clientId && !audOf(subject).includes(clientId)) {
    return reject(fail('access_denied', 'Client is not within the token audience', 403));
  }
  if (scope.split(/\s+/).includes('offline_access')) return reject('Scope offline_access not allowed for token exchange');
  const scopeError = validateScope(client, scope);
  if (scopeError) return reject(scopeError);

  const refresh = requested === TOKEN_TYPE.refresh;
  const grant: Grant = {
    client, username, scope, act, maxExp, subjectJti: String(subject.jti),
    sid: act ? undefined : sid, service: !!user.serviceAccountClientId, refresh, id: requested === TOKEN_TYPE.id,
  };
  // Compute what the requester can obtain before applying the audience filter.
  if (audiences.length) {
    const available = audOf(claims(grant).accessToken);
    for (const audience of audiences) {
      if (!available.includes(audience)) return reject(`Requested audience not available: ${audience}`);
    }
    grant.audiences = audiences;
  }
  if (req.headers.has('dpop')) {
    const proof = await checkProof(req);
    if ('error' in proof) return reject(proof.error);
    grant.jkt = proof.jkt;
  }
  // An access-only exchange does not add the requester to the user's session.
  if (refresh) {
    if (attributes['standard.token.exchange.enableRefreshRequestedTokenType'] !== 'SAME_SESSION') {
      return reject('Refresh token not allowed for token exchange');
    }
    const session = sid && getSession(sid);
    if (!session || session.offline || session.userId !== user.id) return reject('Invalid token');
    sessionFor(username, clientId, { sid });
  }
  const response = await issue(grant);
  response.issued_token_type = requested;
  // RFC 8693 uses access_token for the issued credential even when it is an ID token.
  if (requested === TOKEN_TYPE.id) {
    response.access_token = response.id_token;
    delete response.id_token;
    response.token_type = 'N_A';
  }
  details.scope = String(response.scope ?? scope);
  if (!audiences.length) details.audience = audOf(decodeJwt(response.access_token as string)?.payload).join(' ');
  record('TOKEN_EXCHANGE', clientId, username, details, undefined, grant.sid);
  return ok(response);
}

const orders: Record<string, { id: string; sku: string; qty: number }[]> = {
  alice: [
    { id: 'ORD-1001', sku: 'SKU-KB', qty: 1 },
    { id: 'ORD-1002', sku: 'SKU-MN', qty: 2 },
  ],
  bob: [{ id: 'ORD-2001', sku: 'SKU-MS', qty: 5 }],
};
const catalog: Record<string, { name: [string, string]; stock: number }> = {
  'SKU-KB': { name: ['キーボード', 'Keyboard'], stock: 12 },
  'SKU-MN': { name: ['モニター', 'Monitor'], stock: 3 },
  'SKU-MS': { name: ['マウス', 'Mouse'], stock: 40 },
};

function inventoryMessage(username: string, payload: Authorized['claims']) {
  const act = payload.act as { sub: string; client_id: string } | undefined;
  if (act) {
    const actor = act.client_id ?? act.sub;
    return t(`${actor} が ${username} の代理でアクセスしています (act クレームあり = 委任)`, `${actor} is acting on behalf of ${username} (act claim present = delegation)`);
  }
  if (username.startsWith('service-account-')) {
    const clientId = payload.client_id ?? payload.azp;
    return t(`サービスアカウント (${clientId}) としてアクセスしています`, `Accessing as a service account (${clientId})`);
  }
  return t(`${username} としてアクセスしています (トークンを取得したクライアント azp=${payload.azp})`, `Accessing as ${username} (the client that obtained the token: azp=${payload.azp})`);
}

async function listOrders(req: RequestData, auth: Authorized, mode: 'local' | 'introspect'): Promise<Reply> {
  const { searchParams } = req.url;
  const username = String(auth.claims.preferred_username ?? auth.claims.sub);
  const context = { service: 'orders-api', caller: caller(auth.claims), checks: auth.checks };
  const strategy = searchParams.get('strategy') === 'forward' ? 'forward' : 'exchange';
  const exchange: Record<string, unknown> = { strategy };
  let token = auth.token;
  if (strategy === 'exchange') {
    const scope = searchParams.get('scope') ?? 'inventory';
    const audience = (searchParams.get('audience') ?? 'inventory-api').split(/[\s,]+/).filter(Boolean);
    const params = new URLSearchParams({
      grant_type: GRANT.tokenExchange, subject_token: token,
      subject_token_type: TOKEN_TYPE.access, requested_token_type: TOKEN_TYPE.access,
    });
    if (scope) params.set('scope', scope);
    for (const target of audience) params.append('audience', target);
    const result = await postOidc(
      'orders-api', endpoints().token,
      t('トークン交換 (inventory-api を呼ぶためのトークンを取得)', 'Token exchange (get a token for calling inventory-api)'),
      params, req.runId,
    );
    const body = result.body as Record<string, unknown>;
    Object.assign(exchange, { scope, audience, status: result.status, issued_token_type: body.issued_token_type, error: body.error, error_description: body.error_description });
    if (result.status !== 200 || typeof body.access_token !== 'string') {
      return {
        status: 502,
        body: {
          ...context, exchange, error: 'token_exchange_failed',
          message: t('orders-api が inventory-api 用のトークンを Keycloak から取得できませんでした', 'orders-api could not get a token for inventory-api from Keycloak'),
        },
      };
    }
    token = body.access_token;
    exchange.issuedToken = caller(decodeJwt(token)!.payload);
  }
  const downstream = await dispatch({
    from: 'orders-api', to: 'inventory-api', runId: req.runId,
    label: strategy === 'exchange'
      ? t('在庫を問い合わせ (交換したトークンで)', 'Query stock (with the exchanged token)')
      : t('在庫を問い合わせ (受け取ったトークンをそのまま転送)', 'Query stock (forwarding the received token as-is)'),
    method: 'GET', url: `${config.playgroundUrl}/mock/inventory-api/stock?validation=${mode}`,
    headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
  });
  if (downstream.status !== 200) {
    return {
      status: 502,
      body: {
        ...context, exchange, error: 'downstream_failed', downstream: { status: downstream.status, body: downstream.body },
        message: t(`inventory-api が ${downstream.status} を返したため在庫を取得できませんでした`, `Could not get the stock because inventory-api returned ${downstream.status}`),
      },
    };
  }
  return ok({
    ...context, exchange,
    message: t(`${username} の注文一覧 (在庫は inventory-api から取得)`, `Orders of ${username} (stock fetched from inventory-api)`),
    orders: (orders[username] ?? []).map((order) => ({ ...order, item: t(...catalog[order.sku].name) })),
    inventory: downstream.body,
  });
}

export async function resource(req: RequestData): Promise<Reply> {
  const route = `${req.method} ${req.url.pathname.replace(/\/+$/, '')}`;
  const mode = req.url.searchParams.get('validation') === 'introspect' ? 'introspect' : 'local';
  switch (route) {
    case 'GET /mock/inventory-api/stock': {
      const auth = await authorizeResource(req, 'inventory-api', 'stock.read', mode);
      if ('status' in auth) return auth;
      const username = String(auth.claims.preferred_username ?? auth.claims.sub);
      return ok({
        service: 'inventory-api', message: inventoryMessage(username, auth.claims), caller: caller(auth.claims), checks: auth.checks,
        items: Object.entries(catalog).map(([sku, { name, stock }]) => ({ sku, name: t(...name), stock })),
      });
    }
    case 'GET /mock/orders-api/orders': {
      const auth = await authorizeResource(req, 'orders-api', 'order.read', mode);
      return 'status' in auth ? auth : listOrders(req, auth, mode);
    }
    case 'POST /mock/orders-api/orders': {
      const auth = await authorizeResource(req, 'orders-api', 'order.write', mode);
      if ('status' in auth) return auth;
      const username = String(auth.claims.preferred_username ?? auth.claims.sub);
      return {
        status: 201,
        body: {
          service: 'orders-api', caller: caller(auth.claims), checks: auth.checks,
          message: t(`${username} が注文を作成しました`, `${username} created an order`),
          order: { id: `ORD-${Math.floor(Math.random() * 9000 + 1000)}`, sku: 'SKU-KB', item: t(...catalog['SKU-KB'].name), qty: 1 },
        },
      };
    }
    case 'GET /mock/orders-api/dpop': {
      const auth = await authorizeResource(req, 'orders-api', 'order.read', 'dpop');
      if ('status' in auth) return auth;
      const username = String(auth.claims.preferred_username);
      return ok({ service: 'orders-api', username, orders: orders[username] ?? [], checks: auth.checks });
    }
    default:
      return fail('not_found', 'No such mock resource', 404);
  }
}
