import { calculateJwkThumbprint, exportJWK, generateKeyPair, SignJWT, type JWK } from 'jose';
import { config } from './config';
import { s256 } from './pkce';

export type SigningKey = { privateKey: CryptoKey; jwk: JWK; jkt: string };

export async function createSigningKey(): Promise<SigningKey> {
  const { privateKey, publicKey } = await generateKeyPair('ES256', { extractable: false });
  const jwk = await exportJWK(publicKey);
  return { privateKey, jwk, jkt: await calculateJwkThumbprint(jwk) };
}

export type Experiment = 'normal' | 'method' | 'uri' | 'hash' | 'key' | 'missing' | 'expired';

/** Keycloak uses the backchannel URI; orders-api validates its public URI. */
export async function signProof(key: SigningKey, method: string, url: string, experiment: Experiment, access?: string, nonce?: string) {
  const target = url.startsWith(config.keycloakUrl + '/') ? config.keycloakBackchannel + url.slice(config.keycloakUrl.length) : url;
  const uri = new URL(target);
  const signer = experiment === 'key' ? await createSigningKey() : key;
  return new SignJWT({
    htm: experiment === 'method' ? 'POST' : method,
    htu: uri.origin + uri.pathname + (experiment === 'uri' ? '/other' : ''),
    ...(access && { ath: await s256(experiment === 'hash' ? 'another-token' : access) }),
    ...(nonce && { nonce }),
  })
    .setProtectedHeader({ typ: 'dpop+jwt', alg: 'ES256', jwk: signer.jwk })
    .setJti(crypto.randomUUID())
    .setIssuedAt(Math.floor(Date.now() / 1000) - (experiment === 'expired' ? 600 : 0))
    .sign(signer.privateKey);
}
