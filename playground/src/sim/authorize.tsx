import { config, endpoints } from '../lib/config';
import { getLang, t, type Lang } from '../lib/i18n';
import { randomString, s256 } from '../lib/pkce';
import { GRANT } from '../lib/realm';
import { navigate } from '../lib/router';
import { addTrace } from '../lib/trace';
import { ask } from './auth-dialog';
import { verify } from './keys';
import {
  clients, consents, currentSSO, endSession, fail, getSession, now, ok, record, sessionFor,
  type Client, type Reply, type RequestData,
} from './state';
import { active, authenticate, issue, validateScope } from './tokens';

export { Interaction } from './auth-dialog';

type Login = { username: string; sid: string; scope: string; nonce?: string; acr: string };
type Ticket = { clientId: string; params: URLSearchParams; expires: number };
type Device = Ticket & { userCode: string; interval: number; nextPoll: number; result?: Login | 'denied' };
type Problem = { error: string; error_description: string };
const pushed = new Map<string, Ticket>();
const codes = new Map<string, Ticket & { login: Login }>();
const devices = new Map<string, Device>();
const pkceValue = /^[A-Za-z0-9._~-]{43,128}$/;
const deviceDisabled = 'Client is not allowed to initiate OAuth 2.0 Device Authorization Grant. The flow is disabled for the client.';

// Each registry has a fixed lifetime, so expired tickets are at the front.
function store<T extends Ticket>(registry: Map<string, T>, key: string, ticket: T) {
  const time = now();
  for (const [id, value] of registry) {
    if (value.expires > time) break;
    registry.delete(id);
  }
  registry.set(key, ticket);
}

function pkceError(client: Client, params: URLSearchParams) {
  const required = client.attributes['pkce.code.challenge.method'];
  const method = params.get('code_challenge_method');
  const challenge = params.get('code_challenge');
  if (required && (!method || !challenge)) return 'Missing parameter: code_challenge_method';
  if ((required && required !== method) || (method !== null && method !== 'plain' && method !== 'S256')) return 'Invalid parameter: code_challenge_method';
  if (method && !challenge) return 'Missing parameter: code_challenge';
  if (challenge !== null && !pkceValue.test(challenge)) return 'Invalid parameter: code_challenge';
}

function validate(client: Client, params: URLSearchParams, device: boolean): Reply | undefined {
  if (device) {
    if (client.attributes['oauth2.device.authorization.grant.enabled'] !== 'true') return fail('unauthorized_client', deviceDisabled);
  } else {
    const type = params.get('response_type');
    if (!type) return fail('invalid_request', 'Missing parameter: response_type');
    const types = type.split(' ');
    if (types.some((value) => !['code', 'token', 'id_token'].includes(value)) || new Set(types).size !== types.length) {
      return fail('unsupported_response_type', 'Invalid parameter: response_type');
    }
    const implicit = types.includes('token') || types.includes('id_token');
    if (types.includes('code') && !client.standardFlowEnabled) {
      return fail('unauthorized_client', 'Client is not allowed to initiate browser login with given response_type. Standard flow is disabled for the client.');
    }
    if (implicit && !client.implicitFlowEnabled) {
      return fail('unauthorized_client', 'Client is not allowed to initiate browser login with given response_type. Implicit flow is disabled for the client.');
    }
    if (types.includes('id_token') && !params.get('nonce')) return fail('invalid_request', 'Missing parameter: nonce');
    const mode = params.get('response_mode');
    if (mode && mode !== 'fragment' && (mode !== 'query' || implicit)) return fail('invalid_request', 'Invalid parameter: response_mode');
    const prompt = params.get('prompt')?.split(' ') ?? [];
    if ((prompt.includes('none') && prompt.length > 1) || prompt.some((p) => !['none', 'login', 'consent', 'select_account'].includes(p))) {
      return fail('invalid_request', 'Invalid parameter: prompt');
    }
    if (params.has('max_age') && !/^\d+$/.test(params.get('max_age')!)) return fail('invalid_request', 'Invalid parameter: max_age');
  }
  if (device || params.get('response_type')?.split(' ').includes('code')) {
    const error = pkceError(client, params);
    if (error) return fail('invalid_request', error);
  }
  return validateScope(client, params.get('scope') ?? '');
}

