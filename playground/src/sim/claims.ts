import { config } from '../lib/config';
import { clientScopes } from './client-scopes';
import { clients, delegation, fail, now, seed, sessions, settings, users, type Client, type Reply, type User } from './state';

export type Grant = {
  client: Client;
  username: string;
  scope: string;
  sid?: string;
  nonce?: string;
  acr?: string;
  jkt?: string;
  service?: boolean;
  audiences?: string[];
  act?: Record<string, unknown>;
  refresh?: boolean;
  id?: boolean;
  maxExp?: number;
  subjectJti?: string;
  downscope?: boolean;
};

const hidden = new Set(clientScopes.filter((s) => s.attributes['include.in.token.scope'] === 'false').map((s) => s.name));
const delegationScope = 'delegation:client:ai-agent';
const roleMappings: Record<string, { clientScope?: string; client?: string; roles: string[] }[]> = seed.clientScopeMappings;
const scopedRoles = Object.entries(roleMappings).flatMap(([resource, mappings]) =>
  mappings.flatMap((m) => m.clientScope ? [{ resource, scope: m.clientScope, roles: m.roles }] : []),
);

function assigned(client: Client, name: string) {
  const scope = name.startsWith('delegation:client:') ? 'delegation:client' : name;
  return scope === 'openid' || client.defaultClientScopes.includes(scope) || client.optionalClientScopes.includes(scope);
}

export function validateScope(client: Client, scope: string): Reply | undefined {
  if (scope.split(' ').some((name) => name && !assigned(client, name))) return fail('invalid_scope', `Invalid scopes: ${scope}`);
}

// Evaluate ignores unassigned scopes. Authorization and direct grants reject them before calling this.
function effectiveScopes(g: Grant, user: User) {
  const requested = g.scope.split(' ');
  const scopes = new Set<string>();
  if (requested.includes('openid')) scopes.add('openid');
  for (const name of g.client.defaultClientScopes) {
    if (!g.downscope || hidden.has(name) || requested.includes(name)) scopes.add(name);
  }
  for (const name of requested) {
    if (!name || !assigned(g.client, name)) continue;
    if (name.startsWith('delegation:client') && !(name === delegationScope && delegation.enabled && delegation.granted && clients['ai-agent'].serviceAccountsEnabled)) continue;
    scopes.add(name);
  }
  // A role-restricted scope contributes *nothing* (not even its audience mapper) without a matching role.
  for (const { scope, resource, roles } of scopedRoles) {
    if (scopes.has(scope) && !user.clientRoles[resource]?.some((role) => roles.includes(role))) scopes.delete(scope);
  }
  return scopes;
}

export function userClaims(user: User, scopes: Set<string>): Record<string, unknown> {
  const info: Record<string, unknown> = { sub: user.id };
  if (scopes.has('profile')) {
    info.preferred_username = user.username;
    if (user.firstName) info.given_name = user.firstName;
    if (user.lastName) info.family_name = user.lastName;
    if (user.firstName || user.lastName) info.name = [user.firstName, user.lastName].filter(Boolean).join(' ');
  }
  if (scopes.has('email') && user.email) {
    info.email = user.email;
    info.email_verified = !!user.emailVerified;
  }
  if (scopes.has('groups')) info.groups = user.groups.map((group) => group.split('/').at(-1));
  if (user.serviceAccountClientId) {
    info.client_id = user.serviceAccountClientId;
    info.clientHost = 'localhost';
    info.clientAddress = '127.0.0.1';
  }
  return info;
}

function permissions(g: Grant, user: User, scopes: Set<string>, access: Record<string, unknown>) {
  const { client, audiences } = g;
  const aud = new Set<string>();
  for (const scope of seed.clientScopes) {
    if (!scopes.has(scope.name)) continue;
    for (const mapper of scope.protocolMappers) {
      if (mapper.protocolMapper !== 'oidc-audience-mapper' || !('included.client.audience' in mapper.config)) continue;
      const resource = mapper.config['included.client.audience'];
      if (resource && (!audiences?.length || audiences.includes(resource))) aud.add(resource);
    }
  }
  if (scopes.has('roles')) {
    const mapped = seed.scopeMappings.find((m) => m.client === client.clientId);
    const realm = user.realmRoles.filter((role) => client.fullScopeAllowed || mapped?.roles.includes(role));
    if (scopes.has('offline_access') && !realm.includes('offline_access')) realm.push('offline_access');
    if (realm.length) access.realm_access = { roles: realm };
    const resources: Record<string, { roles: string[] }> = {};
    for (const [resource, assignedRoles] of Object.entries(user.clientRoles)) {
      if (audiences?.length && !audiences.includes(resource)) continue;
      const own = resource === client.clientId;
      const roles = own || client.fullScopeAllowed ? assignedRoles : assignedRoles.filter((role) =>
        roleMappings[resource]?.some((m) => (m.client === client.clientId || (m.clientScope && scopes.has(m.clientScope))) && m.roles.includes(role)),
      );
      if (!roles.length) continue;
      resources[resource] = { roles };
      if (!own) aud.add(resource);
    }
    if (Object.keys(resources).length) access.resource_access = resources;
  }
  if (scopes.has(delegationScope)) {
    access.may_act = { sub: users['service-account-ai-agent'].id, client_id: 'ai-agent' };
    aud.add('ai-agent');
  }
  if (g.act) access.act = g.act;
  if (aud.size) access.aud = aud.size === 1 ? aud.values().next().value : [...aud];
}

/** The same protocol mappers drive Admin Evaluate and signed tokens. No session is created for a preview. */
export function claims(g: Grant) {
  const { client, sid } = g;
  const user = users[g.username];
  const scopes = effectiveScopes(g, user);
  const userinfo = userClaims(user, scopes);
  const iat = now();
  const start = sid && sessions.get(sid)?.start;
  const common = {
    iss: config.issuer, azp: client.clientId, iat, exp: Math.min(iat + settings.accessTokenLifespan, g.maxExp ?? Infinity),
    ...(sid && { sid }),
    ...(scopes.has('basic') && { auth_time: start ? Math.floor(start / 1000) : iat }),
    ...(scopes.has('acr') && { acr: g.acr ?? '1' }),
    ...userinfo,
  };
  const accessToken: Record<string, unknown> = {
    ...common, jti: crypto.randomUUID(), typ: g.jkt ? 'DPoP' : 'Bearer',
    scope: [...scopes].filter((s) => !hidden.has(s)).join(' '),
  };
  if (g.jkt) accessToken.cnf = { jkt: g.jkt };
  if (scopes.has('web-origins') && client.webOrigins.length) {
    accessToken['allowed-origins'] = client.webOrigins.flatMap((origin) => origin === '+' ? client.redirectUris.map((uri) => new URL(uri).origin) : [origin]);
  }
  permissions(g, user, scopes, accessToken);
  const idToken: Record<string, unknown> = { ...common, jti: crypto.randomUUID(), typ: 'ID', aud: client.clientId };
  if (g.nonce) idToken.nonce = g.nonce;
  return { accessToken, idToken, userinfo };
}
