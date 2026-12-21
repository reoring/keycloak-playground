import { config } from '../lib/config';
import { audOf } from '../lib/jwt';
import { GRANT } from '../lib/realm';
import { redeem } from './authorize';
import { userClaims, validateScope, type Grant } from './claims';
import { checkProof } from './dpop';
import { exchange } from './services';
import { clients, fail, ok, record, sessionFor, users, type Client, type Reply, type RequestData } from './state';
import { inspect, issue, refreshGrant, revoke } from './token-life';

export { claims, validateScope, type Grant } from './claims';
export { active, issue } from './token-life';

function credentials({ headers, params }: RequestData) {
  const id = params.get('client_id');
  const header = headers.get('authorization');
  if (!header) return { id, secret: params.get('client_secret') };
  const basic = /^Basic\s+(\S+)$/i.exec(header);
  if (!basic || params.has('client_secret')) return null;
  try {
    const decoded = atob(basic[1]);
    const colon = decoded.indexOf(':');
    if (colon < 0) return null;
    const clientId = decodeURIComponent(decoded.slice(0, colon));
    if (id !== null && id !== clientId) return null;
    return { id: clientId, secret: decodeURIComponent(decoded.slice(colon + 1)) };
  } catch (error) {
    if (!(error instanceof URIError || error instanceof DOMException)) throw error;
    return null;
  }
}

export function authenticate(req: RequestData, auth = credentials(req)): Client | Reply {
  const client = auth?.id && clients[auth.id];
  if (!client || !client.enabled || (!client.publicClient && (!client.secret || client.secret !== auth?.secret))) {
    return fail('unauthorized_client', 'Invalid client or Invalid client credentials', 401);
  }
  return client;
}

async function userinfo(req: RequestData): Promise<Reply> {
  const header = req.headers.get('authorization');
  const auth = header?.match(/^(Bearer|DPoP)\s+(\S+)$/i);
  const scheme = auth?.[1].toLowerCase() === 'dpop' ? 'DPoP' : 'Bearer';
  const raw = header ? auth?.[2] : req.method === 'POST' ? req.params.get('access_token') : undefined;
  const token = raw ? await inspect(raw) : undefined;
  const state = token?.state;
  function reject(error?: string, description?: string, status = 401): Reply {
    record('USER_INFO_REQUEST_ERROR', state?.clientId ?? '', state?.username, description ? { reason: description } : {}, error ?? 'invalid_token', state?.sid);
    const challenge = `${scheme} realm="${config.realm}"` + (error ? `, error="${error}", error_description="${description}"` : '');
    return { status, headers: { 'www-authenticate': challenge } };
  }
  if (!raw) return reject();
  if (!token || !state || token.payload.typ !== scheme || state.revoked) return reject('invalid_token', 'Token verification failed');
  if (token.inactive) return reject('invalid_token', 'user_session_not_found');
  const { payload } = token;
  const jkt = (payload.cnf as { jkt?: string } | undefined)?.jkt;
  if (scheme === 'DPoP') {
    const proof = await checkProof(req, raw, jkt);
    if ('error' in proof) {
      const { error, error_description } = proof.error.body as { error: string; error_description: string };
      return { ...reject(error, error_description), body: proof.error.body };
    }
  } else if (jkt) return reject('invalid_token', 'DPoP proof required');
  const scopes = new Set(String(payload.scope).split(' '));
  if (!scopes.has('openid')) return reject('insufficient_scope', 'Missing openid scope', 403);
  record('USER_INFO_REQUEST', state.clientId, state.username, { token_id: String(payload.jti) }, undefined, state.sid);
  return ok(userClaims(users[state.username], scopes));
}

async function inspectOrRevoke(req: RequestData, client: Client, introspect: boolean): Promise<Reply> {
  const { clientId } = client;
  const event = introspect ? 'INTROSPECT_TOKEN' : 'REVOKE_GRANT';
  const raw = req.params.get('token');
  if (!raw || (introspect && client.publicClient)) {
    const reason = !raw ? 'Missing form parameter: token' : 'Client not allowed';
    record(`${event}_ERROR`, clientId, undefined, { reason }, 'invalid_request');
    return fail('invalid_request', reason, !raw ? 400 : 403);
  }
  const token = await inspect(raw);
  const details: Record<string, string> = {};
  if (token) {
    details.token_issued_for = token.state.clientId;
    details.token_id = String(token.payload.jti);
  }
  function log(error?: string, reason?: string) {
    if (reason) details.reason = reason;
    record(error ? `${event}_ERROR` : event, clientId, token?.state.username, details, error, token?.state.sid);
  }
  if (!token || token.inactive) {
    log('invalid_token', 'Invalid token');
    return introspect ? ok({ active: false }) : fail('invalid_token', 'Invalid token', 200);
  }
  const { payload, state } = token;
  const access = payload.typ === 'Bearer' || payload.typ === 'DPoP';
  if (introspect) {
    if (access ? !audOf(payload).includes(clientId) : clientId !== state.clientId) {
      log('invalid_token', 'Client is not in the token audience');
      return ok({ active: false });
    }
    log();
    return ok({ ...payload, client_id: state.clientId, username: state.username, token_type: payload.typ, active: true });
  }
  if (clientId !== state.clientId) {
    log('invalid_request', 'Unmatching clients');
    return fail('invalid_request', 'Unmatching clients');
  }
  if (!access && state.uses === undefined) {
    log('unsupported_token_type', 'Unsupported token type');
    return fail('unsupported_token_type', 'Unsupported token type');
  }
  await revoke(token);
  log();
  return { status: 200 };
}