function register(req: RequestData, device: boolean): Reply {
  const event = device ? 'OAUTH2_DEVICE_AUTH' : 'PUSHED_AUTHORIZATION_REQUEST';
  const { params } = req;
  const client = authenticate(req);
  const details = { scope: params.get('scope') ?? '' };
  function reject(reply: Reply) {
    const problem = reply.body as Problem;
    record(`${event}_ERROR`, params.get('client_id') ?? '', undefined, { ...details, reason: problem.error_description }, problem.error);
    return reply;
  }
  if ('status' in client) return reject(client);
  const { clientId } = client;
  // The PAR editor can include client_id in both the authorization and client authentication rows.
  if (params.getAll('client_id').some((id) => id !== clientId)) return reject(fail('invalid_request', 'Invalid parameter: client_id'));
  params.set('client_id', clientId);
  params.delete('client_secret');
  if (!device && !client.redirectUris.includes(params.get('redirect_uri') ?? '')) return reject(fail('invalid_request', 'Invalid parameter: redirect_uri'));
  if (params.has('request_uri')) return reject(fail('invalid_request', 'Invalid parameter: request_uri'));
  const error = validate(client, params, device);
  if (error) return reject(error);
  record(event, clientId, undefined, details);
  if (!device) {
    const request_uri = `urn:ietf:params:oauth:request_uri:${randomString()}`;
    const expires_in = 60;
    store(pushed, request_uri, { clientId, params, expires: now() + expires_in });
    return { status: 201, body: { request_uri, expires_in } };
  }
  const device_code = randomString();
  const letters = Array.from(crypto.getRandomValues(new Uint8Array(8)), (n) => String.fromCharCode(65 + n % 26)).join('');
  const user_code = `${letters.slice(0, 4)}-${letters.slice(4)}`;
  const verification_uri = `${config.issuer}/device`;
  const expires_in = 600;
  const interval = 5;
  store(devices, device_code, { clientId, params, userCode: user_code, expires: now() + expires_in, interval, nextPoll: 0 });
  return ok({ device_code, user_code, verification_uri, verification_uri_complete: `${verification_uri}?user_code=${user_code}`, expires_in, interval });
}

/** A consumed code is removed before asynchronous PKCE verification, including on failure. */
export async function redeem(req: RequestData, client: Client): Promise<Reply | Login> {
  const { params } = req;
  let ticket: Ticket;
  let login: Login;
  if (params.get('grant_type') === GRANT.deviceCode) {
    if (client.attributes['oauth2.device.authorization.grant.enabled'] !== 'true') return fail('unauthorized_client', deviceDisabled);
    const code = params.get('device_code') ?? '';
    const device = devices.get(code);
    if (!device || device.clientId !== client.clientId) return fail('invalid_grant', 'Device code not valid');
    const time = now();
    if (device.expires <= time) {
      devices.delete(code);
      return fail('expired_token', 'Device code expired');
    }
    if (!device.result) {
      const tooFast = time < device.nextPoll;
      if (tooFast) device.interval += 5;
      device.nextPoll = time + device.interval;
      return tooFast ? fail('slow_down', 'Slow down') : fail('authorization_pending', 'The authorization request is still pending');
    }
    devices.delete(code);
    if (device.result === 'denied') return fail('access_denied', 'The end user denied the authorization request');
    ticket = device;
    login = device.result;
  } else {
    const code = params.get('code');
    if (!code) return fail('invalid_request', 'Missing form parameter: code');
    const auth = codes.get(code);
    if (!auth || auth.clientId !== client.clientId) return fail('invalid_grant', 'Code not valid');
    codes.delete(code);
    if (auth.expires <= now()) return fail('invalid_grant', 'Code is expired');
    if (!client.standardFlowEnabled) return fail('unauthorized_client', 'Standard flow is disabled for the client.');
    if (auth.params.get('redirect_uri') !== params.get('redirect_uri')) return fail('invalid_grant', 'Incorrect redirect_uri');
    ticket = auth;
    login = auth.login;
  }
  const challenge = ticket.params.get('code_challenge');
  const verifier = params.get('code_verifier');
  if (challenge) {
    if (!verifier) return fail('invalid_grant', 'PKCE code verifier not specified');
    if (!pkceValue.test(verifier)) return fail('invalid_grant', 'PKCE verification failed: Invalid code verifier');
    const expected = ticket.params.get('code_challenge_method') === 'S256' ? await s256(verifier) : verifier;
    if (challenge !== expected) return fail('invalid_grant', 'PKCE verification failed: Code mismatch');
  } else if (verifier !== null) {
    return fail('invalid_grant', 'PKCE verification failed: Code challenge not found');
  }
  if (!getSession(login.sid)?.clients[client.id]) return fail('invalid_grant', 'Session not active');
  return login;
}

function requestedLanguage(params: URLSearchParams, headers?: Headers): Lang {
  const locales = params.get('ui_locales') || headers?.get('accept-language') || '';
  for (const locale of locales.toLowerCase().split(/[ ,]+/)) {
    const language = locale.split(/[-;]/)[0];
    if (language === 'ja' || language === 'en') return language;
  }
  return getLang();
}

