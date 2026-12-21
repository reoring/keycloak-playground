import { useState } from 'react';
import { HttpExchange } from '../components/HttpExchange';
import { TokenPicker } from '../components/TokenPicker';
import { Badge, Callout, Card, Expectation, Field, Page, Section, Select } from '../components/ui';
import { endpoints } from '../lib/config';
import { clientAuthRows, type ClientAuthMethod, type RequestSpec } from '../lib/http';
import { t } from '../lib/i18n';
import { audOf, decodeJwt } from '../lib/jwt';
import { CLIENTS } from '../lib/realm';
import { Link } from '../lib/router';
import { kindOf, useWallet, wallet, type TokenKind } from '../lib/wallet';

const INTROSPECTORS = ['orders-api', 'inventory-api', 'web-app', 'batch-service'];
const REVOKERS = ['spa', 'web-app', 'cli', 'batch-service', 'orders-api', 'ai-agent'];
const AUTH_OPTIONS = [
  { value: 'client_secret_basic', label: 'client_secret_basic' },
  { value: 'client_secret_post', label: 'client_secret_post' },
];

/** ウォレットの取得元クライアント → なければ azp */
function tokenClient(raw: string): string {
  const azp = decodeJwt(raw)?.payload.azp;
  return wallet.findByRaw(raw)?.clientId ?? (typeof azp === 'string' ? azp : '');
}

function latest(kinds: TokenKind[]): string {
  return wallet.all().filter((tok) => kinds.includes(tok.kind) && tok.via !== 'DPoP').at(-1)?.raw ?? '';
}

/** 自分が aud に入っているクライアントを優先して選ぶ (アクセストークンのイントロスペクションの規則) */
function defaultIntrospector(raw: string): string {
  const payload = decodeJwt(raw)?.payload;
  if (payload?.typ === 'Bearer') return audOf(payload).find((a) => INTROSPECTORS.includes(a)) ?? 'orders-api';
  const owner = tokenClient(raw);
  return INTROSPECTORS.includes(owner) ? owner : 'orders-api';
}

export function TokenTools() {
  useWallet(); // ウォレットが変わったら再描画する
  return (
    <Page
      title={t('UserInfo / イントロスペクション / 失効', 'UserInfo / Introspection / Revocation')}
      lead={t(
        <>
          <p>
            トークンを受け取った側が使う 3 つのエンドポイントです。<strong>UserInfo</strong> はアクセストークンを出してユーザー情報をもらう (OIDC)、
            <strong>イントロスペクション</strong> (RFC 7662) はリソースサーバーが「このトークンはいま有効か」を Keycloak に問い合わせる、
            <strong>失効</strong> (RFC 7009) はクライアントが不要になったトークンを Keycloak に無効化させる、ためのものです。
          </p>
          <p>
            JWT は署名と exp だけでもローカルに検証できますが、それでは「ログアウトした」「失効させた」ことは分かりません。そこを補うのがイントロスペクションです。
          </p>
        </>,
        <>
          <p>
            Three endpoints used by parties that receive tokens. <strong>UserInfo</strong> returns user information in exchange for an access token (OIDC);
            <strong> introspection</strong> (RFC 7662) lets a resource server ask Keycloak "is this token valid right now?";
            <strong> revocation</strong> (RFC 7009) lets a client have Keycloak invalidate a token it no longer needs.
          </p>
          <p>
            A JWT can be verified locally with just its signature and exp, but that cannot tell you it was logged out or revoked. Introspection fills that gap.
          </p>
        </>,
      )}
    >
      <UserInfoSection />
      <IntrospectionSection />
      <RevocationSection />
      <Callout kind="info" title={t('関連ページ', 'Related pages')}>
        {t(
          <ul>
            <li>
              <Link to="/oidc/refresh">リフレッシュ</Link>: 失効させたあとにリフレッシュして "Session not active" を確かめる
            </li>
            <li>
              <Link to="/sts/chain">マイクロサービス連鎖</Link>: 「検証方式」を local (署名と exp だけ) と introspect で切り替えると、失効済みトークンの扱いの違いが見える
            </li>
            <li>
              <Link to="/inspect/events">Keycloak イベント</Link>: USER_INFO_REQUEST / INTROSPECT_TOKEN / REVOKE_GRANT が記録される
            </li>
          </ul>,
          <ul>
            <li>
              <Link to="/oidc/refresh">Refresh</Link>: refresh after revoking to confirm "Session not active"
            </li>
            <li>
              <Link to="/sts/chain">Microservice chain</Link>: switching the "verification mode" between local (signature and exp only) and introspect shows how revoked tokens are handled differently
            </li>
            <li>
              <Link to="/inspect/events">Keycloak events</Link>: USER_INFO_REQUEST / INTROSPECT_TOKEN / REVOKE_GRANT are recorded
            </li>
          </ul>,
        )}
      </Callout>
    </Page>
  );
}

