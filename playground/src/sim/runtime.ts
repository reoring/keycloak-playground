import { config, endpoints } from '../lib/config';
import { GRANT } from '../lib/realm';
import type { Message } from '../lib/simulation';
import { addTrace, type TraceEntry } from '../lib/trace';
import { authEndpoint } from './authorize';
import { jwks } from './keys';
import { resource } from './services';
import { clients, fail, ok, type Reply, type RequestData } from './state';
import { tokenEndpoint } from './tokens';

const ep = endpoints();
const oidc = `${config.issuer}/protocol/openid-connect`;
const statusText: Record<number, string> = {
  200: 'OK', 201: 'Created', 204: 'No Content', 302: 'Found', 303: 'See Other',
  400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 405: 'Method Not Allowed',
  500: 'Internal Server Error', 502: 'Bad Gateway', 503: 'Service Unavailable',
};

function discovery() {
  return {
    issuer: config.issuer, authorization_endpoint: ep.auth, token_endpoint: ep.token, userinfo_endpoint: ep.userinfo,
    introspection_endpoint: ep.introspect, revocation_endpoint: ep.revoke, end_session_endpoint: ep.logout,
    device_authorization_endpoint: ep.device, pushed_authorization_request_endpoint: ep.par, jwks_uri: ep.certs,
    grant_types_supported: Object.values(GRANT), response_types_supported: ['code', 'token', 'id_token', 'id_token token'],
    code_challenge_methods_supported: ['plain', 'S256'], subject_types_supported: ['public'],
    scopes_supported: [...new Set(['openid', ...Object.values(clients).flatMap(c => [...c.defaultClientScopes, ...c.optionalClientScopes])])],
    token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post', 'none'],
    id_token_signing_alg_values_supported: ['RS256'], dpop_signing_alg_values_supported: ['ES256'],
    backchannel_logout_supported: true, backchannel_logout_session_supported: true, authorization_response_iss_parameter_supported: true,
  };
}

async function route(req: RequestData): Promise<Reply> {
  const target = req.url.origin + req.url.pathname;
  const get = req.method === 'GET';
  if (target.startsWith(config.playgroundUrl + '/mock/')) return resource(req);
  if (target === ep.discovery && get) return ok(discovery());
  if (target === ep.certs && get) return ok(await jwks());
  if (target === ep.logout) return authEndpoint(req);
  if (target === ep.auth || target === ep.par || target === ep.device) {
    if (get === (target === ep.auth)) return authEndpoint(req);
  } else if (target === ep.userinfo || (!get && [ep.token, ep.introspect, ep.revoke].includes(target))) {
    return tokenEndpoint(req);
  } else if (!target.startsWith(oidc + '/') || !Object.values(ep).includes(target)) {
    return fail('not_found', 'No such endpoint in the simulator', 404);
  }
  return fail('invalid_request', 'Method not allowed', 405);
}

async function exchangeMessage(message: Message): Promise<{ reply: Reply; entry: TraceEntry }> {
  const { from, to, label, runId, ...request } = message;
  const ts = performance.timeOrigin + performance.now();
  const method = request.method.toUpperCase();
  const url = new URL(request.url, request.url.startsWith('/mock/') ? config.playgroundUrl : config.keycloakUrl);
  const lane = url.origin === config.playgroundUrl ? url.pathname.split('/')[2] : 'keycloak';
  const reply = await route({ url, method, headers: new Headers(request.headers), runId,
    params: method === 'GET' ? url.searchParams : new URLSearchParams(request.body) });
  const { body, status } = reply;
  const headers = new Headers(reply.headers);
  if (body !== undefined && !headers.has('content-type')) headers.set('content-type', typeof body === 'string' ? 'text/html; charset=utf-8' : 'application/json');
  const entry = await addTrace({ from, to: to ?? lane, ts, runId, label, request, kind: 'http',
    durationMs: performance.timeOrigin + performance.now() - ts,
    response: { status, statusText: statusText[status] ?? '', headers: Object.fromEntries(headers),
      body: typeof body === 'string' ? body : JSON.stringify(body) ?? '' } });
  return { reply, entry };
}

export async function dispatch(message: Message) {
  return (await exchangeMessage(message)).reply;
}

export async function send(message: Message) {
  return (await exchangeMessage(message)).entry;
}
