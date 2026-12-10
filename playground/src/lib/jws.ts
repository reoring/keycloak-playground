import { b64urlJson, b64urlToBytes } from './jwt';

/** JWK (RFC 7517)。Keycloak の jwks_uri が返す公開鍵 1 本分 */
export type Jwk = {
  kty: string;
  kid?: string;
  alg?: string;
  use?: string;
  n?: string;
  e?: string;
  crv?: string;
  x?: string;
  y?: string;
  x5c?: string[];
  x5t?: string;
  'x5t#S256'?: string;
  [k: string]: unknown;
};
export type Jwks = { keys: Jwk[] };

type AlgSpec = {
  family: 'RSA' | 'RSA-PSS' | 'EC' | 'OKP' | 'HMAC';
  hash: 'SHA-256' | 'SHA-384' | 'SHA-512';
  namedCurve?: string;
  saltLength?: number;
  /** 人に見せるアルゴリズム名 */
  scheme: string;
};

/** JWS の alg → WebCrypto のパラメータ (RFC 7518) */
const ALGS: Record<string, AlgSpec> = {
  RS256: { family: 'RSA', hash: 'SHA-256', scheme: 'RSASSA-PKCS1-v1_5 + SHA-256' },
  RS384: { family: 'RSA', hash: 'SHA-384', scheme: 'RSASSA-PKCS1-v1_5 + SHA-384' },
  RS512: { family: 'RSA', hash: 'SHA-512', scheme: 'RSASSA-PKCS1-v1_5 + SHA-512' },
  PS256: { family: 'RSA-PSS', hash: 'SHA-256', saltLength: 32, scheme: 'RSASSA-PSS + SHA-256' },
  PS384: { family: 'RSA-PSS', hash: 'SHA-384', saltLength: 48, scheme: 'RSASSA-PSS + SHA-384' },
  PS512: { family: 'RSA-PSS', hash: 'SHA-512', saltLength: 64, scheme: 'RSASSA-PSS + SHA-512' },
  ES256: { family: 'EC', hash: 'SHA-256', namedCurve: 'P-256', scheme: 'ECDSA P-256 + SHA-256' },
  ES384: { family: 'EC', hash: 'SHA-384', namedCurve: 'P-384', scheme: 'ECDSA P-384 + SHA-384' },
  ES512: { family: 'EC', hash: 'SHA-512', namedCurve: 'P-521', scheme: 'ECDSA P-521 + SHA-512' },
  EdDSA: { family: 'OKP', hash: 'SHA-512', scheme: 'Ed25519' },
  HS256: { family: 'HMAC', hash: 'SHA-256', scheme: 'HMAC + SHA-256' },
  HS384: { family: 'HMAC', hash: 'SHA-384', scheme: 'HMAC + SHA-384' },
  HS512: { family: 'HMAC', hash: 'SHA-512', scheme: 'HMAC + SHA-512' },
};

const KTY: Record<AlgSpec['family'], string> = { RSA: 'RSA', 'RSA-PSS': 'RSA', EC: 'EC', OKP: 'OKP', HMAC: 'oct' };

/** 検証できなかった理由 (表示側で言語に合わせて文章にする) */
export type VerifyProblem = 'alg-none' | 'unsupported-alg' | 'hmac' | 'no-key' | 'crypto-error';

export type JwsVerification = {
  alg: string;
  kid?: string;
  scheme?: string;
  /** 署名対象 = base64url(ヘッダー) + "." + base64url(ペイロード) の ASCII バイト列 */
  signingInput: string;
  signingInputBytes: number;
  hash?: string;
  /** 署名対象のハッシュ (表示用。RSA/ECDSA は内部でこの値に対して署名している) */
  digestHex?: string;
  signatureBytes: number;
  /** kid (と kty) で選んだ公開鍵 */
  key?: Jwk;
  /** true/false = 検証した結果、null = 検証できなかった */
  valid: boolean | null;
  problem?: VerifyProblem;
  detail?: string;
};

export function isJwks(v: unknown): v is Jwks {
  return typeof v === 'object' && v !== null && Array.isArray((v as Jwks).keys);
}

/** RSA の鍵長 (bit)。n の先頭の 0x00 は符号用なので数えない */
export function rsaBits(n: string): number {
  const bytes = b64urlToBytes(n);
  let i = 0;
  while (i < bytes.length && bytes[i] === 0) i++;
  if (i === bytes.length) return 0;
  return (bytes.length - i - 1) * 8 + (32 - Math.clz32(bytes[i]));
}

