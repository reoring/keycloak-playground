import { config, endpoints } from '../lib/config';
import { t } from '../lib/i18n';
import { addTrace } from '../lib/trace';
import { clientScopes, effectiveMappers } from './client-scopes';
import {
  adminEvents, clients, consents, delegation, endSession, events, getSession, now, originals, record, sessions, settings, users,
  type Client, type Session, type User,
} from './state';
import { claims, tokenEndpoint } from './tokens';

// The backend's login is not an HTTP trace entry, but it is a CLIENT_LOGIN
// event. Concurrent reads (e.g. the client matrix) share one service token.
const backend = 'playground-backend';
let cached: { token: string; renewAt: number } | undefined;
let pending: Promise<string> | undefined;

async function login() {
  const reply = await tokenEndpoint({
    method: 'POST', url: new URL(endpoints().token), headers: new Headers({ 'content-type': 'application/x-www-form-urlencoded' }),
    params: new URLSearchParams({ grant_type: 'client_credentials', client_id: backend, client_secret: clients[backend].secret! }),
  });
  const data = reply.body as { access_token?: string; expires_in: number; error_description?: string };
  if (!data.access_token) {
    const detail = `${reply.status} ${data.error_description ?? ''}`;
    throw new Error(t(`${backend} の client_credentials に失敗しました: ${detail}`, `client_credentials for ${backend} failed: ${detail}`));
  }
  cached = { token: data.access_token, renewAt: now() + Math.max(1, data.expires_in - 15) };
  return cached.token;
}

function adminToken() {
  if (cached && cached.renewAt > now()) return cached.token;
  return pending ??= login().finally(() => { pending = undefined; });
}

async function change(token: string, method: 'POST' | 'PUT' | 'DELETE', path: string, resourceType: string | null, label: string, body?: unknown, created?: unknown) {
  const representation = JSON.stringify(body);
  if (resourceType) {
    adminEvents.unshift({
      id: crypto.randomUUID(), time: Date.now(), realmId: config.realm,
      operationType: method === 'PUT' ? 'UPDATE' : method === 'DELETE' ? 'DELETE' : created ? 'CREATE' : 'ACTION',
      resourceType, resourcePath: path.slice(1), representation,
      authDetails: { clientId: backend, userId: users[`service-account-${backend}`].id, ipAddress: '127.0.0.1', realmId: config.realm },
    });
    if (adminEvents.length > 500) adminEvents.pop();
  }
  await addTrace({
    from: 'playground-admin', to: 'keycloak', kind: 'http', label,
    request: {
      method, url: `${config.keycloakUrl}/admin/realms/${config.realm}${path}`,
      headers: { authorization: `Bearer ${token}`, ...(body !== undefined && { 'content-type': 'application/json' }) }, body: representation,
    },
    response: created
      ? { status: 201, statusText: 'Created', headers: { 'content-type': 'application/json' }, body: JSON.stringify(created) }
      : { status: 204, statusText: 'No Content', headers: {}, body: '' },
  });
}

function clientById(clientId: string) {
  const client = clients[clientId];
  if (!client) throw new Error(t(`client ${clientId} が見つかりません`, `client ${clientId} not found`));
  return client;
}

function userByName(username: string) {
  const user = users[username];
  if (!user) throw new Error(t(`user ${username} が見つかりません`, `user ${username} not found`));
  return user;
}

function evaluate(query: URLSearchParams) {
  const client = clientById(query.get('clientId') ?? 'spa');
  const { id, username } = userByName(query.get('username') ?? 'alice');
  const scope = query.get('scope') ?? 'openid';
  return {
    client: { id: client.id, clientId: client.clientId, publicClient: client.publicClient, fullScopeAllowed: client.fullScopeAllowed, consentRequired: client.consentRequired },
    user: { id, username }, scope, defaultScopes: client.defaultClientScopes, optionalScopes: client.optionalClientScopes,
    ...claims({ client, username, scope, sid: crypto.randomUUID() }),
    mappers: effectiveMappers(client, scope),
  };
}

