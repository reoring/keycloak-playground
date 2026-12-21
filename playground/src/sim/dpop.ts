import { calculateJwkThumbprint, decodeProtectedHeader, importJWK, jwtVerify } from 'jose';
import { randomString, s256 } from '../lib/pkce';
import { fail, now, type Reply, type RequestData } from './state';

const used = new Map<string, number>();
const challenges = new Map<string, { value: string; expiry: number }>();

export async function checkProof(req: RequestData, token?: string, jkt?: string, requireNonce = false): Promise<{ jkt: string } | { error: Reply }> {
  const reject = (reason: string) => ({ error: fail('invalid_dpop_proof', reason, token ? 401 : 400) });
  const jwt = req.headers.get('dpop');
  if (!jwt) return reject('Missing DPoP proof');
  try {
    const { jwk } = decodeProtectedHeader(jwt);
    if (jwk?.kty !== 'EC' || jwk.crv !== 'P-256' || 'd' in jwk) return reject('Expected public P-256 key');
    const key = await importJWK(jwk, 'ES256');
    const { payload } = await jwtVerify(jwt, key, { algorithms: ['ES256'], typ: 'dpop+jwt' });
    const thumb = await calculateJwkThumbprint(jwk);
    if (jkt !== undefined && thumb !== jkt) return reject('DPoP key mismatch');
    if (payload.htm !== req.method) return reject('DPoP HTTP method mismatch');
    if (payload.htu !== req.url.origin + req.url.pathname) return reject('DPoP HTTP URL mismatch');
    if (token && payload.ath !== await s256(token)) return reject('DPoP proof access token hash mismatch');
    const time = now();
    const lifetime = requireNonce ? 60 : 15;
    if (typeof payload.iat !== 'number' || payload.iat > time + 5 || payload.iat + lifetime <= time) return reject('Invalid proof time');
    for (const [id, expiry] of used) if (expiry <= time) used.delete(id);
    const id = `${thumb}:${payload.jti}`;
    if (typeof payload.jti !== 'string' || !payload.jti || used.has(id)) return reject('Invalid or repeated proof ID');
    used.set(id, payload.iat + lifetime);
    if (requireNonce) {
      for (const [k, c] of challenges) if (c.expiry <= time) challenges.delete(k);
      const challenge = challenges.get(thumb);
      if (!challenge || payload.nonce !== challenge.value) {
        const value = randomString(24);
        challenges.set(thumb, { value, expiry: time + 60 });
        return { error: { ...fail('use_dpop_nonce', 'Sign a fresh proof with the DPoP-Nonce', 401), headers: {
          'dpop-nonce': value, 'www-authenticate': 'DPoP realm="orders-api", error="use_dpop_nonce", algs="ES256"',
        } } };
      }
      challenges.delete(thumb);
    }
    return { jkt: thumb };
  } catch {
    return reject('Invalid proof signature or structure');
  }
}