/** 公開指数 e を 10 進数で (AQAB → 65537) */
export function rsaExponent(e: string): string {
  return b64urlToBytes(e)
    .reduce((acc, b) => acc * 256n + BigInt(b), 0n)
    .toString();
}

/** 鍵の強さを一言で (RSA 2048 bit / EC P-256 など) */
export function keySize(k: Jwk): string {
  if (k.kty === 'RSA' && k.n) return `RSA ${rsaBits(k.n)} bit`;
  if ((k.kty === 'EC' || k.kty === 'OKP') && k.crv) return `${k.kty} ${k.crv}`;
  if (k.kty === 'oct') return 'oct';
  return k.kty;
}

const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

/** 公開鍵の要素だけを取り出す (alg / use / key_ops があると importKey が拒否することがあるため) */
function publicJwk(k: Jwk): JsonWebKey {
  if (k.kty === 'RSA') return { kty: 'RSA', n: k.n, e: k.e, ext: true };
  if (k.kty === 'EC') return { kty: 'EC', crv: k.crv, x: k.x, y: k.y, ext: true };
  return { kty: k.kty, crv: k.crv, x: k.x, ext: true };
}

function cryptoParams(spec: AlgSpec): { importAlg: RsaHashedImportParams | EcKeyImportParams | Algorithm; verifyAlg: AlgorithmIdentifier | RsaPssParams | EcdsaParams } {
  switch (spec.family) {
    case 'RSA':
      return { importAlg: { name: 'RSASSA-PKCS1-v1_5', hash: spec.hash }, verifyAlg: { name: 'RSASSA-PKCS1-v1_5' } };
    case 'RSA-PSS':
      return { importAlg: { name: 'RSA-PSS', hash: spec.hash }, verifyAlg: { name: 'RSA-PSS', saltLength: spec.saltLength! } };
    case 'EC':
      return { importAlg: { name: 'ECDSA', namedCurve: spec.namedCurve! }, verifyAlg: { name: 'ECDSA', hash: spec.hash } };
    default:
      return { importAlg: { name: 'Ed25519' }, verifyAlg: { name: 'Ed25519' } };
  }
}

/** JWS 形式 (3 部分) の JWT を JWKS の公開鍵で検証する。ブラウザの WebCrypto だけで完結する */
export async function verifyJws(token: string, jwks: Jwks): Promise<JwsVerification> {
  const parts = token.trim().split('.');
  const header = b64urlJson(parts[0]);
  const alg = String(header.alg ?? '');
  const kid = typeof header.kid === 'string' ? header.kid : undefined;
  const signingInput = `${parts[0]}.${parts[1]}`;
  const data = new TextEncoder().encode(signingInput);
  const signature = b64urlToBytes(parts[2] ?? '');
  const spec = ALGS[alg];
  const base = { alg, kid, signingInput, signingInputBytes: data.length, signatureBytes: signature.length };
  if (!spec) return { ...base, valid: null, problem: alg === 'none' ? 'alg-none' : 'unsupported-alg' };

  const withHash = { ...base, scheme: spec.scheme, hash: spec.hash, digestHex: hex(await crypto.subtle.digest(spec.hash, data)) };
  // HS* は共有鍵 (レルムの HMAC 鍵) で署名されている。共有鍵は公開されないので Keycloak 以外は検証できない
  if (spec.family === 'HMAC') return { ...withHash, valid: null, problem: 'hmac' };

  const key = jwks.keys.find((k) => (kid === undefined || k.kid === kid) && k.kty === KTY[spec.family] && k.use !== 'enc');
  if (!key) return { ...withHash, valid: null, problem: 'no-key' };
  try {
    const { importAlg, verifyAlg } = cryptoParams(spec);
    const cryptoKey = await crypto.subtle.importKey('jwk', publicJwk(key), importAlg, false, ['verify']);
    // JWS の ECDSA 署名は r||s の固定長 (IEEE P1363) で、WebCrypto が期待する形式と同じ
    const valid = await crypto.subtle.verify(verifyAlg, cryptoKey, signature, data);
    return { ...withHash, key, valid };
  } catch (e) {
    return { ...withHash, key, valid: null, problem: 'crypto-error', detail: e instanceof Error ? e.message : String(e) };
  }
}
