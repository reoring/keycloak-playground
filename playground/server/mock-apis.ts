import type { IncomingMessage } from 'node:http';
import { decodeJwt } from 'jose';
import { config, oidcPublic, selfInternalUrl } from './config.ts';
import { t } from './i18n.ts';
import { basicAuth, validateAccessToken, type Check, type ValidationMode, type ValidationResult } from './keycloak.ts';
import { tracedFetch } from './trace.ts';

export type MockResponse = { status: number; headers?: Record<string, string>; body: unknown };

const TOKEN_EXCHANGE = 'urn:ietf:params:oauth:grant-type:token-exchange';
const ACCESS_TOKEN_TYPE = 'urn:ietf:params:oauth:token-type:access_token';

/** 商品名 (レスポンスを作るときに画面の言語で選ぶ) */
const ITEM_NAMES: Record<string, [ja: string, en: string]> = {
  'SKU-KB': ['キーボード', 'Keyboard'],
  'SKU-MN': ['モニター', 'Monitor'],
  'SKU-MS': ['マウス', 'Mouse'],
};
const itemName = (sku: string) => t(...ITEM_NAMES[sku]);

const ORDERS: Record<string, Array<{ id: string; sku: string; qty: number }>> = {
  alice: [
    { id: 'ORD-1001', sku: 'SKU-KB', qty: 1 },
    { id: 'ORD-1002', sku: 'SKU-MN', qty: 2 },
  ],
  bob: [{ id: 'ORD-2001', sku: 'SKU-MS', qty: 5 }],
};

const STOCK = [
  { sku: 'SKU-KB', stock: 12 },
  { sku: 'SKU-MN', stock: 3 },
  { sku: 'SKU-MS', stock: 40 },
];

/** レスポンスに載せる「誰からのリクエストか」の要約 */
function caller(claims: Record<string, unknown> | undefined) {
  if (!claims) return undefined;
  const pick = ['sub', 'preferred_username', 'azp', 'client_id', 'aud', 'scope', 'act', 'may_act', 'exp'];
  return Object.fromEntries(pick.filter((k) => claims[k] !== undefined).map((k) => [k, claims[k]]));
}

function reject(service: string, v: ValidationResult): MockResponse {
  return {
    status: v.status,
    headers: {
      'www-authenticate': `Bearer realm="${service}", error="${v.error}", error_description="${v.errorDescription}"`,
    },
    body: { service, error: v.error, error_description: v.errorDescription, checks: v.checks, caller: caller(v.claims) },
  };
}

function validationMode(url: URL): ValidationMode {
  return url.searchParams.get('validation') === 'introspect' ? 'introspect' : 'local';
}

/** GET /mock/inventory-api/stock — aud=inventory-api と inventory-api の stock.read ロールが必要 */
async function inventoryStock(req: IncomingMessage, url: URL, runId: string | undefined): Promise<MockResponse> {
  const v = await validateAccessToken(req.headers.authorization, { audience: 'inventory-api', role: 'stock.read', mode: validationMode(url), runId });
  if (!v.ok) return reject('inventory-api', v);
  const c = v.claims ?? {};
  const username = String(c.preferred_username ?? c.sub);
  const act = c.act as { sub?: string; client_id?: string } | undefined;
  const serviceAccount = username.startsWith('service-account-');
  const message = act
    ? t(`${act.client_id ?? act.sub} が ${username} の代理でアクセスしています (act クレームあり = 委任)`, `${act.client_id ?? act.sub} is acting on behalf of ${username} (act claim present = delegation)`)
    : serviceAccount
      ? t(`サービスアカウント (${String(c.client_id ?? c.azp)}) としてアクセスしています`, `Accessing as a service account (${String(c.client_id ?? c.azp)})`)
      : t(`${username} としてアクセスしています (トークンを取得したクライアント azp=${String(c.azp)})`, `Accessing as ${username} (the client that obtained the token: azp=${String(c.azp)})`);
  const items = STOCK.map((s) => ({ sku: s.sku, name: itemName(s.sku), stock: s.stock }));
  return { status: 200, body: { service: 'inventory-api', message, caller: caller(c), checks: v.checks, items } };
}

