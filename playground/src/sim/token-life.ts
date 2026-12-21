import { base64url } from 'jose';
import { config } from '../lib/config';
import { claims, type Grant } from './claims';
import { checkProof } from './dpop';
import { sign, verify } from './keys';
import { clients, endSession, fail, getSession, sessionFor, settings, type Client, type Reply, type RequestData, type Session } from './state';

// Only lifecycle data is retained here. The JWT itself must still verify against this tab's keys.
type TokenState = {
  username: string;
  clientId: string;
  sid?: string;
  exp: number;
  subjectJti?: string;
  audiences?: string[];
  uses?: number;
  revoked?: string;
};
type InspectedToken = {
  payload: Record<string, unknown>;
  state: TokenState;
  session?: Session;
  inactive?: string;
};
const issued = new Map<string, TokenState>();
const missingClient = "Session doesn't have required client";
const inactiveSession = 'Session not active';
let nextExpiry = Infinity;

export async function issue(g: Grant): Promise<Record<string, unknown>> {
  const { client, username, sid } = g;
  const { accessToken, idToken } = claims(g);
  const iat = Number(accessToken.iat);
  const scope = String(accessToken.scope);
  const names = scope.split(' ');
  if (iat >= nextExpiry) {
    nextExpiry = Infinity;
    for (const [id, state] of issued) {
      if (state.exp <= iat) issued.delete(id);
      else nextExpiry = Math.min(nextExpiry, state.exp);
    }
  }

  function mint(payload: Record<string, unknown>, refresh = false) {
    const exp = Number(payload.exp);
    issued.set(String(payload.jti), {
      username, clientId: client.clientId, sid: payload.sid as string | undefined, exp, subjectJti: g.subjectJti,
      ...(refresh && { uses: 0, audiences: g.audiences }),
    });
    nextExpiry = Math.min(nextExpiry, exp);
    return sign(payload, refresh);
  }

  // RFC 8693 ID-only exchange: there is no accompanying access token to hash.
  if (g.subjectJti && g.id && !g.refresh) {
    return {
      id_token: await mint(idToken), expires_in: Number(idToken.exp) - iat, refresh_expires_in: 0,
      scope, 'not-before-policy': 0, ...(sid && { session_state: sid }),
    };
  }

  let refreshExpires = 0;
  let refreshToken: Promise<string> | undefined;
  if (g.refresh ?? !g.service) {
    let session = sid && getSession(sid);
    if (!session) throw new Error('A refresh grant needs an active session');
    if (names.includes('offline_access') && !session.offline) session = sessionFor(username, client.clientId, { offline: true });
    refreshExpires = session.offline ? settings.offlineSessionIdleTimeout : Math.min(
      settings.ssoSessionIdleTimeout, Math.floor(session.start / 1000) + settings.ssoSessionMaxLifespan - iat,
    );
    refreshToken = mint({
      typ: session.offline ? 'Offline' : 'Refresh', iss: config.issuer, aud: config.issuer, sub: accessToken.sub,
      azp: client.clientId, iat, exp: iat + refreshExpires, sid: session.id, jti: crypto.randomUUID(), scope,
      ...(g.acr && { acr: g.acr }),
      ...(g.jkt && client.publicClient && { cnf: { jkt: g.jkt } }),
    }, true);
  }
  const [access, refresh] = await Promise.all([mint(accessToken), refreshToken]);
  const result: Record<string, unknown> = {
    access_token: access, expires_in: Number(accessToken.exp) - iat, refresh_expires_in: refreshExpires,
    token_type: accessToken.typ, 'not-before-policy': 0, scope,
    ...(sid && { session_state: sid }), ...(refresh && { refresh_token: refresh }),
  };
  if (g.id ?? names.includes('openid')) {
    // OIDC at_hash is the left half of the RS256 digest, not the full DPoP ath.
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(access));
    idToken.at_hash = base64url.encode(new Uint8Array(hash, 0, 16));
    result.id_token = await mint(idToken);
  }
  return result;
}

export async function inspect(raw: string): Promise<InspectedToken | undefined> {
  const payload = await verify(raw);
  if (!payload || typeof payload.jti !== 'string') return;
  const state = issued.get(payload.jti);
  if (!state) return;
  const session = state.sid ? getSession(state.sid) : undefined;
  let inactive = state.revoked;
  if (state.sid && !session) inactive = payload.typ === 'Offline' ? 'Offline user session not found' : inactiveSession;
  if (!inactive && session && (!state.subjectJti || state.uses !== undefined) && !session.clients[clients[state.clientId].id]) inactive = missingClient;
  return { payload, state, session, inactive };
}

export async function active(raw: string): Promise<Record<string, unknown> | null> {
  const token = await inspect(raw);
  return token && !token.inactive ? token.payload : null;
}

// Invalidate the old grant as well as detaching the client. Rejoining the same SSO
// session later must not make tokens from a discarded client session valid again.
function detach(session: Session, clientId: string, reason: string) {
  delete session.clients[clients[clientId].id];
  for (const state of issued.values()) {
    if (state.sid === session.id && state.clientId === clientId) state.revoked = reason;
  }
}

export async function revoke(token: InspectedToken) {
  const { state, session, payload } = token;
  if (state.uses !== undefined && session) {
    detach(session, state.clientId, inactiveSession);
    if (!Object.keys(session.clients).length) await endSession(session.id);
    return;
  }
  state.revoked = 'Token verification failed';
  // An exchange with a refresh token creates a dependent client session. Access-only
  // exchanges have no such session and must not detach the original client.
  if (session) {
    for (const child of issued.values()) {
      if (child.subjectJti === payload.jti && child.uses !== undefined && child.sid === session.id && !child.revoked) {
        detach(session, child.clientId, missingClient);
      }
    }
  }
}

export async function refreshGrant(req: RequestData, client: Client): Promise<Grant | Reply> {
  const raw = req.params.get('refresh_token');
  if (!raw) return fail('invalid_request', 'Missing form parameter: refresh_token');
  const token = await inspect(raw);
  if (!token) return fail('invalid_grant', 'Invalid refresh token');
  const { payload, state, session, inactive } = token;
  if (state.uses === undefined) return fail('invalid_grant', 'Invalid refresh token');
  if (state.clientId !== client.clientId) return fail('invalid_grant', "Invalid refresh token. Token client and authorized client don't match");
  if (inactive || !session) return fail('invalid_grant', inactive || inactiveSession);
  let jkt = (payload.cnf as { jkt?: string } | undefined)?.jkt;
  if (jkt || req.headers.has('dpop')) {
    const proof = await checkProof(req, undefined, jkt);
    if ('error' in proof) return proof.error;
    jkt = proof.jkt;
  }
  if (!getSession(session.id)) return fail('invalid_grant', inactiveSession);
  if (!session.clients[client.id]) return fail('invalid_grant', missingClient);
  if (settings.revokeRefreshToken) {
    if (state.uses > settings.refreshTokenMaxReuse) {
      detach(session, client.clientId, missingClient);
      return fail('invalid_grant', 'Maximum allowed refresh token reuse exceeded');
    }
    state.uses++;
  } else state.uses = 0;
  session.lastAccess = Date.now();
  const requested = req.params.get('scope')?.split(' ');
  const original = String(payload.scope);
  const scope = requested ? original.split(' ').filter((name) => requested.includes(name)).join(' ') : original;
  return {
    client, username: state.username, sid: session.id, scope, downscope: true, jkt,
    acr: payload.acr as string | undefined, audiences: state.audiences, subjectJti: state.subjectJti,
  };
}
