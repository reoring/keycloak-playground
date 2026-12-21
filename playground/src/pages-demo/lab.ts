import { calculateJwkThumbprint, decodeProtectedHeader, importJWK, jwtVerify, type JWTPayload, type JWTHeaderParameters } from 'jose';
import { createSigningKey, signProof, type Experiment } from '../lib/dpop';
import { randomString, s256 } from '../lib/pkce';

export type Scenario = Exclude<Experiment, 'missing'> | 'nonce' | 'replay';
export type Result = {
  jwt: string;
  checks: { field: string; ok: boolean; value: unknown }[];
  header: JWTHeaderParameters;
  payload: JWTPayload;
  failed?: string;
  challenge?: string;
};
export type Lab = { jkt: string; run: (scenario: Scenario, challenge?: string) => Promise<Result> };
export const uri = 'https://api.example.org/orders';

/** No issuer, sessions or API calls. The opaque example token belongs to this in-memory key. */
export async function createLab(): Promise<Lab> {
  const key = await createSigningKey();
  const token = randomString();
  const hash = await s256(token);
  const seen = new Map<string, number>();

  async function verify(jwt: string, nonce?: string) {
    // Only proofs produced by this page are passed here. Never trust the header alone.
    const { jwk } = decodeProtectedHeader(jwt);
    if (!jwk || jwk.kty !== 'EC' || jwk.crv !== 'P-256' || 'd' in jwk) throw new Error('Expected a public P-256 JWK');
    const publicKey = await importJWK(jwk, 'ES256');
    const { payload, protectedHeader } = await jwtVerify(jwt, publicKey, { algorithms: ['ES256'], typ: 'dpop+jwt' });
    const thumbprint = await calculateJwkThumbprint(jwk);
    const now = Math.floor(Date.now() / 1000);
    for (const [id, expires] of seen) if (expires <= now) seen.delete(id);
    const checks = [
      { field: 'ES256', ok: protectedHeader.alg === 'ES256' && protectedHeader.typ === 'dpop+jwt', value: protectedHeader.typ },
      { field: 'cnf.jkt', ok: thumbprint === key.jkt, value: thumbprint },
      { field: 'htm', ok: payload.htm === 'GET', value: payload.htm },
      { field: 'htu', ok: payload.htu === uri, value: payload.htu },
      { field: 'ath', ok: payload.ath === hash, value: payload.ath },
      { field: 'iat', ok: typeof payload.iat === 'number' && now - payload.iat >= 0 && now - payload.iat < 60, value: payload.iat },
      { field: 'jti', ok: !!payload.jti && !seen.has(payload.jti), value: payload.jti },
    ];
    if (nonce) checks.push({ field: 'nonce', ok: payload.nonce === nonce, value: payload.nonce });
    const failed = checks.find((check) => !check.ok)?.field;
    if (!failed && payload.jti && payload.iat) seen.set(payload.jti, payload.iat + 60);
    return { jwt, checks, failed, header: protectedHeader, payload };
  }

  async function run(scenario: Scenario, challenge?: string) {
    const nonce = scenario === 'nonce' ? (challenge ?? randomString(16)) : undefined;
    const variant = scenario === 'nonce' || scenario === 'replay' ? 'normal' : scenario;
    const jwt = await signProof(key, 'GET', uri, variant, token, challenge);
    if (scenario === 'replay') await verify(jwt);
    const result = await verify(jwt, nonce);
    return { ...result, challenge: result.failed === 'nonce' ? nonce : undefined };
  }

  return { jkt: key.jkt, run };
}
