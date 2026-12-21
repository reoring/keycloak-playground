import { calculateJwkThumbprint, decodeProtectedHeader, exportJWK, generateKeyPair, generateSecret, jwtVerify, SignJWT } from 'jose';
import { config } from '../lib/config';

const rsa = generateKeyPair('RS256', { extractable: false });
const hmac = generateSecret('HS512', { extractable: false });
const hmacKid = crypto.randomUUID();
const publicJwk = rsa.then(async ({ publicKey }) => {
  const jwk = await exportJWK(publicKey);
  return { ...jwk, use: 'sig', alg: 'RS256', kid: await calculateJwkThumbprint(jwk) };
});

export async function jwks() {
  return { keys: [await publicJwk] };
}

export async function sign(payload: Record<string, unknown>, refresh = false): Promise<string> {
  const header = refresh ? { alg: 'HS512', kid: hmacKid } : { alg: 'RS256', kid: (await publicJwk).kid };
  return new SignJWT(payload).setProtectedHeader({ ...header, typ: 'JWT' }).sign(refresh ? await hmac : (await rsa).privateKey);
}

export async function verify(raw: string): Promise<Record<string, unknown> | null> {
  try {
    const { kid } = decodeProtectedHeader(raw);
    const refresh = kid === hmacKid;
    if (!refresh && kid !== (await publicJwk).kid) return null;
    const { payload } = await jwtVerify(raw, refresh ? await hmac : (await rsa).publicKey, {
      algorithms: [refresh ? 'HS512' : 'RS256'], issuer: config.issuer,
    });
    return payload;
  } catch {
    return null;
  }
}
