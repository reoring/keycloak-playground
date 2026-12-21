import { seed, type Client } from './state';

// Keycloak creates the built-in OIDC scopes on import. The realm file only
// contains the additional scopes (and their actual protocol mapper configs).
type Mapper = { name: string; protocol: string; protocolMapper: string; config: Record<string, string> };

function mapper(name: string, protocolMapper: string, claim: string, id = true, userinfo = true): Mapper {
  return {
    name,
    protocol: 'openid-connect',
    protocolMapper,
    config: {
      'claim.name': claim,
      'access.token.claim': 'true',
      'id.token.claim': String(id),
      'userinfo.token.claim': String(userinfo),
      'introspection.token.claim': 'true',
    },
  };
}

function builtin(name: string, include: boolean, protocolMappers: Mapper[] = []) {
  return { name, protocol: 'openid-connect', attributes: { 'include.in.token.scope': String(include) }, protocolMappers };
}

const property = 'oidc-usermodel-property-mapper';
const attribute = 'oidc-usermodel-attribute-mapper';
const note = 'oidc-usersessionmodel-note-mapper';

export const clientScopes = [
  ...seed.clientScopes,
  builtin('basic', false, [mapper('sub', 'oidc-sub-mapper', 'sub'), mapper('auth_time', note, 'auth_time', true, false)]),
  builtin('acr', false, [mapper('acr loa level', 'oidc-acr-mapper', 'acr', true, false)]),
  builtin('web-origins', false, [mapper('allowed web origins', 'oidc-allowed-origins-mapper', 'allowed-origins', false, false)]),
  builtin('profile', true, [
    mapper('username', property, 'preferred_username'),
    mapper('full name', 'oidc-full-name-mapper', 'name'),
    mapper('given name', property, 'given_name'),
    mapper('family name', property, 'family_name'),
    ...['middle_name', 'nickname', 'profile', 'picture', 'website', 'gender', 'birthdate', 'zoneinfo', 'locale', 'updated_at'].map((name) =>
      mapper(name.replace('_', ' '), attribute, name),
    ),
  ]),
  builtin('email', true, [mapper('email', property, 'email'), mapper('email verified', property, 'email_verified')]),
  builtin('roles', false, [
    mapper('realm roles', 'oidc-usermodel-realm-role-mapper', 'realm_access.roles', false, false),
    mapper('client roles', 'oidc-usermodel-client-role-mapper', 'resource_access.${client_id}.roles', false, false),
    mapper('audience resolve', 'oidc-audience-resolve-mapper', 'aud', false, false),
  ]),
  builtin('offline_access', true),
  builtin('address', true, [mapper('address', 'oidc-address-mapper', 'address')]),
  builtin('phone', true, [mapper('phone number', attribute, 'phone_number'), mapper('phone number verified', attribute, 'phone_number_verified')]),
  builtin('service_account', false, [
    mapper('Client ID', note, 'client_id', false, false),
    mapper('Client Host', note, 'clientHost', false, false),
    mapper('Client IP Address', note, 'clientAddress', false, false),
  ]),
  builtin('kc-admin-api', true),
  builtin('delegation:client', true, [mapper('may_act', 'oidc-may-act-mapper', 'may_act', false, false)]),
];

// Unlike the token examples, the Evaluate mappers endpoint has no userId:
// even a scope dropped for missing roles must still show its audience mapper.
export function effectiveMappers(client: Client, scope: string) {
  const requested = scope.split(/\s+/).map((s) => (s.startsWith('delegation:client:') ? 'delegation:client' : s));
  return clientScopes.flatMap(({ name, protocolMappers }) => {
    if (!client.defaultClientScopes.includes(name) && !(client.optionalClientScopes.includes(name) && requested.includes(name))) return [];
    return protocolMappers.map((m) => ({ mapperName: m.name, containerName: name, containerType: 'client-scope', protocolMapper: m.protocolMapper }));
  });
}