/** The non-interactive /auth experiments inspect the HTML, not a JSON error. */
function html(message: string, status = 200): Reply {
  const id = status === 200 ? 'kc-page-title' : 'kc-error-message';
  const text = message.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  return { status, body: `<!doctype html><html><head><title>Keycloak Playground</title></head><body><h1 id="${id}">${text}</h1></body></html>` };
}

async function pageError(message: string, browser: boolean): Promise<Reply> {
  const reply = html(message, 400);
  if (browser) {
    await addTrace({ from: 'keycloak', to: 'browser', kind: 'http', label: message,
      response: { status: 400, statusText: 'Bad Request', headers: { 'content-type': 'text/html' }, body: String(reply.body) } });
    await ask({ kind: 'notice', title: t('リクエストを拒否しました', 'Request rejected'), message, error: true });
  }
  return reply;
}

async function login(client: Client, params: URLSearchParams, lang: Lang, device?: Device): Promise<Login | Problem> {
  const { clientId } = client;
  const scope = params.get('scope') ?? '';
  const prompt = device ? [] : params.get('prompt')?.split(' ') ?? [];
  const sso = currentSSO();
  const maxAge = device ? null : params.get('max_age');
  const reuse = sso && !prompt.includes('login') && !prompt.includes('select_account') &&
    (maxAge === null || Date.now() - sso.start < Number(maxAge) * 1000) ? sso : undefined;
  if (!reuse && prompt.includes('none')) return { error: 'login_required', error_description: 'User is not logged in' };
  const username = reuse?.username ?? await ask({ kind: 'login', clientId, hint: params.get('login_hint') }, lang);
  if (!username) return { error: 'access_denied', error_description: 'Login cancelled' };

  const scopes = [...new Set([...scope.split(/\s+/).filter(Boolean), ...client.defaultClientScopes])];
  const saved = consents.get(username) ?? [];
  const previous = saved.find((consent) => consent.clientId === clientId);
  const requiresConsent = device || prompt.includes('consent') || scopes.some((s) => s.startsWith('delegation:client:')) ||
    (client.consentRequired && (!previous || scopes.some((s) => !previous.grantedClientScopes.includes(s))));
  if (requiresConsent) {
    if (prompt.includes('none')) return { error: 'consent_required', error_description: 'Consent required' };
    const accepted = await ask({ kind: 'consent', username, clientId, scopes, userCode: device?.userCode }, lang);
    if (!accepted) {
      record('GRANT_CONSENT_ERROR', clientId, username, { scope }, 'consent_denied');
      return { error: 'access_denied', error_description: 'The end user denied the authorization request' };
    }
  }
  if (device && device.expires <= now()) return { error: 'expired_token', error_description: 'Device code expired' };
  if (reuse && !getSession(reuse.id)) return { error: 'login_required', error_description: 'Session not active' };
  const { id: sid } = sessionFor(username, clientId, { sso: true });
  if (requiresConsent) {
    const time = Date.now();
    const grant = previous ?? { clientId, grantedClientScopes: [], createdDate: time, lastUpdatedDate: time };
    grant.grantedClientScopes = [...new Set([...grant.grantedClientScopes, ...scopes.filter((s) => !s.startsWith('delegation:client'))])];
    grant.lastUpdatedDate = time;
    if (!previous) saved.push(grant);
    consents.set(username, saved);
    record(previous ? 'UPDATE_CONSENT' : 'GRANT_CONSENT', clientId, username, { scope }, undefined, sid);
  }
  record('LOGIN', clientId, username, { scope, code_id: sid, auth_method: 'openid-connect',
    response_type: params.get('response_type') ?? 'device_code', redirect_uri: params.get('redirect_uri') ?? `${config.issuer}/device` }, undefined, sid);
  return { username, sid, scope, nonce: params.get('nonce') ?? undefined, acr: reuse ? '0' : '1' };
}

