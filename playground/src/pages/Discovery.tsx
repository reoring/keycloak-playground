import { useState, type ReactNode } from 'react';
import { HttpExchange } from '../components/HttpExchange';
import { JsonView } from '../components/JsonView';
import { Badge, Callout, Page, Step } from '../components/ui';
import { config, endpoints } from '../lib/config';
import type { RequestSpec } from '../lib/http';
import { decodeJwt } from '../lib/jwt';
import { Link } from '../lib/router';
import { simulated } from '../lib/simulation';
import { t, tr, type Text } from '../lib/i18n';
import { KIND_LABEL, useWallet, type WalletToken } from '../lib/wallet';

const FIELDS: Array<[string, { ja: ReactNode; en: ReactNode }]> = [
  [
    'issuer',
    {
      ja: <>トークンの <code>iss</code> と完全一致しなければならない値。発行元の URL + <code>/realms/playground</code></>,
      en: <>Must exactly match the token's <code>iss</code>. Issuer base URL + <code>/realms/playground</code></>,
    },
  ],
  ['authorization_endpoint', { ja: 'ブラウザを送る先 (認可リクエスト)。ログイン画面・同意画面はここから出る', en: "Where the browser is sent (authorization request). The login and consent screens are served from here" }],
  ['token_endpoint', { ja: 'コード交換・リフレッシュ・クライアントクレデンシャル・デバイスコード・トークン交換など、すべてのグラントの送り先 (バックチャネル)', en: "Where every grant is sent (back channel): code exchange, refresh, client credentials, device code, token exchange, and so on" }],
  ['userinfo_endpoint', { ja: 'アクセストークンでユーザー情報を取得する (openid スコープ必須)', en: "Gets user information with an access token (requires the openid scope)" }],
  ['introspection_endpoint', { ja: 'トークンが有効かをリソースサーバーが問い合わせる (RFC 7662)。Keycloak ではアクセストークンの aud に入っているクライアントだけが active: true を得る', en: "Lets a resource server ask whether a token is valid (RFC 7662). In Keycloak only clients listed in the access token's aud get active: true" }],
  ['revocation_endpoint', { ja: 'トークンを失効させる (RFC 7009)', en: "Revokes a token (RFC 7009)" }],
  ['end_session_endpoint', { ja: 'RP-Initiated Logout。id_token_hint と post_logout_redirect_uri を付けてブラウザを送る', en: "RP-Initiated Logout. Send the browser here with id_token_hint and post_logout_redirect_uri" }],
  ['device_authorization_endpoint', { ja: 'デバイス認可グラント (RFC 8628) の開始。device_code と user_code を発行する', en: "Starts the device authorization grant (RFC 8628). Issues device_code and user_code" }],
  ['pushed_authorization_request_endpoint', { ja: 'PAR (RFC 9126)。認可リクエストのパラメータを先にバックチャネルで登録する', en: "PAR (RFC 9126). Registers the authorization request parameters over the back channel first" }],
  ['jwks_uri', { ja: '署名検証用の公開鍵の一覧 (JWKS)。リソースサーバーはこれをキャッシュしてローカル検証する', en: "The list of public keys for signature verification (JWKS). Resource servers cache it and verify locally" }],
  ['grant_types_supported', { ja: 'サーバーとして対応しているグラント。クライアントごとに有効なものはさらに絞られる (例: cli はデバイスグラントだけ)', en: "Grants the server supports. Each client is further limited to the ones enabled for it (e.g. cli only has the device grant)" }],
  ['response_types_supported', { ja: '認可エンドポイントの response_type。現在は code (認可コード) だけを使うのが推奨。token / id_token を含むものは非推奨のインプリシットフロー', en: "response_type values for the authorization endpoint. Using only code (authorization code) is recommended today; those containing token / id_token are the deprecated implicit flow" }],
  ['code_challenge_methods_supported', { ja: 'PKCE の方式。plain も載っているが、spa / agent-chat はクライアント設定で S256 必須にしている', en: "PKCE methods. plain is listed too, but spa / agent-chat require S256 in their client settings" }],
  ['scopes_supported', { ja: 'レルムのクライアントスコープ。実際に要求できるのは、そのクライアントに割り当てたデフォルト / オプションスコープだけ', en: "The realm's client scopes. A client can actually request only the default / optional scopes assigned to it" }],
  ['token_endpoint_auth_methods_supported', { ja: 'クライアント認証の方式。この playground では client_secret_basic / client_secret_post を使う', en: "Client authentication methods. This playground uses client_secret_basic / client_secret_post" }],
  ['id_token_signing_alg_values_supported', { ja: 'ID トークンに使える署名アルゴリズム。既定は RS256 (レルムの RSA 鍵)', en: "Signature algorithms available for ID tokens. Default is RS256 (the realm's RSA key)" }],
  ['backchannel_logout_supported', { ja: 'ログアウト時に Keycloak からクライアントへ logout_token を直接 POST できる (web-app で設定済み)', en: "On logout, Keycloak can POST a logout_token directly to the client (configured for web-app)" }],
  ['dpop_signing_alg_values_supported', { ja: 'DPoP (RFC 9449) の証明 JWT に使えるアルゴリズム。DPoP を使うとトークンが鍵に束縛され、盗まれても使えない', en: "Algorithms allowed for DPoP (RFC 9449) proof JWTs. With DPoP, tokens are bound to a key and are useless if stolen" }],
  ['authorization_response_iss_parameter_supported', { ja: '認可レスポンスに iss を付ける (RFC 9207)。callback の iss を issuer と照合して mix-up 攻撃を防ぐ', en: "Adds iss to the authorization response (RFC 9207). Compare the callback's iss with issuer to prevent mix-up attacks" }],
];