const flags = ['standardFlowEnabled', 'implicitFlowEnabled', 'directAccessGrantsEnabled', 'serviceAccountsEnabled', 'consentRequired'] as const;
const attrs = ['oauth2.device.authorization.grant.enabled', 'standard.token.exchange.enabled', 'pkce.code.challenge.method'] as const;
type ClientPatch = { flags?: Record<string, boolean>; attributes?: Record<string, string> };

function defaults(clientId: string) {
  const original = originals[clientId];
  return {
    flags: Object.fromEntries(flags.map((key) => [key, original[key]])),
    attributes: Object.fromEntries(attrs.map((key) => [key, original.attributes[key] ?? (key === 'pkce.code.challenge.method' ? '' : 'false')])),
  };
}

function details(client: Client) {
  const account = client.serviceAccountsEnabled && users[`service-account-${client.clientId}`];
  return {
    client: { ...client, attributes: { ...client.attributes } },
    defaultScopes: client.defaultClientScopes, optionalScopes: client.optionalClientScopes,
    serviceAccount: account ? { username: account.username, realmRoles: account.realmRoles, clientRoles: account.clientRoles } : null,
    original: defaults(client.clientId),
  };
}

function setServiceAccount(client: Client) {
  const initial = originals[client.clientId].defaultClientScopes;
  if (!client.serviceAccountsEnabled) {
    client.defaultClientScopes = initial.filter((s) => s !== 'service_account');
    return;
  }
  client.defaultClientScopes = initial.includes('service_account') ? initial : [...initial, 'service_account'];
  // The switch can be enabled even on a public client. It still cannot
  // authenticate for client_credentials, regardless of the service user.
  const username = `service-account-${client.clientId}`;
  users[username] ??= {
    id: crypto.randomUUID(), username, serviceAccountClientId: client.clientId,
    realmRoles: [], clientRoles: {}, groups: [],
  };
}

async function updateClient(token: string, client: Client, body: ClientPatch, reset: boolean) {
  const { clientId } = client;
  const patch: Record<string, unknown> = { clientId };
  const attributes: Record<string, string> = {};
  const changed: string[] = [];
  for (const key of flags) {
    const value = body.flags?.[key];
    if (typeof value !== 'boolean') continue;
    patch[key] = value;
    changed.push(`${key}=${value}`);
    if (client[key] === value) continue;
    client[key] = value;
    if (key === 'serviceAccountsEnabled') setServiceAccount(client);
  }
  for (const key of attrs) {
    const value = body.attributes?.[key];
    if (typeof value !== 'string') continue;
    attributes[key] = value;
    changed.push(`${key}=${value || '""'}`);
    if (!value || (reset && !(key in originals[clientId].attributes))) delete client.attributes[key];
    else client.attributes[key] = value;
  }
  if (Object.keys(attributes).length) patch.attributes = attributes;
  const label = reset
    ? t('クライアント設定をレルム定義の値に戻す', 'Reset client settings to the realm file values')
    : t('クライアント設定を変更', 'Change client settings');
  await change(token, 'PUT', `/clients/${client.id}`, 'CLIENT', `${label}: ${clientId} (${changed.join(', ')})`, patch);
  return details(client);
}

async function updateRealm(token: string, body: Record<string, unknown>) {
  const patch: Record<string, unknown> = {};
  for (const key of Object.keys(settings)) {
    const value = body[key];
    if (value === undefined) continue;
    const valid = key === 'revokeRefreshToken'
      ? typeof value === 'boolean'
      : typeof value === 'number' && Number.isSafeInteger(value) && value >= (key === 'refreshTokenMaxReuse' ? 0 : 1);
    if (!valid) throw new Error(t(`${key} の値が無効です`, `Invalid value for ${key}`));
    patch[key] = value;
  }
  Object.assign(settings, patch);
  const keys = Object.keys(patch).join(', ');
  await change(token, 'PUT', '', 'REALM', t(`レルム設定を変更 (${keys})`, `Change realm settings (${keys})`), patch);
  return { ...settings };
}