function UserInfoSection() {
  const [token, setToken] = useState(() => latest(['access_token']));
  const from = tokenClient(token) || 'browser';
  const scope = decodeJwt(token)?.payload.scope;
  const hasOpenid = typeof scope === 'string' && scope.split(' ').includes('openid');
  const spec: RequestSpec = {
    from,
    to: 'keycloak',
    label: t('UserInfo リクエスト', 'UserInfo request'),
    method: 'GET',
    url: endpoints().userinfo,
    headers: [{ key: 'Authorization', value: `Bearer ${token}`, hint: t('アクセストークンを Bearer で送る (ID トークンではない)', 'Send the access token as Bearer (not the ID token)') }],
  };
  return (
    <Section title={t('UserInfo エンドポイント (OIDC)', 'UserInfo endpoint (OIDC)')}>
      <Card>
        <div className="space-y-3">
          <TokenPicker label={t('アクセストークン', 'Access token')} value={token} kinds={['access_token']} onChange={(raw) => setToken(raw)} hint={t('ログインで得たユーザーのアクセストークン', 'The user\'s access token obtained by logging in')} />
          {token && (
            <Expectation ok={hasOpenid}>
              {hasOpenid
                ? t('scope に openid があるので、ユーザーのクレーム (sub, preferred_username, email…) が JSON で返る', 'scope contains openid, so the user\'s claims (sub, preferred_username, email…) are returned as JSON')
                : t('scope に openid がない → 403。理由はボディではなく WWW-Authenticate ヘッダーに入る', 'scope has no openid → 403. The reason is in the WWW-Authenticate header, not the body')}
            </Expectation>
          )}
          <HttpExchange spec={spec} sendLabel={t('UserInfo を取得', 'Get UserInfo')} disabled={!token} />
          <Callout kind="keycloak" title={t('Keycloak の UserInfo のルール', 'Keycloak UserInfo rules')}>
            {t(
              <ul>
                <li>
                  UserInfo は OIDC の機能なので、アクセストークンの scope に <code>openid</code> が必要。ないと <code>403</code>、ボディは空で、レスポンスヘッダー{' '}
                  <code>WWW-Authenticate: Bearer realm="playground", error="insufficient_scope", error_description="Missing openid scope"</code>
                </li>
                <li>返る項目は ID トークンと同じくクライアントのスコープで決まる (profile / email など)。Keycloak 側でセッションが生きているかも確認される</li>
                <li>
                  失効させたアクセストークン → <code>401</code> <code>error="invalid_token", error_description="Token verification failed"</code>。ログアウト後 →{' '}
                  <code>error_description="user_session_not_found"</code>
                </li>
              </ul>,
              <ul>
                <li>
                  UserInfo is an OIDC feature, so the access token's scope must include <code>openid</code>. Otherwise <code>403</code> with an empty body and the response header{' '}
                  <code>WWW-Authenticate: Bearer realm="playground", error="insufficient_scope", error_description="Missing openid scope"</code>
                </li>
                <li>As with the ID token, the returned fields depend on the client's scopes (profile / email, etc.). Keycloak also checks that the session is still alive</li>
                <li>
                  Revoked access token → <code>401</code> <code>error="invalid_token", error_description="Token verification failed"</code>. After logout →{' '}
                  <code>error_description="user_session_not_found"</code>
                </li>
              </ul>,
            )}
          </Callout>
          <Callout kind="tip" title={t('試してみよう', 'Try it')}>
            {t(
              <ul>
                <li>
                  <Link to="/oauth/client-credentials">クライアントクレデンシャル</Link> で batch-service のトークンを取ってから選ぶ → openid がないので 403 insufficient_scope (レスポンスヘッダーを開いて確認)
                </li>
                <li>Authorization ヘッダーのチェックを外して送る → 401 (WWW-Authenticate: Bearer realm="playground")</li>
                <li>下の「失効」でこのアクセストークンを失効させてから送る → 401 invalid_token</li>
              </ul>,
              <ul>
                <li>
                  Get a batch-service token with <Link to="/oauth/client-credentials">Client credentials</Link> and select it → no openid, so 403 insufficient_scope (open the response headers to check)
                </li>
                <li>Uncheck the Authorization header and send → 401 (WWW-Authenticate: Bearer realm="playground")</li>
                <li>Revoke this access token in "Revocation" below, then send → 401 invalid_token</li>
              </ul>,
            )}
          </Callout>
        </div>
      </Card>
    </Section>
  );
}

