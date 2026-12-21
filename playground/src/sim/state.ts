import realm from '../../../keycloak/import/playground-realm.json';
import { config } from '../lib/config';
import { t } from '../lib/i18n';
import { addTrace } from '../lib/trace';
import { sign } from './keys';

export const seed = realm;
export type Client = {
  id: string; clientId: string; name?: string; secret?: string; publicClient: boolean; enabled: boolean;
  standardFlowEnabled: boolean; implicitFlowEnabled: boolean; directAccessGrantsEnabled: boolean;
  serviceAccountsEnabled: boolean; consentRequired: boolean; fullScopeAllowed: boolean;
  defaultClientScopes: string[]; optionalClientScopes: string[]; redirectUris: string[]; webOrigins: string[];
  attributes: Record<string, string>; protocol: string;
};
export type User = {
  id: string; username: string; email?: string; emailVerified?: boolean; firstName?: string; lastName?: string;
  realmRoles: string[]; clientRoles: Record<string, string[]>; groups: string[]; serviceAccountClientId?: string;
};
export type Session = {
  id: string; username: string; userId: string; ipAddress: string; start: number; lastAccess: number;
  clients: Record<string, string>; offline: boolean;
};
export type Consent = { clientId: string; grantedClientScopes: string[]; createdDate: number; lastUpdatedDate: number };
export type RequestData = { url: URL; method: string; headers: Headers; params: URLSearchParams; runId?: string };
export type Reply = { status: number; body?: unknown; headers?: Record<string, string> };
export const ok = (body: unknown): Reply => ({ status: 200, body });
export const fail = (error: string, description: string, status = 400): Reply => ({ status, body: { error, error_description: description } });
export const now = () => Math.floor(Date.now() / 1000);

// The simulator is loaded only by the Pages entry. Each tab owns one realm and one signing key.
const demoUrl = (url: string) => url.replace(/^http:\/\/(localhost|playground):3000/, config.playgroundUrl);
export const originals: Record<string, Client> = Object.create(null);
for (const c of seed.clients) {
  originals[c.clientId] = {
    ...c, id: crypto.randomUUID(), publicClient: c.publicClient ?? false,
    standardFlowEnabled: c.standardFlowEnabled ?? true, implicitFlowEnabled: c.implicitFlowEnabled ?? false,
    directAccessGrantsEnabled: c.directAccessGrantsEnabled ?? false, serviceAccountsEnabled: c.serviceAccountsEnabled ?? false,
    consentRequired: c.consentRequired ?? false, fullScopeAllowed: c.fullScopeAllowed ?? false,
    defaultClientScopes: c.defaultClientScopes ?? [], optionalClientScopes: c.optionalClientScopes ?? [],
    redirectUris: (c.redirectUris ?? []).map(demoUrl), webOrigins: c.webOrigins ?? [],
    attributes: Object.fromEntries(Object.entries(c.attributes ?? {}).map(([k, v]) => [k, demoUrl(v)])),
  };
}
export const clients: Record<string, Client> = Object.assign(Object.create(null), structuredClone(originals));
export const users: Record<string, User> = Object.create(null);
for (const u of seed.users) {
  // The JSON union includes absent role keys as optional undefined properties.
  const clientRoles: User['clientRoles'] = {};
  for (const [resource, roles] of Object.entries(u.clientRoles ?? {})) {
    if (roles) clientRoles[resource] = roles;
  }
  users[u.username] = { ...u, id: crypto.randomUUID(), realmRoles: u.realmRoles ?? [], groups: u.groups ?? [], clientRoles };
}
export const settings = {
  accessTokenLifespan: 300, ssoSessionIdleTimeout: 1800, ssoSessionMaxLifespan: 36000,
  offlineSessionIdleTimeout: 2592000, revokeRefreshToken: false, refreshTokenMaxReuse: 0,
};
export const delegation = { enabled: false, granted: false };
export const sessions = new Map<string, Session>();
export const consents = new Map<string, Consent[]>();
export const events: Record<string, unknown>[] = [];
export const adminEvents: Record<string, unknown>[] = [];
let browserSession: string | undefined;

export function record(type: string, clientId: string, username?: string, details: Record<string, string> = {}, error?: string, sessionId?: string) {
  events.unshift({ id: crypto.randomUUID(), time: Date.now(), type, realmId: config.realm, clientId, userId: username && users[username]?.id,
    sessionId, ipAddress: '127.0.0.1', details: username ? { username, ...details } : details, error });
  if (events.length > 500) events.pop();
}

export function getSession(sid: string): Session | undefined {
  const s = sessions.get(sid);
  if (!s) return;
  const ms = Date.now();
  const idle = s.offline ? settings.offlineSessionIdleTimeout : settings.ssoSessionIdleTimeout;
  if (ms - s.lastAccess >= idle * 1000 || (!s.offline && ms - s.start >= settings.ssoSessionMaxLifespan * 1000)) {
    sessions.delete(sid);
    return;
  }
  return s;
}

export function currentSSO() {
  return browserSession ? getSession(browserSession) : undefined;
}

export function sessionFor(username: string, clientId: string, opts: { sso?: boolean; offline?: boolean; sid?: string } = {}): Session {
  const previous = opts.sid ? getSession(opts.sid) : opts.sso ? currentSSO() : undefined;
  const ms = Date.now();
  const session: Session = previous && previous.username === username && previous.offline === !!opts.offline ? previous : {
    id: crypto.randomUUID(), username, userId: users[username]?.id ?? username, ipAddress: '127.0.0.1', start: ms, lastAccess: ms,
    clients: {}, offline: !!opts.offline,
  };
  session.clients[clients[clientId].id] = clientId;
  session.lastAccess = ms;
  sessions.set(session.id, session);
  if (session.offline) {
    const list = consents.get(username) ?? [];
    const consent = list.find((item) => item.clientId === clientId);
    if (!consent) list.push({ clientId, grantedClientScopes: ['offline_access'], createdDate: ms, lastUpdatedDate: ms });
    else if (!consent.grantedClientScopes.includes('offline_access')) {
      consent.grantedClientScopes.push('offline_access');
      consent.lastUpdatedDate = ms;
    }
    consents.set(username, list);
  }
  if (opts.sso) browserSession = session.id;
  return session;
}

export async function endSession(sid: string) {
  const s = getSession(sid);
  if (!s) return;
  sessions.delete(sid);
  if (browserSession === sid) browserSession = undefined;
  for (const clientId of Object.values(s.clients)) {
    record('LOGOUT', clientId, s.username, {}, undefined, sid);
    const url = clients[clientId].attributes['backchannel.logout.url'];
    if (!url || s.offline) continue;
    const logout_token = await sign({ iss: config.issuer, sub: s.userId, typ: 'Logout', sid, aud: clientId, iat: now(), jti: crypto.randomUUID(),
      events: { 'http://schemas.openid.net/event/backchannel-logout': {} } });
    await addTrace({ from: 'keycloak', to: clientId, kind: 'incoming', label: t('バックチャネルログアウト通知 (logout_token)', 'Back-channel logout notification (logout_token)'),
      request: { method: 'POST', url, headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ logout_token }).toString() },
      response: { status: 200, statusText: 'OK', headers: {}, body: '' } });
  }
}