const adminPermissionsClientId = crypto.randomUUID();
const authz = `/clients/${adminPermissionsClientId}/authz/resource-server`;
type Rule = { id: string; name: string; type: string };
let rules: { policy: Rule; permission: Rule } | undefined;

function delegationState() {
  return {
    adminPermissionsEnabled: delegation.enabled,
    adminPermissionsClientId: delegation.enabled ? adminPermissionsClientId : null,
    policy: rules?.policy ?? null, permission: rules?.permission ?? null,
  };
}

async function grantDelegation(token: string) {
  if (!delegation.enabled) {
    delegation.enabled = true;
    await change(token, 'PUT', '', 'REALM', t('FGAP v2 (Admin Permissions) をレルムで有効化', 'Enable FGAP v2 (Admin Permissions) on the realm'), { adminPermissionsEnabled: true });
  }
  if (!rules) {
    const policy = { id: crypto.randomUUID(), name: 'actor: ai-agent (playground)', type: 'client' };
    const permission = { id: crypto.randomUUID(), name: 'ai-agent may delegate for all users (playground)', type: 'scope' };
    rules = { policy, permission };
    const policyBody = {
      name: policy.name, clients: [clients['ai-agent'].id], logic: 'POSITIVE',
      description: t('ai-agent クライアントのサービスアカウントを委任のアクターとして許可する', 'Allow the ai-agent service account to act as the delegation actor'),
    };
    await change(token, 'POST', `${authz}/policy/client`, 'AUTHORIZATION_POLICY',
      t('ポリシー作成: 「アクターは ai-agent クライアント」', 'Create policy: "the actor is the ai-agent client"'), policyBody, { ...policyBody, ...policy });
    const permissionBody = {
      name: permission.name, resourceType: 'Users', scopes: ['delegate'], policies: [policy.id], decisionStrategy: 'UNANIMOUS',
      description: t('ai-agent はすべてのユーザーの代理として行動できる', 'ai-agent may act on behalf of all users'),
    };
    await change(token, 'POST', `${authz}/permission/scope`, 'AUTHORIZATION_PERMISSION',
      t('権限作成: 全ユーザーに対する delegate スコープを上記ポリシーに許可', 'Create permission: grant the delegate scope on all users to that policy'), permissionBody, { ...permissionBody, ...permission });
    delegation.granted = true;
  }
  return delegationState();
}

async function revokeDelegation(token: string) {
  if (rules) {
    const { policy, permission } = rules;
    rules = undefined;
    delegation.granted = false;
    await change(token, 'DELETE', `${authz}/policy/${permission.id}`, 'AUTHORIZATION_PERMISSION', t('権限を削除: ai-agent の delegate 権限', "Delete permission: ai-agent's delegate permission"));
    await change(token, 'DELETE', `${authz}/policy/${policy.id}`, 'AUTHORIZATION_POLICY', t('ポリシーを削除: アクター = ai-agent', 'Delete policy: actor = ai-agent'));
  }
  return delegationState();
}

function listSessions() {
  const people = new Map<string, { id: string; username: string; sessions: Session[]; offlineSessions: Session[] }>();
  for (const { id, username, serviceAccountClientId } of Object.values(users)) {
    if (!serviceAccountClientId) people.set(username, { id, username, sessions: [], offlineSessions: [] });
  }
  for (const sid of sessions.keys()) {
    const session = getSession(sid);
    if (!session) continue;
    const person = people.get(session.username);
    if (!person) continue;
    const list = session.offline ? person.offlineSessions : person.sessions;
    list.push({ ...session, clients: { ...session.clients } });
  }
  return { users: Array.from(people.values(), (person) => ({
    ...person,
    consents: (consents.get(person.username) ?? []).map((c) => ({
      ...c,
      additionalGrants: person.offlineSessions.some((s) => s.clients[clients[c.clientId].id]) ? [{ client: c.clientId, key: 'Offline Token' }] : [],
    })),
  })) };
}