/** GET /mock/orders-api/orders — 自分のトークンを検証したあと、inventory-api を呼ぶ */
async function ordersList(req: IncomingMessage, url: URL, runId: string | undefined): Promise<MockResponse> {
  const mode = validationMode(url);
  const v = await validateAccessToken(req.headers.authorization, { audience: 'orders-api', role: 'order.read', mode, runId });
  if (!v.ok) return reject('orders-api', v);
  const c = v.claims ?? {};
  const username = String(c.preferred_username ?? c.sub);
  const incoming = req.headers.authorization!.replace(/^Bearer\s+/i, '').trim();
  const strategy = url.searchParams.get('strategy') === 'forward' ? 'forward' : 'exchange';
  const checks: Check[] = v.checks;

  let downstreamToken = incoming;
  let exchange: Record<string, unknown> = { strategy };
  if (strategy === 'exchange') {
    const scope = url.searchParams.get('scope') ?? 'inventory';
    const audiences = (url.searchParams.get('audience') ?? 'inventory-api').split(/[\s,]+/).filter(Boolean);
    const params = new URLSearchParams({
      grant_type: TOKEN_EXCHANGE,
      subject_token: incoming,
      subject_token_type: ACCESS_TOKEN_TYPE,
      requested_token_type: ACCESS_TOKEN_TYPE,
    });
    if (scope) params.set('scope', scope);
    for (const a of audiences) params.append('audience', a);
    const r = await tracedFetch({
      from: 'orders-api',
      to: 'keycloak',
      label: t('トークン交換 (inventory-api を呼ぶためのトークンを取得)', 'Token exchange (get a token for calling inventory-api)'),
      runId,
      method: 'POST',
      url: `${oidcPublic}/token`,
      headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: basicAuth('orders-api'), accept: 'application/json' },
      body: params.toString(),
    });
    const body = (r.json ?? {}) as Record<string, unknown>;
    exchange = { strategy, scope, audience: audiences, status: r.status, issued_token_type: body.issued_token_type, error: body.error, error_description: body.error_description };
    if (r.status !== 200 || typeof body.access_token !== 'string') {
      return {
        status: 502,
        body: {
          service: 'orders-api',
          error: 'token_exchange_failed',
          message: t('orders-api が inventory-api 用のトークンを Keycloak から取得できませんでした', 'orders-api could not get a token for inventory-api from Keycloak'),
          caller: caller(c),
          checks,
          exchange,
        },
      };
    }
    downstreamToken = body.access_token;
    exchange.issuedToken = caller(decodeJwt(downstreamToken) as Record<string, unknown>);
  }

  const d = await tracedFetch({
    from: 'orders-api',
    to: 'inventory-api',
    label:
      strategy === 'exchange'
        ? t('在庫を問い合わせ (交換したトークンで)', 'Query stock (with the exchanged token)')
        : t('在庫を問い合わせ (受け取ったトークンをそのまま転送)', 'Query stock (forwarding the received token as-is)'),
    runId,
    method: 'GET',
    url: `${selfInternalUrl}/mock/inventory-api/stock?validation=${mode}`,
    headers: { authorization: `Bearer ${downstreamToken}`, accept: 'application/json' },
  });
  if (d.status !== 200) {
    return {
      status: 502,
      body: {
        service: 'orders-api',
        error: 'downstream_failed',
        message: t(`inventory-api が ${d.status} を返したため在庫を取得できませんでした`, `Could not get the stock because inventory-api returned ${d.status}`),
        caller: caller(c),
        checks,
        exchange,
        downstream: { status: d.status, body: d.json ?? d.text },
      },
    };
  }
  return {
    status: 200,
    body: {
      service: 'orders-api',
      message: t(`${username} の注文一覧 (在庫は inventory-api から取得)`, `Orders of ${username} (stock fetched from inventory-api)`),
      caller: caller(c),
      checks,
      exchange,
      orders: (ORDERS[username] ?? []).map((o) => ({ id: o.id, sku: o.sku, item: itemName(o.sku), qty: o.qty })),
      inventory: d.json,
    },
  };
}

/** POST /mock/orders-api/orders — order.write ロールが必要 (alice は持っていない、bob は持っている) */
async function ordersCreate(req: IncomingMessage, url: URL, runId: string | undefined): Promise<MockResponse> {
  const v = await validateAccessToken(req.headers.authorization, { audience: 'orders-api', role: 'order.write', mode: validationMode(url), runId });
  if (!v.ok) return reject('orders-api', v);
  const c = v.claims ?? {};
  return {
    status: 201,
    body: {
      service: 'orders-api',
      message: t(`${String(c.preferred_username)} が注文を作成しました`, `${String(c.preferred_username)} created an order`),
      caller: caller(c),
      checks: v.checks,
      order: { id: `ORD-${Math.floor(Math.random() * 9000 + 1000)}`, sku: 'SKU-KB', item: itemName('SKU-KB'), qty: 1 },
    },
  };
}

/** The orders resource issues its own nonce, independent of Keycloak. */
async function dpopOrders(req: IncomingMessage, url: URL): Promise<MockResponse> {
  const v = await validateAccessToken(req.headers.authorization, {
    audience: 'orders-api',
    role: 'order.read',
    mode: 'dpop',
    request: { method: 'GET', uri: config.playgroundUrl + url.pathname, proof: req.headersDistinct.dpop?.length === 1 ? req.headersDistinct.dpop[0] : undefined },
  });
  if (!v.ok) {
    return {
      status: v.status,
      headers: {
        'www-authenticate': `DPoP realm="orders-api", error="${v.error}", algs="ES256"`,
        ...(v.nonce ? { 'dpop-nonce': v.nonce } : {}),
      },
      body: { error: v.error, error_description: v.errorDescription, checks: v.checks },
    };
  }
  const username = String(v.claims?.preferred_username);
  return { status: 200, body: { service: 'orders-api', username, orders: ORDERS[username] ?? [], checks: v.checks } };
}

export async function handleMock(req: IncomingMessage, url: URL): Promise<MockResponse | null> {
  const runId = (req.headers['x-playground-run'] as string | undefined) || undefined;
  const route = `${req.method} ${url.pathname.replace(/\/+$/, '')}`;
  switch (route) {
    case 'GET /mock/orders-api/dpop':
      return dpopOrders(req, url);
    case 'GET /mock/orders-api/orders':
      return ordersList(req, url, runId);
    case 'POST /mock/orders-api/orders':
      return ordersCreate(req, url, runId);
    case 'GET /mock/inventory-api/stock':
      return inventoryStock(req, url, runId);
    default:
      return null;
  }
}