function IntrospectionSection() {
  const [token, setToken] = useState(() => latest(['access_token']));
  const [caller, setCaller] = useState(() => defaultIntrospector(token));
  const [authMethod, setAuthMethod] = useState<ClientAuthMethod>('client_secret_basic');
  const payload = decodeJwt(token)?.payload;
  const kind = token ? kindOf(token) : 'opaque';
  const aud = audOf(payload);
  const owner = tokenClient(token);
  const ca = clientAuthRows(caller, authMethod);
  const spec: RequestSpec = {
    from: caller,
    to: 'keycloak',
    label: t(`イントロスペクション (${caller})`, `Introspection (${caller})`),
    method: 'POST',
    url: endpoints().introspect,
    headers: ca.headers,
    params: [
      { key: 'token', value: token, hint: t('有効か確かめたいトークン', 'The token to check for validity') },
      {
        key: 'token_type_hint',
        value: kind === 'refresh_token' ? 'refresh_token' : 'access_token',
        enabled: false,
        hint: t('トークンの種類のヒント (任意)。Keycloak は違う値を送っても中身から判定する', 'Hint for the token type (optional). Keycloak determines it from the content even if a different value is sent'),
      },
      ...ca.params,
    ],
  };
  const expectActive = kind === 'access_token' ? aud.includes(caller) : caller === owner;
  return (
    <Section title={t('イントロスペクション (RFC 7662)', 'Introspection (RFC 7662)')}>
      <Card>
        <div className="space-y-3">
          <Callout
            kind="warn"
            title={t(
              'Keycloak 26.8 で観察した規則: アクセストークンは「aud に入っているクライアント」だけが active: true を得る',
              'Rule observed in Keycloak 26.8: for access tokens, only "clients in aud" get active: true',
            )}
          >
            {t(
              <>
                <p>
                  イントロスペクションは、トークンを受け取ったリソースサーバーが「自分宛ての有効なトークンか」を確かめるためのものです。そのため、問い合わせたクライアント (クライアント認証した側) が
                  アクセストークンの <code>aud</code> に含まれていないと、トークン自体が有効でも <code>{'{"active": false}'}</code> だけが返ります。
                  <strong>トークンを取得したクライアント (azp) 自身でも</strong>、aud にいなければ active: false です。
                </p>
                <p>
                  例: web-app が取った aud=orders-api のトークン → orders-api で問い合わせると active: true (client_id=web-app などのクレーム付き)、web-app / inventory-api / batch-service では active: false。
                  リフレッシュトークンと ID トークンは、発行先クライアント自身が問い合わせると active: true (typ Refresh / ID)。
                </p>
              </>,
              <>
                <p>
                  Introspection is for a resource server that received a token to check "is this a valid token addressed to me?". Therefore, if the querying client (the one that authenticated) is not in
                  the access token's <code>aud</code>, only <code>{'{"active": false}'}</code> is returned even if the token itself is valid.
                  <strong> Even the client that obtained the token (azp)</strong> gets active: false if it is not in aud.
                </p>
                <p>
                  Example: a web-app token with aud=orders-api → querying as orders-api gives active: true (with claims such as client_id=web-app); web-app / inventory-api / batch-service get active: false.
                  Refresh tokens and ID tokens give active: true when queried by the client they were issued to (typ Refresh / ID).
                </p>
              </>,
            )}
          </Callout>
          <TokenPicker
            label="token"
            value={token}
            kinds={['access_token', 'refresh_token', 'id_token']}
            onChange={(raw) => {
              setToken(raw);
              setCaller(defaultIntrospector(raw));
            }}
            hint={t('アクセストークン / リフレッシュトークン / ID トークン', 'Access token / refresh token / ID token')}
          />
          <div className="grid gap-3 md:grid-cols-2">
            <Field
              label={t('問い合わせるクライアント (リソースサーバー)', 'Querying client (resource server)')}
              hint={t('confidential クライアントだけがイントロスペクションできる (public の spa は 403 Client not allowed.)', 'Only confidential clients can introspect (the public spa gets 403 Client not allowed.)')}
            >
              <Select
                value={caller}
                onChange={setCaller}
                options={INTROSPECTORS.map((c) => ({
                  value: c,
                  label: `${c}${aud.includes(c) ? t(' — aud に含まれる', ' — in aud') : ''}${c === owner ? t(' — 取得元クライアント', ' — obtaining client') : ''}`,
                }))}
              />
            </Field>
            <Field label={t('クライアント認証', 'Client authentication')}>
              <Select value={authMethod} onChange={(v) => setAuthMethod(v as ClientAuthMethod)} options={AUTH_OPTIONS} />
            </Field>
          </div>
          {token && payload && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <Badge color="amber">aud: {aud.join(', ') || t('(なし)', '(none)')}</Badge>
              <Badge>
                {t('取得元: ', 'Obtained by: ')}
                {owner || t('(不明)', '(unknown)')}
              </Badge>
              <Badge color="indigo">
                {t('問い合わせ: ', 'Querying: ')}
                {caller}
              </Badge>
            </div>
          )}
          {token && payload && (
            <Expectation ok={expectActive}>
              {kind === 'access_token'
                ? expectActive
                  ? t(`${caller} は aud に含まれるので active: true とクレーム一式が返る (ログアウト・失効していなければ)`, `${caller} is in aud, so active: true and the full set of claims are returned (unless logged out or revoked)`)
                  : t(`${caller} は aud=[${aud.join(', ') || 'なし'}] にいないので {"active": false} だけが返る`, `${caller} is not in aud=[${aud.join(', ') || 'none'}], so only {"active": false} is returned`)
                : expectActive
                  ? t(`${caller} はこのトークンの発行先なので active: true (typ ${String(payload.typ)})`, `${caller} is the client this token was issued to, so active: true (typ ${String(payload.typ)})`)
                  : t(`${caller} はこのトークンの発行先 (${owner}) ではないので active: false`, `${caller} is not the client this token was issued to (${owner}), so active: false`)}
            </Expectation>
          )}
          <HttpExchange spec={spec} sendLabel={t('イントロスペクト', 'Introspect')} disabled={!token} />
          <Callout kind="tip" title={t('試してみよう', 'Try it')}>
            {t(
              <ul>
                <li>同じアクセストークンを、問い合わせるクライアントだけ変えて送り比べる (aud に入っているかどうかで結果が変わる)</li>
                <li>
                  <Link to="/oidc/logout">ログアウト</Link>後や、下の「失効」のあとに送る → active: false。一方で JWT の署名と exp は変わらない
                </li>
                <li>
                  <code>token</code> をでたらめな値にする → エラーではなく 200 <code>{'{"active": false}'}</code> (無効なトークンの中身は何も教えない)
                </li>
              </ul>,
              <ul>
                <li>Send the same access token while changing only the querying client and compare (the result depends on whether it is in aud)</li>
                <li>
                  Send after <Link to="/oidc/logout">logout</Link> or after "Revocation" below → active: false, while the JWT's signature and exp are unchanged
                </li>
                <li>
                  Set <code>token</code> to a random value → not an error but 200 <code>{'{"active": false}'}</code> (nothing about an invalid token is revealed)
                </li>
              </ul>,
            )}
          </Callout>
        </div>
      </Card>
    </Section>
  );
}

