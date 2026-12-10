import { readFile } from 'node:fs/promises';
import { config } from './config.ts';
import { t } from './i18n.ts';
import { admin, clientUuid, tracedAdmin, userId, AdminApiError } from './keycloak.ts';

export type RouteResult = { status: number; body: unknown };

const ok = (body: unknown): RouteResult => ({ status: 200, body });

/** playground-realm.json で定義しているクライアント (組み込みクライアントは除外して表示する) */
const PLAYGROUND_CLIENTS = ['spa', 'web-app', 'cli', 'batch-service', 'orders-api', 'inventory-api', 'billing-api', 'agent-chat', 'ai-agent', 'playground-backend'];

// ---------------------------------------------------------------- delegation (FGAP v2)

const POLICY_NAME = 'actor: ai-agent (playground)';
const PERMISSION_NAME = 'ai-agent may delegate for all users (playground)';

type RealmRep = {
  adminPermissionsEnabled?: boolean;
  adminPermissionsClient?: { id: string; clientId: string };
  accessTokenLifespan?: number;
  ssoSessionIdleTimeout?: number;
  ssoSessionMaxLifespan?: number;
  offlineSessionIdleTimeout?: number;
  revokeRefreshToken?: boolean;
  refreshTokenMaxReuse?: number;
};
type PolicyRep = { id: string; name: string; type: string };

async function delegationState() {
  const realm = await admin<RealmRep>('GET', '');
  if (!realm.adminPermissionsEnabled || !realm.adminPermissionsClient) {
    return { adminPermissionsEnabled: false, adminPermissionsClientId: null, policy: null, permission: null };
  }
  const apc = realm.adminPermissionsClient.id;
  const all = await admin<PolicyRep[]>('GET', `/clients/${apc}/authz/resource-server/policy?first=0&max=200&permission=false`);
  const policy = all.find((p) => p.name === POLICY_NAME) ?? null;
  const permissions = await admin<PolicyRep[]>('GET', `/clients/${apc}/authz/resource-server/permission?first=0&max=200`);
  const permission = permissions.find((p) => p.name === PERMISSION_NAME) ?? null;
  return { adminPermissionsEnabled: true, adminPermissionsClientId: apc, policy, permission };
}

async function grantDelegation() {
  let state = await delegationState();
  if (!state.adminPermissionsEnabled) {
    await tracedAdmin(t('FGAP v2 (Admin Permissions) をレルムで有効化', 'Enable FGAP v2 (Admin Permissions) on the realm'), 'PUT', '', { adminPermissionsEnabled: true });
    state = await delegationState();
  }
  const apc = state.adminPermissionsClientId!;
  let policyId = state.policy?.id;
  if (!policyId) {
    const aiAgent = await clientUuid('ai-agent');
    const created = await tracedAdmin<PolicyRep>(t('ポリシー作成: 「アクターは ai-agent クライアント」', 'Create policy: "the actor is the ai-agent client"'), 'POST', `/clients/${apc}/authz/resource-server/policy/client`, {
      name: POLICY_NAME,
      description: 'ai-agent クライアント (のサービスアカウント) を委任のアクターとして許可する',
      clients: [aiAgent],
      logic: 'POSITIVE',
    });
    policyId = created.id;
  }
  if (!state.permission) {
    await tracedAdmin(t('権限作成: 全ユーザーに対する delegate スコープを上記ポリシーに許可', 'Create permission: grant the delegate scope on all users to that policy'), 'POST', `/clients/${apc}/authz/resource-server/permission/scope`, {
      name: PERMISSION_NAME,
      description: 'ai-agent はすべてのユーザーの代理として行動できる',
      resourceType: 'Users',
      scopes: ['delegate'],
      policies: [policyId],
      decisionStrategy: 'UNANIMOUS',
    });
  }
  return delegationState();
}

async function revokeDelegation() {
  const state = await delegationState();
  const apc = state.adminPermissionsClientId;
  if (apc && state.permission) {
    await tracedAdmin(t('権限を削除: ai-agent の delegate 権限', "Delete permission: ai-agent's delegate permission"), 'DELETE', `/clients/${apc}/authz/resource-server/policy/${state.permission.id}`);
  }
  if (apc && state.policy) {
    await tracedAdmin(t('ポリシーを削除: アクター = ai-agent', 'Delete policy: actor = ai-agent'), 'DELETE', `/clients/${apc}/authz/resource-server/policy/${state.policy.id}`);
  }
  return delegationState();
}