async function revokeConsent(token: string, user: User, client: Client) {
  const { username } = user;
  const { clientId } = client;
  const grants = consents.get(username);
  const index = grants?.findIndex((c) => c.clientId === clientId) ?? -1;
  if (!grants || index === -1) throw new Error(t(`${clientId} への同意が見つかりません`, `No consent found for ${clientId}`));
  grants.splice(index, 1);
  if (!grants.length) consents.delete(username);
  for (const s of sessions.values()) {
    if (s.username !== username || !s.clients[client.id]) continue;
    delete s.clients[client.id];
    if (s.offline && !Object.keys(s.clients).length) sessions.delete(s.id);
  }
  record('REVOKE_GRANT', clientId, username);
  await change(token, 'DELETE', `/users/${user.id}/consents/${encodeURIComponent(clientId)}`, 'USER_CONSENT',
    t(`${username} の ${clientId} への同意を取り消し`, `Revoke ${username}'s consent for ${clientId}`));
  return { revoked: clientId };
}

export async function admin(path: string, method: string, body: unknown = {}): Promise<unknown> {
  const { pathname, searchParams } = new URL(path, config.playgroundUrl);
  const route = `${method} ${pathname}`;
  const token = await adminToken();
  switch (route) {
    case 'GET /events': return events.slice(0, Number(searchParams.get('max') ?? 200));
    case 'GET /admin-events': return adminEvents.slice(0, Number(searchParams.get('max') ?? 100));
    case 'DELETE /events':
    case 'DELETE /admin-events': {
      const audit = pathname === '/admin-events';
      (audit ? adminEvents : events).length = 0;
      await change(token, 'DELETE', pathname, null, audit ? t('管理イベントを削除', 'Delete admin events') : t('イベントを削除', 'Delete events'));
      return { cleared: true };
    }
    case 'GET /sessions': return listSessions();
    case 'GET /clients': return Object.values(clients).map(({ id, clientId, name }) => ({ id, clientId, name }));
    case 'GET /client-scopes': return clientScopes;
    case 'GET /evaluate': return evaluate(searchParams);
    case 'GET /delegation': return delegationState();
    case 'POST /delegation': return grantDelegation(token);
    case 'DELETE /delegation': return revokeDelegation(token);
    case 'GET /realm-settings': return { ...settings };
    case 'PUT /realm-settings': return updateRealm(token, body as Record<string, unknown>);
  }

  const clientPath = pathname.match(/^\/clients\/([^/]+)(\/reset)?$/);
  if (clientPath) {
    const client = clientById(decodeURIComponent(clientPath[1]));
    if (!clientPath[2] && method === 'GET') return details(client);
    if (!clientPath[2] && method === 'PUT') return updateClient(token, client, body as ClientPatch, false);
    if (clientPath[2] && method === 'POST') return updateClient(token, client, defaults(client.clientId), true);
  }
  const remove = route.match(/^DELETE \/sessions\/([^/]+)$/);
  if (remove) {
    const sid = decodeURIComponent(remove[1]);
    const session = getSession(sid);
    if (!session || session.offline) throw new Error(t('セッションが見つかりません', 'Session not found'));
    await change(token, 'DELETE', `/sessions/${encodeURIComponent(sid)}`, 'USER_SESSION', t('セッションを削除 (管理者によるログアウト)', 'Delete session (admin logout)'));
    await endSession(sid);
    return { deleted: sid };
  }
  const logout = route.match(/^POST \/users\/([^/]+)\/logout$/);
  if (logout) {
    const { username, id } = userByName(decodeURIComponent(logout[1]));
    await change(token, 'POST', `/users/${id}/logout`, 'USER', t(`${username} の全セッションをログアウト`, `Log out all sessions of ${username}`));
    const ending: Promise<void>[] = [];
    for (const s of sessions.values()) if (s.username === username && !s.offline) ending.push(endSession(s.id));
    await Promise.all(ending);
    return { loggedOut: username };
  }
  const revoke = route.match(/^DELETE \/users\/([^/]+)\/consents\/([^/]+)$/);
  if (revoke) return revokeConsent(token, userByName(decodeURIComponent(revoke[1])), clientById(decodeURIComponent(revoke[2])));
  throw new Error(t(`不明な管理 API: ${route}`, `Unknown admin route: ${route}`));
}