async function grantFor(req: RequestData, client: Client, grantType: string): Promise<Grant | Reply> {
  if (grantType === GRANT.refreshToken) return refreshGrant(req, client);
  let jkt: string | undefined;
  if (req.headers.has('dpop')) {
    const proof = await checkProof(req);
    if ('error' in proof) return proof.error;
    jkt = proof.jkt;
  }
  if (grantType === GRANT.authorizationCode || grantType === GRANT.deviceCode) {
    const result = await redeem(req, client);
    if ('status' in result) return result;
    return { ...result, client, jkt };
  }
  const { params } = req;
  const scope = params.get('scope') ?? '';
  if (grantType === GRANT.clientCredentials) {
    if (client.publicClient) return fail('unauthorized_client', 'Public client not allowed to retrieve service account', 401);
    if (!client.serviceAccountsEnabled) return fail('unauthorized_client', 'Client not enabled to retrieve service account', 401);
    return validateScope(client, scope) ?? { client, scope, jkt, username: `service-account-${client.clientId}`, service: true };
  }
  if (grantType === GRANT.password) {
    if (!client.directAccessGrantsEnabled) return fail('unauthorized_client', 'Client not allowed for direct access grants');
    if (client.consentRequired) return fail('invalid_client', 'Client requires user consent');
    const scopeError = validateScope(client, scope);
    if (scopeError) return scopeError;
    const login = params.get('username')?.trim().toLowerCase();
    if (!login) return fail('invalid_request', 'Missing parameter: username');
    const user = users[login] ?? Object.values(users).find((u) => u.email === login);
    if (!user || user.serviceAccountClientId || params.get('password') !== user.username) return fail('invalid_grant', 'Invalid user credentials');
    const session = sessionFor(user.username, client.clientId);
    return { client, username: user.username, scope, sid: session.id, jkt };
  }
  return grantType ? fail('unsupported_grant_type', 'Unsupported grant_type') : fail('invalid_request', 'Missing form parameter: grant_type');
}

const grantEvents: Record<string, string> = {
  [GRANT.authorizationCode]: 'CODE_TO_TOKEN', [GRANT.deviceCode]: 'OAUTH2_DEVICE_CODE_TO_TOKEN',
  [GRANT.password]: 'LOGIN', [GRANT.refreshToken]: 'REFRESH_TOKEN', [GRANT.clientCredentials]: 'CLIENT_LOGIN', [GRANT.tokenExchange]: 'TOKEN_EXCHANGE',
};

export async function tokenEndpoint(req: RequestData): Promise<Reply> {
  const { pathname } = req.url;
  if (pathname.endsWith('/userinfo')) return userinfo(req);
  const introspect = pathname.endsWith('/introspect');
  const revocation = pathname.endsWith('/revoke');
  const grantType = req.params.get('grant_type') ?? '';
  const event = introspect ? 'INTROSPECT_TOKEN' : revocation ? 'REVOKE_GRANT' : grantEvents[grantType] ?? 'CLIENT_LOGIN';
  const auth = credentials(req);
  const client = authenticate(req, auth);
  if ('status' in client) {
    record(`${event}_ERROR`, auth?.id ?? '', undefined, { grant_type: grantType }, 'invalid_client_credentials');
    return client;
  }
  if (introspect || revocation) return inspectOrRevoke(req, client, introspect);
  if (grantType === GRANT.tokenExchange) return exchange(req, client);
  const grant = await grantFor(req, client, grantType);
  const details: Record<string, string> = { grant_type: grantType };
  if ('status' in grant) {
    const body = grant.body as { error: string; error_description?: string };
    if (body.error_description) details.reason = body.error_description;
    const error = grantType === GRANT.authorizationCode && body.error === 'invalid_grant' ? 'invalid_code' : body.error;
    record(`${event}_ERROR`, client.clientId, req.params.get('username') ?? undefined, details, error);
    return grant;
  }
  const response = await issue(grant);
  details.scope = String(response.scope);
  record(event, client.clientId, grant.username, details, undefined, grant.sid);
  return ok(response);
}
