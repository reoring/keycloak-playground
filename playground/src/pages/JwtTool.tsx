import { useState } from 'react';
import { JwtView } from '../components/JwtView';
import { Badge, Button, Callout, Card, Field, inputClass, Page, Section } from '../components/ui';
import { endpoints } from '../lib/config';
import { simulated } from '../lib/simulation';
import { responseJson, send } from '../lib/http';
import { t, tr, type Text } from '../lib/i18n';
import { isJwks, keySize, rsaExponent, type Jwk, type Jwks } from '../lib/jws';
import { b64urlJson, b64urlToBytes, HEADER_INFO } from '../lib/jwt';
import { tokenLabel, useWallet } from '../lib/wallet';

const JWT_KEY = 'kc-playground.jwt-tool.jwt';
const JWKS_KEY = 'kc-playground.jwt-tool.jwks';

const JWK_FIELDS: Array<[string, Text]> = [
  ['kid', { ja: '鍵 ID。JWT ヘッダーの kid と照合して、どの鍵で検証するかを決める', en: 'Key ID. Matched against the kid in the JWT header to pick the verification key' }],
  ['kty', { ja: '鍵の種類 (RSA / EC / OKP / oct)', en: 'Key type (RSA / EC / OKP / oct)' }],
  ['alg', { ja: 'この鍵で使うアルゴリズム (RS256 = 署名、RSA-OAEP = 暗号化 など)', en: 'Algorithm meant for this key (RS256 = signing, RSA-OAEP = encryption, …)' }],
  ['use', { ja: '用途。sig = 署名の検証用、enc = 暗号化用', en: 'Purpose: sig = signature verification, enc = encryption' }],
  ['n', { ja: 'RSA 公開鍵の modulus (base64url の大きな整数)。この長さが鍵長', en: 'RSA public modulus (a big integer in base64url); its length is the key size' }],
  ['e', { ja: 'RSA の公開指数。ほぼ必ず AQAB (= 65537)', en: 'RSA public exponent; almost always AQAB (= 65537)' }],
  ['crv / x / y', { ja: '楕円曲線鍵の曲線名と公開鍵 (曲線上の点の座標)', en: 'Elliptic-curve name and public key (the coordinates of a point on the curve)' }],
  ['x5c', { ja: '同じ公開鍵を含む X.509 証明書 (base64 DER)。Keycloak は自己署名証明書を載せる', en: 'X.509 certificate wrapping the same public key (base64 DER); Keycloak publishes a self-signed one' }],
  ['x5t / x5t#S256', { ja: 'その証明書のフィンガープリント (SHA-1 / SHA-256)', en: 'Thumbprint of that certificate (SHA-1 / SHA-256)' }],
];

const JWE_PARTS: Text[] = [
  { ja: '保護ヘッダー (JSON)', en: 'Protected header (JSON)' },
  { ja: '暗号化されたコンテンツ暗号鍵 (CEK)', en: 'Encrypted content encryption key (CEK)' },
  { ja: '初期化ベクトル (IV)', en: 'Initialization vector (IV)' },
  { ja: '暗号文 (ペイロード本体)', en: 'Ciphertext (the payload)' },
  { ja: '認証タグ (改ざん検知)', en: 'Authentication tag (tamper detection)' },
];
const JWE_COLORS = ['text-rose-600', 'text-amber-600', 'text-emerald-700', 'text-violet-700', 'text-sky-700'];

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string } | null;