const KEY_FIELDS: Array<[string, Text]> = [
  ['kid', { ja: '鍵 ID。JWT ヘッダーの kid と照合して検証に使う鍵を選ぶ', en: "Key ID. Matched against the JWT header's kid to pick the verification key" }],
  ['kty', { ja: '鍵の種類 (RSA / EC / OKP)', en: "Key type (RSA / EC / OKP)" }],
  ['alg', { ja: 'アルゴリズム', en: "Algorithm" }],
  ['use', { ja: 'sig = 署名検証用 / enc = 暗号化用', en: "sig = signature verification / enc = encryption" }],
  ['x5t', { ja: '証明書の SHA-1 サムプリント (x5t#S256 は SHA-256)', en: "SHA-1 thumbprint of the certificate (x5t#S256 is SHA-256)" }],
];

function show(v: unknown): ReactNode {
  if (v === undefined) return <span className="text-slate-400">{t('(なし)', '(none)')}</span>;
  if (Array.isArray(v))
    return (
      <div className="flex flex-wrap gap-1">
        {v.map((x) => (
          <code key={String(x)} className="rounded bg-slate-100 px-1 font-mono text-[11px]">
            {String(x)}
          </code>
        ))}
      </div>
    );
  return <span className="font-mono break-all">{String(v)}</span>;
}

