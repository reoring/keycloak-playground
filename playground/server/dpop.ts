import { createHash, randomBytes } from 'node:crypto';
import { calculateJwkThumbprint, decodeProtectedHeader, importJWK, jwtVerify, type JWTPayload } from 'jose';
import type { Check, ValidationResult } from './keycloak.ts';
import { t } from './i18n.ts';

export type ProofRequest = { method: string; uri: string; proof?: string };

// One local resource server. A cluster would need a shared, atomic replay cache.
const lifetime = 60;
const used = new Map<string, number>();
const challenges = new Map<string, { nonce: string; expires: number }>();

export async function verifyProof(request: ProofRequest, token: string, cnf: unknown, checks: Check[]): Promise<ValidationResult | undefined> {
  function reject(field: string, detail: string): ValidationResult {
    checks.push({ name: field, ok: false, detail });
    return { ok: false, status: 401, error: 'invalid_dpop_proof', errorDescription: `${field}: ${detail}`, checks };
  }

  const { proof, method, uri } = request;
  if (!proof || proof.includes(',')) return reject('DPoP', t('証明は 1 つだけ必要です', 'Exactly one proof is required'));
  let claims: JWTPayload;
  let thumbprint: string;
  try {
    const { jwk, alg, typ } = decodeProtectedHeader(proof);
    if (typ !== 'dpop+jwt' || alg !== 'ES256' || jwk?.kty !== 'EC' || jwk.crv !== 'P-256' || 'd' in jwk) {
      return reject('JOSE', t('dpop+jwt、ES256、P-256 の公開鍵が必要です', 'Expected dpop+jwt, ES256 and a public P-256 key'));
    }
    const key = await importJWK(jwk, 'ES256');
    const verified = await jwtVerify(proof, key, { algorithms: ['ES256'] });
    claims = verified.payload;
    thumbprint = await calculateJwkThumbprint(jwk);
  } catch {
    return reject('DPoP', t('証明の形式または署名が不正です', 'Invalid proof format or signature'));
  }
  checks.push({ name: 'DPoP', ok: true, detail: 'dpop+jwt · ES256 · P-256' });
  if (thumbprint !== (cnf as { jkt?: string } | undefined)?.jkt)
    return reject('cnf.jkt', t('発行時と異なる鍵です', 'Key differs from the one used at issuance'));
  if (claims.htm !== method) return reject('htm', t(`必要なメソッド: ${method}`, `Expected method: ${method}`));
  if (claims.htu !== uri) return reject('htu', t(`必要な URI: ${uri}`, `Expected URI: ${uri}`));
  if (claims.ath !== createHash('sha256').update(token).digest('base64url'))
    return reject('ath', t('トークンのハッシュが一致しません', 'Access token hash mismatch'));
  const now = Math.floor(Date.now() / 1000);
  if (typeof claims.iat !== 'number' || claims.iat > now + 5 || claims.iat + lifetime <= now)
    return reject('iat', t('証明の時刻が許容範囲外です', 'Proof outside the acceptance window'));
  if (!claims.jti || typeof claims.jti !== 'string') return reject('jti', t('証明 ID が必要です', 'Missing proof ID'));
  checks.push({ name: 'cnf.jkt · htm · htu · ath · iat', ok: true, detail: `${method} ${uri}` });

  for (const [id, until] of used) if (until <= now) used.delete(id);
  for (const [key, challenge] of challenges) if (challenge.expires <= now) challenges.delete(key);
  const id = `${thumbprint}:${claims.jti}`;
  if (used.has(id)) return reject('jti', t('使用済みの証明です', 'Proof already used'));
  used.set(id, claims.iat + lifetime);
  const challenge = challenges.get(thumbprint);
  if (!challenge || claims.nonce !== challenge.nonce) {
    const nonce = randomBytes(24).toString('base64url');
    challenges.set(thumbprint, { nonce, expires: now + lifetime });
    return {
      ok: false,
      status: 401,
      error: 'use_dpop_nonce',
      errorDescription: t('DPoP-Nonce を入れて新しい証明を作ってください', 'Sign a fresh proof with the DPoP-Nonce'),
      nonce,
      checks,
    };
  }
  challenges.delete(thumbprint);
  checks.push({ name: 'jti · nonce', ok: true, detail: t('新しい証明と注文 API の nonce', 'Fresh proof and orders API nonce') });
}
