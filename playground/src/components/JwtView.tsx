import { useState, type ReactNode } from 'react';
import { config, endpoints } from '../lib/config';
import { responseJson, send } from '../lib/http';
import { t, tr } from '../lib/i18n';
import { isJwks, keySize, rsaExponent, verifyJws, type Jwks, type JwsVerification } from '../lib/jws';
import { audOf, CLAIM_INFO, decodeJwt, expiryText, fmtEpoch, HEADER_INFO, TIME_CLAIMS, TYP_LABEL } from '../lib/jwt';
import { Badge, Button, Callout, CopyButton, useNow } from './ui';

const HIGHLIGHT: Record<string, true> = { aud: true, azp: true, scope: true, act: true, may_act: true, sub: true, typ: true };

/**
 * JWT の中身 (ヘッダー・ペイロード・署名) を表示する。
 * jwks を渡すとその鍵で、渡さなければ Keycloak の jwks_uri から取った鍵で署名を検証する。
 */
export function JwtView({ raw, jwks }: { raw: string; jwks?: Jwks }) {
  const now = useNow();
  const decoded = decodeJwt(raw);
  if (!decoded) {
    return (
      <Callout kind="warn">
        {t(
          'JWT ではありません。Keycloak 以外が発行した不透明 (opaque) トークンか、文字列が途中で切れています。',
          'This is not a JWT. It is either an opaque token issued by something other than Keycloak, or the string is truncated.',
        )}
      </Callout>
    );
  }
  const { header, payload, parts } = decoded;
  const typ = String(payload.typ ?? '');

  return (
    <div className="space-y-4 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Badge color="indigo">{TYP_LABEL[typ] ? tr(TYP_LABEL[typ]) : typ || 'JWT'}</Badge>
        {payload.azp !== undefined && <Badge>azp: {String(payload.azp)}</Badge>}
        <Badge color="amber">aud: {audOf(payload).join(', ') || t('(なし)', '(none)')}</Badge>
        {payload.preferred_username !== undefined && <Badge color="sky">{String(payload.preferred_username)}</Badge>}
        <Badge color={typeof payload.exp === 'number' && payload.exp * 1000 < now ? 'red' : 'green'}>{expiryText(payload.exp, now)}</Badge>
        {payload.act !== undefined && <Badge color="violet">{t('act あり (委任)', 'has act (delegation)')}</Badge>}
        {payload.may_act !== undefined && <Badge color="violet">{t('may_act あり', 'has may_act')}</Badge>}
      </div>

      <div className="rounded-md border border-slate-200 bg-slate-50 p-3">
        <div className="mb-1 flex items-center justify-between text-xs text-slate-500">
          <span>
            <span className="text-rose-600">{t('ヘッダー', 'header')}</span> . <span className="text-violet-700">{t('ペイロード', 'payload')}</span> .{' '}
            <span className="text-sky-700">{t('署名', 'signature')}</span> {t('(それぞれ base64url)', '(each base64url-encoded)')}
          </span>
          <CopyButton text={raw} />
        </div>
        <div className="font-mono text-[11px] leading-relaxed break-all">
          <span className="text-rose-600">{parts[0]}</span>.<span className="text-violet-700">{parts[1]}</span>.<span className="text-sky-700">{parts[2]}</span>
        </div>
      </div>

      <div>
        <h4 className="mb-1 text-xs font-semibold text-slate-600">{t('ヘッダー', 'Header')}</h4>
        <table className="w-full text-xs">
          <tbody>
            {Object.entries(header).map(([k, v]) => (
              <tr key={k} className="border-b border-slate-100 align-top">
                <td className="w-36 py-1 pr-2 font-mono font-semibold">{k}</td>
                <td className="py-1 pr-2 font-mono break-all">{typeof v === 'object' ? JSON.stringify(v) : String(v)}</td>
                <td className="w-[38%] py-1 text-slate-500">{HEADER_INFO[k] && tr(HEADER_INFO[k])}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div>
        <h4 className="mb-1 text-xs font-semibold text-slate-600">{t('ペイロード (クレーム)', 'Payload (claims)')}</h4>
        <ClaimsTable payload={payload} now={now} />
      </div>

      <SignatureCheck key={raw} raw={raw} jwks={jwks} />
    </div>
  );
}

const b64urlEncode = (s: string) =>
  btoa(String.fromCharCode(...new TextEncoder().encode(s)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

/** ペイロードを 1 か所書き換えて、署名はそのままにしたトークン */
function tamper(raw: string): { token: string; change: string } {
  const [h, , s] = raw.trim().split('.');
  const payload = decodeJwt(raw)!.payload;
  const field = 'preferred_username' in payload ? 'preferred_username' : 'sub';
  const changed = { ...payload, [field]: 'mallory' };
  return { token: `${h}.${b64urlEncode(JSON.stringify(changed))}.${s}`, change: `${field}: ${JSON.stringify(payload[field])} → "mallory"` };
}

type CheckState = { result: JwsVerification; source: string; keyCount: number; tampered?: string } | { error: string };

function SignatureCheck({ raw, jwks }: { raw: string; jwks?: Jwks }) {
  const [state, setState] = useState<CheckState | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(tamperIt: boolean) {
    setBusy(true);
    try {
      let keys = jwks;
      let source = t('貼り付けた JWKS', 'the pasted JWKS');
      if (!keys) {
        source = endpoints().certs;
        const entry = await send({ from: 'browser', to: 'keycloak', label: t('JWKS を取得 (署名検証用の公開鍵)', 'Fetch the JWKS (public keys for signature verification)'), method: 'GET', url: source });
        const body = responseJson(entry);
        if (!isJwks(body)) {
          setState({ error: `${t('JWKS を取得できませんでした', 'Could not fetch the JWKS')}: ${entry.error ?? entry.response?.status ?? ''}` });
          return;
        }
        keys = body;
      }
      const target = tamperIt ? tamper(raw) : null;
      setState({ result: await verifyJws(target?.token ?? raw, keys), source, keyCount: keys.keys.length, tampered: target?.change });
    } catch (e) {
      setState({ error: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2 rounded-md border border-slate-200 p-3">
      <h4 className="text-xs font-semibold text-slate-600">{t('署名の検証', 'Signature verification')}</h4>
      <p className="text-xs text-slate-500">
        {jwks
          ? t('貼り付けた JWKS の中から kid が一致する公開鍵を選び、ブラウザの WebCrypto で署名を検証します。', 'Picks the public key with the matching kid from the pasted JWKS and verifies the signature with WebCrypto in your browser.')
          : t(
              'Keycloak の JWKS (jwks_uri = /protocol/openid-connect/certs) から kid が一致する公開鍵を取り、ブラウザの WebCrypto で署名を検証します。リソースサーバーが Keycloak に毎回問い合わせずにトークンを検証するのと同じ手順です。',
              "Fetches the public key with the matching kid from Keycloak's JWKS (jwks_uri = /protocol/openid-connect/certs) and verifies the signature with WebCrypto in your browser — the same steps a resource server follows to validate tokens without calling Keycloak each time.",
            )}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button small variant="secondary" disabled={busy} onClick={() => void run(false)}>
          {t('署名を検証する', 'Verify the signature')}
        </Button>
        <Button small variant="ghost" disabled={busy} onClick={() => void run(true)}>
          {t('ペイロードを改ざんして検証する', 'Tamper with the payload and verify')}
        </Button>
      </div>
      {state && 'error' in state && <Callout kind="danger">{state.error}</Callout>}
      {state && 'result' in state && <SignatureSteps result={state.result} source={state.source} keyCount={state.keyCount} tampered={state.tampered} payload={decodeJwt(raw)?.payload} />}
    </div>
  );
}

function Step({ n, title, status, children }: { n: number; title: ReactNode; status?: 'ok' | 'ng' | 'warn'; children: ReactNode }) {
  const ring = status === 'ok' ? 'bg-emerald-600' : status === 'ng' ? 'bg-rose-600' : status === 'warn' ? 'bg-amber-500' : 'bg-slate-500';
  return (
    <li className="flex gap-2">
      <span className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold text-white ${ring}`}>{n}</span>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="text-xs font-semibold text-slate-800">{title}</div>
        <div className="space-y-1 text-xs text-slate-600">{children}</div>
      </div>
    </li>
  );
}

const Mono = ({ children }: { children: ReactNode }) => <code className="rounded bg-slate-100 px-1 font-mono text-[11px] break-all text-slate-800">{children}</code>;

const shorten = (s: string, head = 48, tail = 24) => (s.length > head + tail + 3 ? `${s.slice(0, head)}…${s.slice(-tail)}` : s);

/** 署名検証の手順を、実際の値を添えて 1 ステップずつ見せる */
export function SignatureSteps({
  result,
  source,
  keyCount,
  tampered,
  payload,
}: {
  result: JwsVerification;
  source: string;
  keyCount: number;
  tampered?: string;
  payload?: Record<string, unknown>;
}) {
  const now = useNow();
  const k = result.key;
  const verdict =
    result.valid === true ? (
      <div className="rounded bg-emerald-50 px-2 py-1 font-semibold text-emerald-800">{t('✅ 一致しました — 署名は正しい (このトークンは改ざんされていない)', '✅ Match — the signature is valid (the token has not been altered)')}</div>
    ) : result.valid === false ? (
      <div className="rounded bg-rose-50 px-2 py-1 font-semibold text-rose-800">
        {t('❌ 一致しません — 中身が書き換えられたか、別の鍵で署名されています', '❌ No match — the content was modified or it was signed with a different key')}
      </div>
    ) : null;

  return (
    <div className="space-y-2">
      {tampered && (
        <Callout kind="warn" title={t('改ざんしたトークンで検証しています', 'Verifying a tampered token')}>
          {t('ペイロードの 1 か所だけを書き換え、ヘッダーと署名は元のままにしました', 'Only one field of the payload was changed; the header and signature are unchanged')}: <Mono>{tampered}</Mono>
        </Callout>
      )}
      <ol className="space-y-3">
        <Step n={1} title={t('ヘッダーから alg と kid を読む', 'Read alg and kid from the header')}>
          <div>
            alg = <Mono>{result.alg || '—'}</Mono>
            {result.scheme && <span className="ml-1 text-slate-500">({result.scheme})</span>} / kid = <Mono>{result.kid ?? t('(なし)', '(none)')}</Mono>
          </div>
          <div className="text-slate-500">
            {t(
              '受け入れる alg はトークンの言いなりにせず、検証する側で決めておきます (alg=none や、公開鍵を HMAC の鍵として使わせる RS256→HS256 のすり替えを防ぐため)。',
              "Decide which algorithms you accept on the verifier side instead of trusting the token's header (this blocks alg=none and the RS256→HS256 confusion attack that uses the public key as an HMAC secret).",
            )}
          </div>
        </Step>

        {result.problem === 'alg-none' || result.problem === 'unsupported-alg' ? (
          <Step n={2} title={t('検証できません', 'Cannot verify')} status="ng">
            {result.problem === 'alg-none'
              ? t('alg=none は「署名なし」という意味です。受け入れてはいけません。', 'alg=none means "unsigned". Never accept it.')
              : t(`このツールは alg=${result.alg} に対応していません。`, `This tool does not support alg=${result.alg}.`)}
          </Step>
        ) : result.problem === 'hmac' ? (
          <Step n={2} title={t('公開鍵では検証できない (HMAC)', 'Not verifiable with a public key (HMAC)')} status="warn">
            <div>
              {t(
                `alg=${result.alg} は共有鍵による HMAC です。Keycloak のリフレッシュトークンはレルムの HMAC 鍵で署名されていて、その鍵は JWKS に公開されません。検証できるのは Keycloak だけです。クライアントはリフレッシュトークンの中身を解釈せず、そのまま Keycloak に送り返して使います。`,
                `alg=${result.alg} is an HMAC with a shared secret. Keycloak signs refresh tokens with the realm's HMAC key, which is never published in the JWKS, so only Keycloak can verify them. Clients should treat refresh tokens as opaque and just send them back to Keycloak.`,
              )}
            </div>
            <div>
              {t('参考: 署名対象のハッシュ', 'For reference, hash of the signing input')} ({result.hash}) = <Mono>{result.digestHex}</Mono>
            </div>
          </Step>
        ) : (
          <>
            <Step n={2} title={t('JWKS から kid が一致する公開鍵を選ぶ', 'Pick the key whose kid matches from the JWKS')} status={k ? undefined : 'ng'}>
              <div>
                {t('鍵の取得元', 'Keys from')}: <Mono>{source}</Mono> ({t(`${keyCount} 本`, `${keyCount} keys`)})
              </div>
              {k ? (
                <div>
                  {t('使う鍵', 'Selected key')}: kid=<Mono>{k.kid ?? '—'}</Mono> kty=<Mono>{k.kty}</Mono> {k.alg && <>alg=<Mono>{k.alg}</Mono> </>}
                  {k.use && <>use=<Mono>{k.use}</Mono> </>}
                  <span className="text-slate-500">({keySize(k)})</span>
                  {k.e && (
                    <>
                      {' '}
                      e=<Mono>{k.e}</Mono> <span className="text-slate-500">(= {rsaExponent(k.e)})</span>
                    </>
                  )}
                </div>
              ) : (
                <div className="text-rose-700">
                  {t(
                    '一致する鍵がありません。別の発行者 (別のレルム・別のサーバー) のトークンか、鍵ローテーションで古い鍵が消えた可能性があります。',
                    'No matching key. The token may come from a different issuer (another realm or server), or the old key was removed by key rotation.',
                  )}
                </div>
              )}
              <div className="text-slate-500">
                {t(
                  'リソースサーバーは JWKS をキャッシュしておき、知らない kid が来たときだけ取り直します (これで鍵ローテーションに追従できる)。',
                  'Resource servers cache the JWKS and only refetch it when an unknown kid shows up — that is how they keep up with key rotation.',
                )}
              </div>
            </Step>

            <Step n={3} title={t('署名対象 (signing input) を作る', 'Build the signing input')}>
              <div>
                ASCII( base64url({t('ヘッダー', 'header')}) + "." + base64url({t('ペイロード', 'payload')}) ) = <Mono>{shorten(result.signingInput)}</Mono>{' '}
                <span className="text-slate-500">({t(`${result.signingInputBytes} バイト`, `${result.signingInputBytes} bytes`)})</span>
              </div>
              <div className="text-slate-500">
                {t(
                  'JSON を組み立て直すのではなく、トークンに書かれている最初の 2 つの部分の文字列をそのまま使います。1 文字でも違えば結果が変わります。',
                  'Use the exact characters of the first two parts as they appear in the token — not re-serialized JSON. A single different character changes the result.',
                )}
              </div>
            </Step>

            <Step n={4} title={t(`${result.hash} でハッシュする`, `Hash it with ${result.hash}`)}>
              <div>
                {result.hash}(signing input) = <Mono>{result.digestHex}</Mono>
              </div>
            </Step>

            <Step n={5} title={t('署名 (3 番目の部分) をデコードする', 'Decode the signature (third part)')}>
              <div>
                base64url → {t(`${result.signatureBytes} バイト`, `${result.signatureBytes} bytes`)}
                {k?.kty === 'RSA' && (
                  <span className="text-slate-500">
                    {' '}
                    {t(`(RSA の署名は鍵長と同じ長さ: ${keySize(k)})`, `(an RSA signature is as long as the key: ${keySize(k)})`)}
                  </span>
                )}
                {k?.kty === 'EC' && <span className="text-slate-500"> {t('(ECDSA の署名は r と s を連結したもの)', '(an ECDSA signature is r and s concatenated)')}</span>}
              </div>
            </Step>

            <Step n={6} title={t(`${result.scheme ?? result.alg} で検証する`, `Verify with ${result.scheme ?? result.alg}`)} status={result.valid === true ? 'ok' : result.valid === false ? 'ng' : k ? 'warn' : undefined}>
              {k && <div className="text-slate-500">{schemeExplanation(result.alg)}</div>}
              {verdict}
              {result.problem === 'crypto-error' && (
                <div className="text-amber-700">
                  {t('WebCrypto で検証できませんでした', 'WebCrypto could not verify it')}: {result.detail}
                </div>
              )}
              {!k && <div className="text-slate-500">{t('鍵がないので検証できません。', 'Without a key there is nothing to verify against.')}</div>}
            </Step>
          </>
        )}

        <Step n={result.problem === 'hmac' || result.problem === 'alg-none' || result.problem === 'unsupported-alg' ? 3 : 7} title={t('署名 OK ≠ 受け入れてよい', 'Valid signature ≠ accept the token')}>
          <div>
            {t(
              '署名が示すのは「Keycloak の秘密鍵で作られ、その後書き換えられていない」ことだけです。受け入れる前に、中身を別にチェックします:',
              'A signature only proves that the token was made with Keycloak’s private key and has not been changed since. Before accepting it, check the content separately:',
            )}
          </div>
          {payload && (
            <ul className="list-disc space-y-0.5 pl-5">
              <li>
                iss = <Mono>{String(payload.iss ?? '—')}</Mono>{' '}
                {payload.iss === config.issuer ? t('✅ このレルムの issuer', '✅ this realm’s issuer') : t('⚠️ このレルムの issuer ではない', '⚠️ not this realm’s issuer')}
              </li>
              <li>
                aud = <Mono>{audOf(payload).join(', ') || t('(なし)', '(none)')}</Mono> — {t('自分 (リソースサーバー) 宛てか', 'is it addressed to me (this resource server)?')}
              </li>
              <li>
                exp = <Mono>{String(payload.exp ?? '—')}</Mono>
                {typeof payload.exp === 'number' && (
                  <>
                    {' '}
                    ({fmtEpoch(payload.exp)}) {payload.exp * 1000 > now ? t('✅ 有効期限内', '✅ not expired') : t('❌ 期限切れ', '❌ expired')}
                  </>
                )}
              </li>
              <li>
                typ = <Mono>{String(payload.typ ?? '—')}</Mono> — {t('アクセストークン (Bearer) か。ID トークンやリフレッシュトークンを API に使わせない', 'is it an access token (Bearer)? Never let an ID token or refresh token be used against an API')}
              </li>
              <li>{t('scope / ロール — その操作に必要な権限を持っているか', 'scope / roles — does it carry the permission this operation needs?')}</li>
            </ul>
          )}
          <div className="text-slate-500">
            {t(
              'また、署名の検証だけではログアウトや失効に気づけません。即時に知りたい場合はイントロスペクション (/token/introspect) で Keycloak に問い合わせます。',
              'Signature checks also cannot detect logout or revocation. If you need to know immediately, ask Keycloak via token introspection (/token/introspect).',
            )}
          </div>
        </Step>
      </ol>
    </div>
  );
}

function schemeExplanation(alg: string): string {
  if (alg.startsWith('RS'))
    return t(
      '公開鍵 (n, e) で 署名^e mod n を計算すると、署名者が埋め込んだハッシュ値 (DigestInfo 付き) が取り出せます。それが手順 4 のハッシュと一致すれば正しい署名です。この関係を満たす値を作れるのは、秘密鍵を持つ Keycloak だけです。',
      'Computing signature^e mod n with the public key (n, e) recovers the hash (wrapped in DigestInfo) that the signer embedded. If it equals the hash from step 4, the signature is valid. Only Keycloak, which holds the private key, can produce a value with that property.',
    );
  if (alg.startsWith('PS'))
    return t(
      'RSASSA-PSS は乱数 (salt) を混ぜてから署名するので、同じ内容でも署名は毎回変わります。検証では、公開鍵で取り出した値が手順 4 のハッシュと salt から正しく組み立てられているかを確かめます。',
      'RSASSA-PSS mixes in a random salt before signing, so the signature differs every time even for the same content. Verification checks that the value recovered with the public key is correctly built from the hash in step 4 and the salt.',
    );
  if (alg.startsWith('ES'))
    return t(
      'ECDSA では、署名 (r, s)・公開鍵 (曲線上の点 x, y)・手順 4 のハッシュから曲線上の点を計算し、その x 座標が r と一致するかを見ます。',
      'With ECDSA, a point on the curve is computed from the signature (r, s), the public key (the curve point x, y) and the hash from step 4; the signature is valid if its x coordinate equals r.',
    );
  return t('公開鍵と署名対象から、署名が正しく作られているかを計算で確かめます。', 'The public key and the signing input are used to check mathematically that the signature was produced correctly.');
}

export function ClaimValue({ name, value, now }: { name: string; value: unknown; now: number }) {
  if (TIME_CLAIMS[name] && typeof value === 'number') {
    return (
      <span>
        <span className="font-mono">{value}</span>
        <span className="ml-1 text-slate-500">
          ({fmtEpoch(value)}
          {name === 'exp' ? ` / ${expiryText(value, now)}` : ''})
        </span>
      </span>
    );
  }
  if (typeof value === 'object' && value !== null) {
    return <code className="font-mono break-all whitespace-pre-wrap">{JSON.stringify(value)}</code>;
  }
  return <span className="font-mono break-all">{String(value)}</span>;
}

export function ClaimsTable({ payload, now }: { payload: Record<string, unknown>; now: number }) {
  return (
    <table className="w-full text-xs">
      <tbody>
        {Object.entries(payload).map(([k, v]) => (
          <tr key={k} className={`border-b border-slate-100 align-top ${HIGHLIGHT[k] ? 'bg-amber-50/60' : ''}`}>
            <td className="w-36 py-1.5 pr-2 font-mono font-semibold">{k}</td>
            <td className="py-1.5 pr-2">
              <ClaimValue name={k} value={v} now={now} />
            </td>
            <td className="w-[38%] py-1.5 text-slate-500">{CLAIM_INFO[k] && tr(CLAIM_INFO[k])}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