function parseJwks(text: string): Parsed<Jwks> {
  if (!text.trim()) return null;
  try {
    const v = JSON.parse(text) as unknown;
    if (isJwks(v)) return { ok: true, value: v };
    // JWK 1 本だけを貼った場合も受け付ける
    if (typeof v === 'object' && v !== null && typeof (v as Jwk).kty === 'string') return { ok: true, value: { keys: [v as Jwk] } };
    return { ok: false, error: t('{"keys": [...]} 形式の JWKS、または kty を持つ JWK ではありません', 'Not a JWKS ({"keys": [...]}) or a JWK with kty') };
  } catch (e) {
    return { ok: false, error: `${t('JSON として読めません', 'Not valid JSON')}: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/** 貼り付けられた文字列を整える (Bearer の接頭辞・改行・空白を取り除く) */
const normalize = (s: string) => s.replace(/^\s*Bearer\s+/i, '').replace(/\s+/g, '');

function headerKid(token: string): string | undefined {
  try {
    const kid = b64urlJson(token.split('.')[0]).kid;
    return typeof kid === 'string' ? kid : undefined;
  } catch {
    return undefined;
  }
}

function JweView({ token }: { token: string }) {
  const parts = token.split('.');
  let header: Record<string, unknown> | null = null;
  try {
    header = b64urlJson(parts[0]);
  } catch {
    header = null;
  }
  return (
    <Card className="space-y-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Badge color="violet">JWE</Badge>
        <span className="text-xs text-slate-600">
          {t('5 つの部分からなる暗号化された JWT (RFC 7516)。ペイロードは読めません。', 'An encrypted JWT made of five parts (RFC 7516). The payload cannot be read.')}
        </span>
      </div>
      <div className="font-mono text-[11px] leading-relaxed break-all">
        {parts.map((p, i) => (
          <span key={i}>
            {i > 0 && '.'}
            <span className={JWE_COLORS[i]}>{p.length > 120 ? `${p.slice(0, 120)}…` : p}</span>
          </span>
        ))}
      </div>
      <table className="w-full text-xs">
        <tbody>
          {parts.map((p, i) => (
            <tr key={i} className="border-b border-slate-100">
              <td className={`w-8 py-1 font-semibold ${JWE_COLORS[i]}`}>{i + 1}</td>
              <td className="py-1">{tr(JWE_PARTS[i])}</td>
              <td className="py-1 text-right font-mono text-slate-500">{t(`${safeLength(p)} バイト`, `${safeLength(p)} bytes`)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {header && (
        <table className="w-full text-xs">
          <tbody>
            {Object.entries(header).map(([k, v]) => (
              <tr key={k} className="border-b border-slate-100 align-top">
                <td className="w-24 py-1 pr-2 font-mono font-semibold">{k}</td>
                <td className="py-1 pr-2 font-mono break-all">{typeof v === 'object' ? JSON.stringify(v) : String(v)}</td>
                <td className="w-[45%] py-1 text-slate-500">
                  {k === 'alg'
                    ? t('鍵管理アルゴリズム: CEK を受信者の公開鍵でどう暗号化したか (RSA-OAEP など)', 'Key management algorithm: how the CEK was encrypted with the recipient’s public key (e.g. RSA-OAEP)')
                    : k === 'enc'
                      ? t('コンテンツ暗号化アルゴリズム: CEK でペイロードをどう暗号化したか (A256GCM など)', 'Content encryption algorithm: how the payload was encrypted with the CEK (e.g. A256GCM)')
                      : k === 'cty'
                        ? t('中身の種類。JWT なら暗号文の中に署名済みの JWT (JWS) が入っている (入れ子)', 'Content type. JWT means the ciphertext contains a signed JWT (JWS) — a nested token')
                        : HEADER_INFO[k] && tr(HEADER_INFO[k])}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <Callout kind="info">
        {t(
          'JWE を復号できるのは、kid の公開鍵に対応する秘密鍵を持つ受信者 (クライアント) だけです。Keycloak はクライアントに暗号化用の鍵が登録されていると、ID トークンや UserInfo を JWE で返せます (クライアントの「詳細」タブの暗号化設定)。アクセストークンは通常 JWS (署名のみ) です。',
          'Only the recipient (the client) that holds the private key for kid can decrypt a JWE. Keycloak can return ID tokens or UserInfo as JWE when the client has an encryption key registered (encryption settings in the client’s Advanced tab). Access tokens are normally JWS (signed only).',
        )}
      </Callout>
    </Card>
  );
}

function safeLength(part: string): number {
  try {
    return b64urlToBytes(part).length;
  } catch {
    return 0;
  }
}

function JwksTable({ jwks, kid }: { jwks: Jwks; kid?: string }) {
  return (
    <Card className="space-y-3">
      <table className="w-full text-xs">
        <thead>
          <tr className="border-b border-slate-200 text-left text-slate-500">
            <th className="py-1">kid</th>
            <th className="py-1">kty</th>
            <th className="py-1">alg</th>
            <th className="py-1">use</th>
            <th className="py-1">{t('鍵', 'Key')}</th>
            <th className="py-1">e</th>
            <th className="py-1">x5c</th>
            <th className="py-1">x5t#S256</th>
          </tr>
        </thead>
        <tbody>
          {jwks.keys.map((k, i) => {
            const match = kid !== undefined && k.kid === kid;
            return (
              <tr key={`${k.kid ?? ''}-${i}`} className={`border-b border-slate-100 align-top ${match ? 'bg-emerald-50' : ''}`}>
                <td className="py-1.5 pr-2 font-mono break-all">
                  {k.kid ?? '—'}
                  {match && (
                    <div>
                      <Badge color="green">{t('この JWT の kid', 'kid of this JWT')}</Badge>
                    </div>
                  )}
                </td>
                <td className="py-1.5 pr-2 font-mono">{k.kty}</td>
                <td className="py-1.5 pr-2 font-mono">{k.alg ?? '—'}</td>
                <td className="py-1.5 pr-2">
                  {k.use ? <Badge color={k.use === 'sig' ? 'indigo' : 'amber'}>{k.use}</Badge> : '—'}
                </td>
                <td className="py-1.5 pr-2 whitespace-nowrap">{keySize(k)}</td>
                <td className="py-1.5 pr-2 font-mono whitespace-nowrap">{k.e ? `${k.e} (${rsaExponent(k.e)})` : '—'}</td>
                <td className="py-1.5 pr-2 whitespace-nowrap">{k.x5c?.length ? t(`${k.x5c.length} 枚 (${safeB64Length(k.x5c[0])} バイト)`, `${k.x5c.length} cert (${safeB64Length(k.x5c[0])} bytes)`) : '—'}</td>
                <td className="py-1.5 font-mono text-[10px] break-all">{k['x5t#S256'] ?? '—'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <dl className="grid gap-x-4 gap-y-1 text-xs md:grid-cols-[8rem_1fr]">
        {JWK_FIELDS.map(([name, text]) => (
          <div key={name} className="contents">
            <dt className="font-mono font-semibold text-slate-700">{name}</dt>
            <dd className="text-slate-500">{tr(text)}</dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}

function safeB64Length(b64: string): number {
  try {
    return atob(b64).length;
  } catch {
    return 0;
  }
}

export function JwtTool() {
  const tokens = useWallet();
  const [jwt, setJwtState] = useState(() => sessionStorage.getItem(JWT_KEY) ?? '');
  const [jwksText, setJwksState] = useState(() => sessionStorage.getItem(JWKS_KEY) ?? '');
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const setJwt = (v: string) => {
    setJwtState(v);
    sessionStorage.setItem(JWT_KEY, v);
  };
  const setJwks = (v: string) => {
    setJwksState(v);
    sessionStorage.setItem(JWKS_KEY, v);
  };

  async function loadKeycloakJwks() {
    setLoading(true);
    setLoadError(null);
    try {
      const entry = await send({ from: 'browser', to: 'keycloak', label: t('JWKS を取得', 'Fetch the JWKS'), method: 'GET', url: endpoints().certs });
      const body = responseJson(entry);
      if (isJwks(body)) setJwks(JSON.stringify(body, null, 2));
      else setLoadError(`${t('JWKS を取得できませんでした', 'Could not fetch the JWKS')}: ${entry.error ?? entry.response?.status ?? ''}`);
    } finally {
      setLoading(false);
    }
  }

  const token = normalize(jwt);
  const parts = token ? token.split('.').length : 0;
  const jwks = parseJwks(jwksText);
  const list = tokens.slice().reverse();

  return (
    <Page
      title={t('JWT / JWKS デコーダー', 'JWT / JWKS decoder')}
      lead={
        <>
          <p>
            {t(
              'JWT を貼り付けると、3 つの部分 (ヘッダー・ペイロード・署名) に分けて中身と各クレームの意味を表示し、署名がどう検証されるかを 1 ステップずつ見せます。JWKS (公開鍵の一覧) を貼ればその鍵で、貼らなければ Keycloak の jwks_uri の鍵で検証します。',
              'Paste a JWT to split it into its three parts (header, payload, signature), see every claim explained, and walk through how the signature is verified step by step. Paste a JWKS (a set of public keys) to verify against it; otherwise the keys from Keycloak’s jwks_uri are used.',
            )}
          </p>
          <p>
            {simulated ? t('JWKS の取得も検証もこのタブ内で完結します。実際のトークンは貼り付けないでください。', 'JWKS retrieval and verification stay in this tab. Do not paste real tokens.') : t(
              'デコードと検証はすべてブラウザの中で行います。外に送るのは「Keycloak の JWKS を取得」したときの GET だけです。',
              'Decoding and verification happen entirely in your browser. The only request sent anywhere is the GET when you fetch Keycloak’s JWKS.',
            )}
          </p>
        </>
      }
    >
      <Section title={t('入力', 'Input')}>
        <div className="grid gap-4 lg:grid-cols-2">
          <Card className="space-y-2">
            <Field
              label="JWT"
              hint={t('JWS (3 部分) と JWE (5 部分) に対応。先頭の "Bearer " や改行は取り除きます', 'Accepts JWS (3 parts) and JWE (5 parts). A leading "Bearer " and line breaks are removed')}
            >
              <textarea className={`${inputClass} font-mono text-[11px] break-all`} rows={8} placeholder="eyJhbGciOi..." value={jwt} onChange={(e) => setJwt(e.target.value)} />
            </Field>
            <div className="flex flex-wrap items-center gap-2">
              <select className={`${inputClass} w-auto max-w-full font-sans`} value="" onChange={(e) => e.target.value && setJwt(list.find((x) => x.id === e.target.value)?.raw ?? '')}>
                <option value="">
                  {list.length ? t(`— ウォレットから選ぶ (${list.length} 件) —`, `— pick from the wallet (${list.length}) —`) : t('— ウォレットは空です —', '— the wallet is empty —')}
                </option>
                {list.map((tok) => (
                  <option key={tok.id} value={tok.id}>
                    {tokenLabel(tok)}
                  </option>
                ))}
              </select>
              {jwt && (
                <Button small variant="ghost" onClick={() => setJwt('')}>
                  {t('クリア', 'Clear')}
                </Button>
              )}
            </div>
          </Card>
          <Card className="space-y-2">
            <Field
              label={t('JWKS または JWK (省略可)', 'JWKS or JWK (optional)')}
              hint={t('{"keys": [...]} 形式、または JWK 1 本。空なら Keycloak の JWKS で検証します', '{"keys": [...]} or a single JWK. Leave empty to verify with Keycloak’s JWKS')}
            >
              <textarea className={`${inputClass} font-mono text-[11px]`} rows={8} placeholder='{"keys": [{"kid": "...", "kty": "RSA", ...}]}' value={jwksText} onChange={(e) => setJwks(e.target.value)} />
            </Field>
            <div className="flex flex-wrap items-center gap-2">
              <Button small variant="secondary" disabled={loading} onClick={() => void loadKeycloakJwks()}>
                {t('Keycloak の JWKS を取得', 'Fetch Keycloak’s JWKS')}
              </Button>
              {jwksText && (
                <Button small variant="ghost" onClick={() => setJwks('')}>
                  {t('クリア', 'Clear')}
                </Button>
              )}
              <code className="text-[11px] break-all text-slate-500">{endpoints().certs}</code>
            </div>
            {loadError && <Callout kind="danger">{loadError}</Callout>}
            {jwks && !jwks.ok && <Callout kind="warn">{jwks.error}</Callout>}
          </Card>
        </div>
      </Section>

      {token && (
        <Section title="JWT">
          {parts === 5 ? (
            <JweView token={token} />
          ) : parts === 3 ? (
            <Card>
              <JwtView key={`${token}|${jwksText}`} raw={token} jwks={jwks?.ok ? jwks.value : undefined} />
            </Card>
          ) : (
            <Callout kind="warn">
              {t(
                `JWT は "." で区切られた 3 つ (JWS) または 5 つ (JWE) の部分からなります。この文字列は ${parts} つです。`,
                `A JWT consists of three (JWS) or five (JWE) parts separated by ".". This string has ${parts}.`,
              )}
            </Callout>
          )}
        </Section>
      )}

      {jwks?.ok && (
        <Section title={t(`JWKS (${jwks.value.keys.length} 本の鍵)`, `JWKS (${jwks.value.keys.length} keys)`)}>
          <JwksTable jwks={jwks.value} kid={token && parts >= 3 ? headerKid(token) : undefined} />
          <Callout kind="keycloak">
            {t(
              'JWKS は発行者 (Keycloak のレルム) の公開鍵の一覧で、discovery の jwks_uri で公開されます。鍵が複数あるのは、署名用 (use=sig、RS256 など) と暗号化用 (use=enc、RSA-OAEP) があり、さらに鍵ローテーション中は新旧の鍵が並ぶためです。秘密鍵と、リフレッシュトークンの署名に使う HMAC 鍵は公開されません。管理コンソールの「レルム設定 → 鍵」で一覧できます。',
              'A JWKS is the list of the issuer’s (the Keycloak realm’s) public keys, published at jwks_uri in the discovery document. There are several because there are signing keys (use=sig, e.g. RS256) and encryption keys (use=enc, RSA-OAEP), and during key rotation old and new keys appear side by side. Private keys — and the HMAC key used to sign refresh tokens — are never published. See Realm settings → Keys in the admin console.',
            )}
          </Callout>
        </Section>
      )}
    </Page>
  );
}