// ---------------------------------------------------------------- sessions

type UserRep = { id: string; username: string; serviceAccountClientId?: string };
type SessionRep = { id: string; username: string; userId: string; ipAddress: string; start: number; lastAccess: number; rememberMe?: boolean; clients: Record<string, string>; transientUser?: boolean };
type ClientRep = { id: string; clientId: string; name?: string; publicClient?: boolean; attributes?: Record<string, string> };

async function sessions() {
  const [users, clients] = await Promise.all([
    admin<UserRep[]>('GET', '/users?briefRepresentation=true&max=100'),
    admin<ClientRep[]>('GET', '/clients?max=200'),
  ]);
  const ours = clients.filter((c) => PLAYGROUND_CLIENTS.includes(c.clientId));
  const people = users.filter((u) => !u.username.startsWith('service-account-'));
  const result = await Promise.all(
    people.map(async (u) => {
      const [online, consents, offlineLists] = await Promise.all([
        admin<SessionRep[]>('GET', `/users/${u.id}/sessions`),
        admin<unknown[]>('GET', `/users/${u.id}/consents`),
        Promise.all(ours.map((c) => admin<SessionRep[]>('GET', `/users/${u.id}/offline-sessions/${c.id}`))),
      ]);
      const offline = new Map<string, SessionRep>();
      for (const s of offlineLists.flat()) {
        const prev = offline.get(s.id);
        offline.set(s.id, prev ? { ...prev, clients: { ...prev.clients, ...s.clients } } : s);
      }
      return { id: u.id, username: u.username, sessions: online, offlineSessions: [...offline.values()], consents };
    }),
  );
  return { users: result };
}

// ---------------------------------------------------------------- scope evaluation

async function evaluate(params: URLSearchParams) {
  const clientId = params.get('clientId') ?? 'spa';
  const username = params.get('username') ?? 'alice';
  const scope = params.get('scope') ?? 'openid';
  const [cid, uid] = await Promise.all([clientUuid(clientId), userId(username)]);
  const qs = `scope=${encodeURIComponent(scope)}&userId=${uid}`;
  const soft = <T>(p: Promise<T>) => p.catch((e: unknown) => ({ error: e instanceof Error ? e.message : String(e) }));
  const [client, defaults, optionals, accessToken, idToken, userinfo, mappers] = await Promise.all([
    admin<ClientRep & { fullScopeAllowed?: boolean; consentRequired?: boolean }>('GET', `/clients/${cid}`),
    admin<Array<{ name: string }>>('GET', `/clients/${cid}/default-client-scopes`),
    admin<Array<{ name: string }>>('GET', `/clients/${cid}/optional-client-scopes`),
    soft(admin('GET', `/clients/${cid}/evaluate-scopes/generate-example-access-token?${qs}`)),
    soft(admin('GET', `/clients/${cid}/evaluate-scopes/generate-example-id-token?${qs}`)),
    soft(admin('GET', `/clients/${cid}/evaluate-scopes/generate-example-userinfo?${qs}`)),
    soft(admin('GET', `/clients/${cid}/evaluate-scopes/protocol-mappers?scope=${encodeURIComponent(scope)}`)),
  ]);
  return {
    client: { id: cid, clientId, publicClient: client.publicClient, fullScopeAllowed: client.fullScopeAllowed, consentRequired: client.consentRequired },
    user: { id: uid, username },
    scope,
    defaultScopes: defaults.map((s) => s.name),
    optionalScopes: optionals.map((s) => s.name),
    accessToken,
    idToken,
    userinfo,
    mappers,
  };
}

// ---------------------------------------------------------------- realm settings

const REALM_SETTING_KEYS = ['accessTokenLifespan', 'ssoSessionIdleTimeout', 'ssoSessionMaxLifespan', 'offlineSessionIdleTimeout', 'revokeRefreshToken', 'refreshTokenMaxReuse'] as const;

async function realmSettings() {
  const realm = await admin<RealmRep>('GET', '');
  return Object.fromEntries(REALM_SETTING_KEYS.map((k) => [k, realm[k]]));
}

async function updateRealmSettings(body: Record<string, unknown>) {
  const patch = Object.fromEntries(REALM_SETTING_KEYS.filter((k) => body[k] !== undefined).map((k) => [k, body[k]]));
  await tracedAdmin(t(`レルム設定を変更 (${Object.keys(patch).join(', ')})`, `Change realm settings (${Object.keys(patch).join(', ')})`), 'PUT', '', patch);
  return realmSettings();
}