export function Discovery() {
  const ep = endpoints();
  const tokens = useWallet();
  const [doc, setDoc] = useState<Record<string, unknown> | null>(null);
  const [keys, setKeys] = useState<Array<Record<string, unknown>> | null>(null);

  const discoverySpec: RequestSpec = { from: 'browser', to: 'keycloak', label: 'OIDC Discovery (openid-configuration)', method: 'GET', url: ep.discovery };
  const jwksUri = typeof doc?.jwks_uri === 'string' ? doc.jwks_uri : ep.certs;
  const certsSpec: RequestSpec = { from: 'browser', to: 'keycloak', label: t('JWKS (公開鍵の一覧)', 'JWKS (public key list)'), method: 'GET', url: jwksUri };

  const byKid = new Map<string, WalletToken[]>();
  for (const tok of tokens) {
    const kid = decodeJwt(tok.raw)?.header.kid;
    if (typeof kid === 'string') byKid.set(kid, [...(byKid.get(kid) ?? []), tok]);
  }
  const knownKids = new Set((keys ?? []).map((k) => String(k.kid)));
  const unknownKids = [...byKid.entries()].filter(([kid]) => !knownKids.has(kid));

  return (
    <Page
      title="Discovery / JWKS"
      lead={
        simulated ? t(
          '模擬レルムのエンドポイント一覧と、このタブで生成した署名検証用の公開鍵を取得します。再読み込みで鍵も変わります。HS512 の秘密鍵は JWKS に含まれません。',
          'Inspect the simulated endpoints and the public verification key generated in this tab. Reloading rotates the key. The HS512 secret is not published in the JWKS.',
        ) :
        t(
        <>
          <p>
            OIDC クライアントやリソースサーバーは、エンドポイントの URL や対応機能をハードコードせず、<code>/.well-known/openid-configuration</code> (Discovery ドキュメント) から読み取ります。
            トークンの署名を検証する公開鍵は <code>jwks_uri</code> (JWKS) から取得します。どちらも認証不要の GET です。
          </p>
          <p>
            issuer は Keycloak の <code>KC_HOSTNAME</code> (<code>{config.keycloakUrl}</code>) で固定されています。playground サーバーはコンテナ内から <code>http://keycloak:8080</code> で Keycloak に接続しますが、
            <code>KC_HOSTNAME_BACKCHANNEL_DYNAMIC=true</code> によりバックチャネルの URL はリクエストのホストから決まり、iss は <code>{config.issuer}</code> のまま変わりません。
          </p>
        </>,
        <>
          <p>
            OIDC clients and resource servers do not hard-code endpoint URLs or supported features; they read them from <code>/.well-known/openid-configuration</code> (the Discovery document).
            The public keys for verifying token signatures come from <code>jwks_uri</code> (JWKS). Both are unauthenticated GETs.
          </p>
          <p>
            The issuer is fixed by Keycloak's <code>KC_HOSTNAME</code> (<code>{config.keycloakUrl}</code>). The playground server connects to Keycloak from inside the container at <code>http://keycloak:8080</code>, but
            with <code>KC_HOSTNAME_BACKCHANNEL_DYNAMIC=true</code> the back-channel URLs follow the request host, and iss stays <code>{config.issuer}</code>.
          </p>
        </>,
        )
      }
    >
      <Step n={1} title={t('Discovery ドキュメントを取得する', 'Fetch the Discovery document')} done={!!doc}>
        <HttpExchange spec={discoverySpec} sendLabel={t('取得', 'Fetch')} onResponse={(entry, json) => setDoc(entry.response?.status === 200 && json ? json : null)} />
        {doc && (
          <>
            <table className="w-full text-xs">
              <tbody>
                {FIELDS.map(([k, d]) => (
                  <tr key={k} className="border-b border-slate-100 align-top">
                    <td className="w-56 py-1.5 pr-2 font-mono font-semibold break-all">{k}</td>
                    <td className="py-1.5 pr-2">
                      {show(doc[k])}
                      {k === 'issuer' && (doc[k] === config.issuer ? <span className="ml-2 text-emerald-700">{t('✓ playground が期待する issuer と一致', '✓ Matches the issuer the playground expects')}</span> : <span className="ml-2 text-rose-700">{t(`✗ 期待値 ${config.issuer} と違う`, `✗ Differs from the expected ${config.issuer}`)}</span>)}
                    </td>
                    <td className="w-[38%] py-1.5 text-slate-500">{t(d.ja, d.en)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <details className="text-xs">
              <summary className="cursor-pointer font-semibold text-slate-600">{t(`全フィールド (${Object.keys(doc).length} 個) の JSON`, `JSON of all fields (${Object.keys(doc).length})`)}</summary>
              <div className="mt-2">
                <JsonView value={doc} />
              </div>
            </details>
          </>
        )}
      </Step>

      <Step n={2} title={t('JWKS (署名検証用の公開鍵) を取得する', 'Fetch the JWKS (public keys for signature verification)')} done={!!keys}>
        <p className="text-xs text-slate-600">{t('URL は Discovery の jwks_uri です (未取得なら既定の certs エンドポイント)。', "The URL is Discovery's jwks_uri (the default certs endpoint if not fetched yet).")}</p>
        <HttpExchange
          spec={certsSpec}
          sendLabel={t('取得', 'Fetch')}
          onResponse={(entry, json) => setKeys(entry.response?.status === 200 && Array.isArray(json?.keys) ? (json.keys as Array<Record<string, unknown>>) : null)}
        />
        {keys && (
          <>
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-left text-slate-500">
                  {KEY_FIELDS.map(([k, d]) => (
                    <th key={k} className="py-1 pr-2" title={tr(d)}>
                      {k}
                    </th>
                  ))}
                  <th className="py-1">{t('ウォレットのトークン', 'Wallet tokens')}</th>
                </tr>
              </thead>
              <tbody>
                {keys.map((k) => {
                  const kid = String(k.kid);
                  const signed = byKid.get(kid) ?? [];
                  return (
                    <tr key={kid} className="border-b border-slate-100 align-top">
                      <td className="max-w-48 py-1.5 pr-2 font-mono break-all">{kid}</td>
                      <td className="py-1.5 pr-2 font-mono">{String(k.kty)}</td>
                      <td className="py-1.5 pr-2 font-mono">{String(k.alg)}</td>
                      <td className="py-1.5 pr-2">
                        <Badge color={k.use === 'sig' ? 'green' : 'slate'}>{String(k.use)}</Badge>
                      </td>
                      <td className="max-w-40 py-1.5 pr-2 font-mono break-all">{k.x5t ? String(k.x5t) : '—'}</td>
                      <td className="py-1.5">
                        {signed.length ? (
                          <span className="text-emerald-700">
                            {t(`✓ ${signed.length} 件がこの鍵で署名`, `✓ ${signed.length} signed with this key`)} ({[...new Set(signed.map((tok) => tr(KIND_LABEL[tok.kind])))].join(' / ')})
                          </span>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <ul className="space-y-0.5 text-xs text-slate-500">
              {KEY_FIELDS.map(([k, d]) => (
                <li key={k}>
                  <code className="font-mono font-semibold">{k}</code>: {tr(d)}
                </li>
              ))}
            </ul>
            {unknownKids.length > 0 && (
              <Callout kind="info" title={t('JWKS にない kid のトークン', 'Tokens whose kid is not in the JWKS')}>
                <ul>
                  {unknownKids.map(([kid, list]) => (
                    <li key={kid}>
                      <code>{kid}</code> ({String(decodeJwt(list[0].raw)?.header.alg)}) — {[...new Set(list.map((tok) => tr(KIND_LABEL[tok.kind])))].join(' / ')} {t(`${list.length} 件`, `(${list.length})`)}
                    </li>
                  ))}
                </ul>
                <p>
                  {t(
                  <>
                  Keycloak のリフレッシュトークンは HS512 (レルムの HMAC 共通鍵) で署名されます。共通鍵は公開できないので JWKS には載らず、検証できるのは Keycloak だけです。
                  RS256 の kid が JWKS にない場合は、鍵がローテーションされる前に発行された古いトークンです。
                  </>,
                  <>
                  Keycloak refresh tokens are signed with HS512 (the realm's shared HMAC key). A shared key cannot be published, so it is not in the JWKS and only Keycloak can verify them.
                  If an RS256 kid is missing from the JWKS, the token is an old one issued before the key was rotated.
                  </>,
                  )}
                </p>
              </Callout>
            )}
            <details className="text-xs">
              <summary className="cursor-pointer font-semibold text-slate-600">{t('JWKS の JSON (n / e が RSA 公開鍵本体)', 'JWKS JSON (n / e are the RSA public key itself)')}</summary>
              <div className="mt-2">
                <JsonView value={{ keys }} />
              </div>
            </details>
          </>
        )}
      </Step>

      <Callout kind="tip" title={t('試してみよう', 'Try it')}>
        {t(
        <>
        <ul>
          <li>
            <Link to="/inspect/tokens">トークンウォレット</Link>でアクセストークンのヘッダーを見る → <code>alg: RS256</code> と <code>kid</code> が、上の JWKS の <code>use: sig</code> の鍵と一致する
          </li>
          <li>
            リフレッシュトークンのヘッダーは <code>alg: HS512</code> で、kid は JWKS に載っていない (Keycloak 専用の共通鍵)
          </li>
          <li>
            Discovery の URL のレルム名を変えて送る (例 <code>/realms/nope/...</code>) → 存在しないレルムなので 404
          </li>
          <li>
            <code>scopes_supported</code> にはレルムの全クライアントスコープが並ぶが、spa で <code>inventory</code> を要求しても付与されない → 理由は<Link to="/oidc/scopes">スコープとクレーム</Link>で確認
          </li>
        </ul>
        </>,
        <>
        <ul>
          <li>
            Look at an access token's header in the <Link to="/inspect/tokens">token wallet</Link> → <code>alg: RS256</code> and <code>kid</code> match the <code>use: sig</code> key in the JWKS above
          </li>
          <li>
            The refresh token's header has <code>alg: HS512</code>, and its kid is not in the JWKS (a shared key private to Keycloak)
          </li>
          <li>
            Change the realm name in the Discovery URL and send it (e.g. <code>/realms/nope/...</code>) → 404, since the realm does not exist
          </li>
          <li>
            <code>scopes_supported</code> lists every client scope in the realm, but requesting <code>inventory</code> with spa does not grant it → see why in <Link to="/oidc/scopes">Scopes and claims</Link>
          </li>
        </ul>
        </>,
        )}
      </Callout>

      <Callout kind="keycloak" title={t('管理コンソールで見るところ', 'Where to look in the admin console')}>
        {t(
        <>
        <ul>
          <li>
            鍵: <a href={`${ep.adminConsole}/realm-settings/keys`} target="_blank" rel="noreferrer">Realm settings → Keys</a>。rsa-generated (RS256 署名)、rsa-enc-generated (RSA-OAEP 暗号化)、hmac-generated-hs512 (HS512、リフレッシュトークンなど) が並ぶ。Providers タブで鍵の追加・優先度変更 (ローテーション) ができる
          </li>
          <li>
            Discovery の内容は Realm settings → General の「Endpoints: OpenID Endpoint Configuration」リンクからも開ける
          </li>
          <li>
            Hostname は環境変数 <code>KC_HOSTNAME</code> (サーバー全体) で決まる。リバースプロキシの裏で動かすときに iss がずれる原因の多くはここ
          </li>
        </ul>
        </>,
        <>
        <ul>
          <li>
            Keys: <a href={`${ep.adminConsole}/realm-settings/keys`} target="_blank" rel="noreferrer">Realm settings → Keys</a>. You will see rsa-generated (RS256 signing), rsa-enc-generated (RSA-OAEP encryption), and hmac-generated-hs512 (HS512, refresh tokens etc.). The Providers tab lets you add keys and change priority (rotation)
          </li>
          <li>
            The Discovery document can also be opened from the "Endpoints: OpenID Endpoint Configuration" link in Realm settings → General
          </li>
          <li>
            The hostname is determined by the <code>KC_HOSTNAME</code> environment variable (server-wide). Most iss mismatches behind a reverse proxy come from here
          </li>
        </ul>
        </>,
        )}
      </Callout>
    </Page>
  );
}