async function verifyDevice(url: URL) {
  await addTrace({ from: 'browser', to: 'keycloak', kind: 'redirect', label: t('デバイスのユーザーコードを確認', 'Verify device user code'),
    request: { method: 'GET', url: url.href, headers: {} } });
  const code = url.searchParams.get('user_code') ?? await ask({ kind: 'code' });
  if (code === null) return;
  const normalized = code.toUpperCase().replace(/[\s-]/g, '');
  let device: Device | undefined;
  for (const candidate of devices.values()) {
    if (candidate.userCode.replace('-', '') === normalized) {
      device = candidate;
      break;
    }
  }
  if (!device || device.result || device.expires <= now()) {
    record('OAUTH2_DEVICE_VERIFY_USER_CODE_ERROR', device?.clientId ?? '', undefined, {}, 'invalid_user_code');
    await pageError(t('ユーザーコードが無効か、有効期限が切れています。', 'Invalid or expired user code.'), true);
    return;
  }
  const { clientId, params } = device;
  const client = clients[clientId];
  if (!client.enabled || client.attributes['oauth2.device.authorization.grant.enabled'] !== 'true') {
    record('OAUTH2_DEVICE_VERIFY_USER_CODE_ERROR', clientId, undefined, {}, 'unauthorized_client');
    await pageError(t('このクライアントのデバイス認可は無効です。', 'Device authorization is disabled for this client.'), true);
    return;
  }
  const result = await login(client, params, requestedLanguage(params), device);
  if ('error' in result) {
    record('OAUTH2_DEVICE_VERIFY_USER_CODE_ERROR', clientId, undefined, { reason: result.error_description }, result.error);
    if (result.error === 'access_denied') device.result = 'denied';
    else await pageError(result.error_description, true);
  } else {
    device.result = result;
    record('OAUTH2_DEVICE_VERIFY_USER_CODE', clientId, result.username, { scope: result.scope }, undefined, result.sid);
  }
}

async function authorize(req: RequestData, browser: boolean): Promise<Reply> {
  let { params } = req;
  const clientId = params.get('client_id') ?? '';
  const client = clients[clientId];
  function reject(error: string, message: string) {
    record('LOGIN_ERROR', clientId, undefined, { reason: message, redirect_uri: params.get('redirect_uri') ?? '' }, error);
    return pageError(message, browser);
  }
  const lang = requestedLanguage(params, req.headers);
  const ja = lang === 'ja';
  if (!client) return reject('client_not_found', ja ? 'クライアントが見つかりません。' : 'Client not found.');
  if (!client.enabled) return reject('client_disabled', ja ? 'クライアントは無効です。' : 'Client disabled.');
  const requestUri = params.get('request_uri');
  if (requestUri !== null) {
    const ticket = pushed.get(requestUri);
    if (!ticket || ticket.clientId !== clientId || ticket.expires <= now()) {
      return reject('invalid_request_uri', ja ? '無効なパラメーター: request_uri' : 'Invalid parameter: request_uri');
    }
    pushed.delete(requestUri);
    params = ticket.params;
  }
  const redirectUri = params.get('redirect_uri') ?? '';
  if (!client.redirectUris.includes(redirectUri)) return reject('invalid_redirect_uri', ja ? '無効なパラメーター: redirect_uri' : 'Invalid parameter: redirect_uri');
  const types = params.get('response_type')?.split(' ') ?? [];
  const fragment = params.get('response_mode') === 'fragment' || types.includes('token') || types.includes('id_token');
  const response = new URLSearchParams();
  if (params.has('state')) response.set('state', params.get('state')!);
  response.set('iss', config.issuer);
  function redirect(problem?: Problem): Reply {
    if (problem) {
      response.set('error', problem.error);
      response.set('error_description', problem.error_description);
      record('LOGIN_ERROR', clientId, undefined, { redirect_uri: redirectUri, reason: problem.error_description }, problem.error);
    }
    if (browser) navigate(`/callback?${response}`);
    return { status: 302, headers: { location: `${redirectUri}${fragment ? '#' : '?'}${response}` } };
  }
  const error = validate(client, params, false);
  if (error) return redirect(error.body as Problem);
  // The Clients page sends an isolated HTTP request, without the browser's SSO session.
  if (!browser) {
    if (params.get('prompt') === 'none') return redirect({ error: 'login_required', error_description: 'User is not logged in' });
    return html(ja ? 'デモアカウントでログイン' : 'Sign in with a demo account');
  }
  const result = await login(client, params, requestUri ? requestedLanguage(params) : lang);
  if ('error' in result) return redirect(result);
  response.set('session_state', result.sid);
  if (types.includes('code')) {
    const code = `${crypto.randomUUID()}.${result.sid}.${client.id}`;
    store(codes, code, { clientId, params, login: result, expires: now() + 60 });
    response.set('code', code);
  }
  if (types.includes('token') || types.includes('id_token')) {
    const tokens = await issue({ ...result, client, id: types.includes('id_token'), refresh: false });
    if (types.includes('token')) {
      for (const name of ['access_token', 'token_type', 'expires_in', 'scope']) response.set(name, String(tokens[name]));
    }
    if (types.includes('id_token')) response.set('id_token', String(tokens.id_token));
  }
  return redirect();
}