// ---------------------------------------------------------------- client settings

/** 画面から切り替えられるクライアント設定 (挙動の違いを試すためのもの) */
const CLIENT_FLAGS = ['standardFlowEnabled', 'implicitFlowEnabled', 'directAccessGrantsEnabled', 'serviceAccountsEnabled', 'consentRequired'] as const;
const CLIENT_ATTRIBUTES = ['oauth2.device.authorization.grant.enabled', 'standard.token.exchange.enabled', 'pkce.code.challenge.method'] as const;

type ClientSettings = { flags: Record<string, boolean>; attributes: Record<string, string> };

/** レルム定義ファイル (playground-realm.json) に書いてある初期値。「初期値に戻す」に使う */
async function originalClientSettings(clientId: string): Promise<ClientSettings | null> {
  const realm = JSON.parse(await readFile(config.realmFile, 'utf8')) as { clients?: Array<Record<string, unknown>> };
  const rep = realm.clients?.find((c) => c.clientId === clientId);
  if (!rep) return null;
  const flagDefaults: Record<string, boolean> = { standardFlowEnabled: true, implicitFlowEnabled: false, directAccessGrantsEnabled: false, serviceAccountsEnabled: false, consentRequired: false };
  const attrs = (rep.attributes ?? {}) as Record<string, string>;
  return {
    flags: Object.fromEntries(CLIENT_FLAGS.map((k) => [k, typeof rep[k] === 'boolean' ? (rep[k] as boolean) : flagDefaults[k]])),
    // 定義にない属性は「無効」(PKCE は空文字 = 要求しない) として扱う
    attributes: Object.fromEntries(CLIENT_ATTRIBUTES.map((k) => [k, attrs[k] ?? (k === 'pkce.code.challenge.method' ? '' : 'false')])),
  };
}

async function clientDetails(clientId: string) {
  const id = await clientUuid(clientId);
  const [client, defaults, optionals, original] = await Promise.all([
    admin<Record<string, unknown> & { serviceAccountsEnabled?: boolean }>('GET', `/clients/${id}`),
    admin<Array<{ name: string }>>('GET', `/clients/${id}/default-client-scopes`),
    admin<Array<{ name: string }>>('GET', `/clients/${id}/optional-client-scopes`),
    originalClientSettings(clientId).catch(() => null),
  ]);
  let serviceAccount: { username: string; realmRoles: string[]; clientRoles: Record<string, string[]> } | null = null;
  if (client.serviceAccountsEnabled) {
    const user = await admin<{ id: string; username: string }>('GET', `/clients/${id}/service-account-user`);
    const mappings = await admin<{ realmMappings?: Array<{ name: string }>; clientMappings?: Record<string, { mappings: Array<{ name: string }> }> }>(
      'GET',
      `/users/${user.id}/role-mappings`,
    );
    serviceAccount = {
      username: user.username,
      realmRoles: (mappings.realmMappings ?? []).map((r) => r.name),
      clientRoles: Object.fromEntries(Object.entries(mappings.clientMappings ?? {}).map(([k, v]) => [k, v.mappings.map((r) => r.name)])),
    };
  }
  return { client, defaultScopes: defaults.map((s) => s.name), optionalScopes: optionals.map((s) => s.name), serviceAccount, original };
}

/** 一部の項目だけを PUT する (Keycloak は渡した項目だけ更新し、属性もマージされる。属性に空文字を渡すと削除) */
async function updateClientSettings(clientId: string, body: Partial<ClientSettings>, label: string) {
  const id = await clientUuid(clientId);
  const patch: Record<string, unknown> = { clientId };
  for (const k of CLIENT_FLAGS) if (typeof body.flags?.[k] === 'boolean') patch[k] = body.flags[k];
  const attributes = Object.fromEntries(CLIENT_ATTRIBUTES.filter((k) => typeof body.attributes?.[k] === 'string').map((k) => [k, body.attributes![k]]));
  if (Object.keys(attributes).length) patch.attributes = attributes;
  const changed = [...Object.keys(patch).filter((k) => k !== 'clientId' && k !== 'attributes').map((k) => `${k}=${String(patch[k])}`), ...Object.entries(attributes).map(([k, v]) => `${k}=${v || '""'}`)];
  await tracedAdmin(`${label}: ${clientId} (${changed.join(', ')})`, 'PUT', `/clients/${id}`, patch);
  return clientDetails(clientId);
}