function RevocationSection() {
  const [token, setToken] = useState(() => latest(['refresh_token']));
  const [client, setClient] = useState(() => tokenClient(token) || 'spa');
  const [authMethod, setAuthMethod] = useState<ClientAuthMethod>('client_secret_basic');
  const kind = token ? kindOf(token) : 'opaque';
  const owner = tokenClient(token);
  const ca = clientAuthRows(client, authMethod);
  const spec: RequestSpec = {
    from: client,
    to: 'keycloak',
    label: t(`トークンの失効 (${client})`, `Token revocation (${client})`),
    method: 'POST',
    url: endpoints().revoke,
    headers: ca.headers,
    params: [
      { key: 'token', value: token, hint: t('無効にしたいトークン', 'The token to invalidate') },
      { key: 'token_type_hint', value: kind === 'access_token' ? 'access_token' : 'refresh_token', hint: t('access_token / refresh_token (任意のヒント)', 'access_token / refresh_token (optional hint)') },
      ...ca.params,
    ],
  };
  return (
    <Section title={t('失効 (RFC 7009)', 'Revocation (RFC 7009)')}>
      <Card>
        <div className="space-y-3">
          <TokenPicker
            label="token"
            value={token}
            kinds={['refresh_token', 'access_token']}
            onChange={(raw) => {
              setToken(raw);
              setClient(tokenClient(raw) || 'spa');
            }}
            hint={t('失効できるのはアクセストークンとリフレッシュトークン (ID トークンは 400 unsupported_token_type)', 'Only access tokens and refresh tokens can be revoked (ID tokens give 400 unsupported_token_type)')}
          />
          <div className="grid gap-3 md:grid-cols-2">
            <Field label={t('失効を要求するクライアント', 'Client requesting revocation')} hint={t('トークンの発行先クライアントとして認証する。public クライアントは client_id だけ', 'Authenticate as the client the token was issued to. Public clients send only client_id')}>
              <Select value={client} onChange={setClient} options={REVOKERS.map((c) => ({ value: c, label: `${c}${c === owner ? t(' — 取得元クライアント', ' — obtaining client') : ''}` }))} />
            </Field>
            {CLIENTS[client]?.type === 'confidential' && (
              <Field label={t('クライアント認証', 'Client authentication')}>
                <Select value={authMethod} onChange={(v) => setAuthMethod(v as ClientAuthMethod)} options={AUTH_OPTIONS} />
              </Field>
            )}
          </div>
          {token && client !== owner && owner && (
            <Expectation ok={false}>
              {t(`発行先 (${owner}) 以外のクライアントからの失効は 400 invalid_request "Unmatching clients"`, `Revocation from a client other than the issued-to client (${owner}) gives 400 invalid_request "Unmatching clients"`)}
            </Expectation>
          )}
          <HttpExchange spec={spec} sendLabel={t('失効させる', 'Revoke')} disabled={!token} />
          <Callout kind="keycloak" title={t('失効させると何が起きるか (このサーバーで観察した結果)', 'What happens on revocation (observed on this server)')}>
            {t(
              <ul>
                <li>
                  成功すると <code>200</code>、ボディは空
                </li>
                <li>
                  <strong>リフレッシュトークン</strong>を失効 → そのクライアントのセッションが終わる。以後の <Link to="/oidc/refresh">リフレッシュ</Link> は{' '}
                  <code>400 invalid_grant</code> "Session not active"、同じセッションのアクセストークンもイントロスペクションで active: false
                </li>
                <li>
                  <strong>アクセストークン</strong>を失効 → そのアクセストークンだけがイントロスペクションで active: false (UserInfo も 401)。リフレッシュは引き続き成功する
                </li>
                <li>
                  どちらの場合も、JWT の<strong>署名と exp はそのまま有効</strong>。JWKS で署名と exp だけを検証する API (ローカル検証) は、exp までは受け付けてしまう。
                  <Link to="/sts/chain">マイクロサービス連鎖</Link> の検証方式 local / introspect で違いを確かめよう
                </li>
              </ul>,
              <ul>
                <li>
                  On success, <code>200</code> with an empty body
                </li>
                <li>
                  Revoke a <strong>refresh token</strong> → that client's session ends. Later <Link to="/oidc/refresh">refreshes</Link> fail with{' '}
                  <code>400 invalid_grant</code> "Session not active", and access tokens of the same session also become active: false in introspection
                </li>
                <li>
                  Revoke an <strong>access token</strong> → only that access token becomes active: false in introspection (UserInfo also 401). Refresh keeps succeeding
                </li>
                <li>
                  In both cases the JWT's <strong>signature and exp remain valid</strong>. APIs that verify only signature and exp via JWKS (local verification) still accept it until exp.
                  Compare the local / introspect verification modes in <Link to="/sts/chain">Microservice chain</Link>
                </li>
              </ul>,
            )}
          </Callout>
          <Callout kind="tip" title={t('試してみよう', 'Try it')}>
            {t(
              <ul>
                <li>リフレッシュトークンを失効 → 上のイントロスペクションで同じグループのアクセストークンを確かめる → active: false</li>
                <li>アクセストークンを失効 → イントロスペクションは active: false、でもリフレッシュは成功する</li>
                <li>
                  クライアントを別のものに変えて送る → <code>400 invalid_request</code> "Unmatching clients"
                </li>
                <li>
                  <code>token</code> をでたらめな値にする → ステータスは 200 だがボディに <code>invalid_token</code> "Invalid token"
                </li>
              </ul>,
              <ul>
                <li>Revoke a refresh token → check an access token from the same group in introspection above → active: false</li>
                <li>Revoke an access token → introspection gives active: false, but refresh still succeeds</li>
                <li>
                  Change the client and send → <code>400 invalid_request</code> "Unmatching clients"
                </li>
                <li>
                  Set <code>token</code> to a random value → status 200 but the body contains <code>invalid_token</code> "Invalid token"
                </li>
              </ul>,
            )}
          </Callout>
        </div>
      </Card>
    </Section>
  );
}