async function logout(params: URLSearchParams, browser: boolean): Promise<Reply> {
  const hint = params.get('id_token_hint');
  const token = hint ? await verify(hint) : null;
  const clientId = params.get('client_id') || (typeof token?.azp === 'string' ? token.azp : '');
  const client = clients[clientId];
  const redirect = params.get('post_logout_redirect_uri');
  function reject(error: string, message: string) {
    record('LOGOUT_ERROR', clientId, undefined, { redirect_uri: redirect ?? '', reason: message }, error);
    return pageError(message, browser);
  }
  if (hint && (token?.typ !== 'ID' || typeof token.sid !== 'string' || token.azp !== clientId)) {
    return reject('invalid_token', t('無効なパラメーター: id_token_hint', 'Invalid parameter: id_token_hint'));
  }
  if (redirect !== null && !clientId) return reject('invalid_request', t('不足しているパラメーター: id_token_hint', 'Missing parameters: id_token_hint'));
  if (clientId && !client?.enabled) return reject('client_not_found', t('クライアントが見つかりません。', 'Client not found.'));
  if (redirect !== null) {
    const allowed = client.attributes['post.logout.redirect.uris']?.split('##') ?? [];
    if (!allowed.some((uri) => uri.endsWith('/*') ? redirect.startsWith(uri.slice(0, -1)) : uri === redirect)) {
      return reject('invalid_redirect_uri', t('無効なリダイレクトURIです', 'Invalid redirect uri'));
    }
  }
  const session = typeof token?.sid === 'string' ? getSession(token.sid) : browser ? currentSSO() : undefined;
  if (!hint && !browser) return html(t('ログアウトしますか？', 'Do you want to log out?'));
  if (session && !hint) {
    const confirmed = await ask({ kind: 'logout', username: session.username, clients: Object.values(session.clients) });
    if (!confirmed) return html(t('ログアウトをキャンセルしました。', 'Logout cancelled.'));
  }
  if (session && !session.offline) await endSession(session.id);
  if (redirect) {
    const target = new URL(redirect);
    if (params.has('state')) target.searchParams.set('state', params.get('state')!);
    if (browser) navigate(`/logged-out${target.search}`);
    return { status: 302, headers: { location: target.href } };
  }
  const message = t('ログアウトしました。', 'You have been logged out.');
  if (browser) await ask({ kind: 'notice', title: t('ログアウト', 'Logout'), message });
  return html(message);
}

/** Unlike browser logout, this explicitly targets the session named by a refresh or offline token. */
async function logoutWithRefreshToken(req: RequestData): Promise<Reply> {
  const client = authenticate(req);
  function reject(reply: Reply) {
    const problem = reply.body as Problem;
    record('LOGOUT_ERROR', 'status' in client ? req.params.get('client_id') ?? '' : client.clientId, undefined,
      { reason: problem.error_description }, problem.error);
    return reply;
  }
  if ('status' in client) return reject(client);
  const raw = req.params.get('refresh_token');
  if (!raw) return reject(fail('invalid_request', 'Missing form parameter: refresh_token'));
  const token = await active(raw);
  if (!token || (token.typ !== 'Refresh' && token.typ !== 'Offline') || typeof token.sid !== 'string') {
    return reject(fail('invalid_grant', 'Invalid refresh token'));
  }
  if (token.azp !== client.clientId) return reject(fail('invalid_grant', "Invalid refresh token. Token client and authorized client don't match"));
  await endSession(token.sid);
  return { status: 204 };
}

export async function authEndpoint(req: RequestData): Promise<Reply> {
  const target = req.url.origin + req.url.pathname;
  const ep = endpoints();
  if (target === ep.auth) return authorize(req, false);
  if (target === ep.logout) return req.method === 'POST' ? logoutWithRefreshToken(req) : logout(req.params, false);
  if (target === ep.par || target === ep.device) return register(req, target === ep.device);
  return fail('not_found', 'No such authorization endpoint', 404);
}

let interacting = false;
export async function interact(raw: string): Promise<void> {
  if (interacting) return;
  interacting = true;
  try {
    const url = new URL(raw);
    const target = url.origin + url.pathname;
    const ep = endpoints();
    if (target === ep.auth) await authorize({ url, method: 'GET', headers: new Headers(), params: url.searchParams }, true);
    else if (target === ep.logout) await logout(url.searchParams, true);
    else if (target === `${config.issuer}/device`) await verifyDevice(url);
    else await pageError(t('この URL はシミュレーションの対象外です。', 'This URL is outside the simulation.'), true);
  } finally {
    interacting = false;
  }
}