// ---------------------------------------------------------------- router

export async function handleAdmin(method: string, path: string, query: URLSearchParams, body: Record<string, unknown>): Promise<RouteResult | null> {
  const route = `${method} ${path}`;
  let m: RegExpMatchArray | null;

  switch (route) {
    case 'GET /api/admin/events':
      return ok(await admin('GET', `/events?max=${Number(query.get('max') ?? 200)}`));
    case 'DELETE /api/admin/events':
      await admin('DELETE', '/events');
      return ok({ cleared: true });
    case 'GET /api/admin/admin-events':
      return ok(await admin('GET', `/admin-events?max=${Number(query.get('max') ?? 100)}`));
    case 'DELETE /api/admin/admin-events':
      await admin('DELETE', '/admin-events');
      return ok({ cleared: true });
    case 'GET /api/admin/sessions':
      return ok(await sessions());
    case 'GET /api/admin/clients': {
      const clients = await admin<ClientRep[]>('GET', '/clients?max=200');
      return ok(clients.filter((c) => PLAYGROUND_CLIENTS.includes(c.clientId)).map((c) => ({ id: c.id, clientId: c.clientId, name: c.name })));
    }
    case 'GET /api/admin/client-scopes':
      return ok(await admin('GET', '/client-scopes'));
    case 'GET /api/admin/evaluate':
      return ok(await evaluate(query));
    case 'GET /api/admin/delegation':
      return ok(await delegationState());
    case 'POST /api/admin/delegation':
      return ok(await grantDelegation());
    case 'DELETE /api/admin/delegation':
      return ok(await revokeDelegation());
    case 'GET /api/admin/realm-settings':
      return ok(await realmSettings());
    case 'PUT /api/admin/realm-settings':
      return ok(await updateRealmSettings(body));
  }

  if (method === 'DELETE' && (m = path.match(/^\/api\/admin\/sessions\/([^/]+)$/))) {
    await tracedAdmin(t('セッションを削除 (管理者によるログアウト)', 'Delete session (admin logout)'), 'DELETE', `/sessions/${encodeURIComponent(m[1])}`);
    return ok({ deleted: m[1] });
  }
  if (method === 'POST' && (m = path.match(/^\/api\/admin\/users\/([^/]+)\/logout$/))) {
    const username = decodeURIComponent(m[1]);
    const uid = await userId(username);
    await tracedAdmin(t(`${username} の全セッションをログアウト`, `Log out all sessions of ${username}`), 'POST', `/users/${uid}/logout`);
    return ok({ loggedOut: m[1] });
  }
  if (method === 'DELETE' && (m = path.match(/^\/api\/admin\/users\/([^/]+)\/consents\/([^/]+)$/))) {
    const username = decodeURIComponent(m[1]);
    const clientId = decodeURIComponent(m[2]);
    const uid = await userId(username);
    await tracedAdmin(t(`${username} の ${clientId} への同意を取り消し`, `Revoke ${username}'s consent for ${clientId}`), 'DELETE', `/users/${uid}/consents/${m[2]}`);
    return ok({ revoked: m[2] });
  }
  if ((m = path.match(/^\/api\/admin\/clients\/([^/]+)$/))) {
    const clientId = decodeURIComponent(m[1]);
    if (!PLAYGROUND_CLIENTS.includes(clientId)) throw new AdminApiError(404, `client ${clientId} is not part of the playground realm`);
    if (method === 'GET') return ok(await clientDetails(clientId));
    if (method === 'PUT') return ok(await updateClientSettings(clientId, body as Partial<ClientSettings>, t('クライアント設定を変更', 'Change client settings')));
  }
  if (method === 'POST' && (m = path.match(/^\/api\/admin\/clients\/([^/]+)\/reset$/))) {
    const clientId = decodeURIComponent(m[1]);
    const original = PLAYGROUND_CLIENTS.includes(clientId) ? await originalClientSettings(clientId) : null;
    if (!original) throw new AdminApiError(404, `client ${clientId} is not defined in ${config.realmFile}`);
    return ok(await updateClientSettings(clientId, original, t('クライアント設定をレルム定義の値に戻す', 'Reset client settings to the realm file values')));
  }
  if (path.startsWith('/api/admin/')) throw new AdminApiError(404, `unknown admin route ${route}`);
  return null;
}
