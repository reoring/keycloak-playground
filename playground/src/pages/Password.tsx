import { useState } from 'react';
import { HttpExchange } from '../components/HttpExchange';
import { TokenSummary } from '../components/TokenPicker';
import { Badge, Callout, Field, Page, Select, Step } from '../components/ui';
import { endpoints } from '../lib/config';
import { clientAuthRows, type ClientAuthMethod, type RequestSpec } from '../lib/http';
import { t } from '../lib/i18n';
import { CLIENTS, GRANT, USERS } from '../lib/realm';
import { Link } from '../lib/router';
import { saveTokenResponse, type WalletToken } from '../lib/wallet';

const CLIENT_ID = 'web-app';

export function Password() {
  const [authMethod, setAuthMethod] = useState<ClientAuthMethod>('client_secret_basic');
  const [tokens, setTokens] = useState<WalletToken[]>([]);
  const ca = clientAuthRows(CLIENT_ID, authMethod);
  const spec: RequestSpec = {
    from: CLIENT_ID,
    to: 'keycloak',
    label: t('パスワードグラントでトークンを取得', 'Get a token with the password grant'),
    method: 'POST',
    url: endpoints().token,
    headers: ca.headers,
    params: [
      {
        key: 'grant_type',
        value: GRANT.password,
        hint: t('Resource Owner Password Credentials グラント', 'Resource Owner Password Credentials grant'),
      },
      {
        key: 'username',
        value: USERS[0].username,
        hint: t('ユーザー名。アプリが自分のフォームで受け取ったもの', 'Username, collected by the app in its own form'),
      },
      {
        key: 'password',
        value: USERS[0].password,
        hint: t('ユーザーのパスワードが平文でアプリを通過する。これがこのグラントの最大の問題', "The user's password passes through the app in plain text. This is the grant's biggest problem"),
      },
      {
        key: 'scope',
        value: 'openid',
        hint: t('openid を付けると ID トークンも返る。orders を足すと aud=orders-api', 'With openid an ID token is returned too. Add orders for aud=orders-api'),
      },
      ...ca.params,
    ],
  };
  const access = tokens.find((tok) => tok.kind === 'access_token');

  return (
    <Page
      title={t('パスワードグラント (非推奨)', 'Password Grant (deprecated)')}
      lead={t(
        <>
          <p>
            アプリがユーザーのユーザー名とパスワードを直接受け取り、それをトークンエンドポイントに送ってトークンをもらうグラント (Resource Owner Password Credentials) です。
            ブラウザのリダイレクトがなく一見シンプルですが、OAuth が解決しようとした問題をそのまま抱えています。
          </p>
          <p>このページは「なぜ使ってはいけないか」を確かめるためのものです。</p>
        </>,
        <>
          <p>
            A grant (Resource Owner Password Credentials) in which the app receives the user's username and password directly and sends them to the token endpoint to get tokens. With no browser
            redirects it looks simple, but it carries exactly the problems OAuth was designed to solve.
          </p>
          <p>This page is for seeing for yourself why it must not be used.</p>
        </>,
      )}
    >
      <Callout kind="danger" title={t('新しく使ってはいけないグラントです', 'Do not use this grant in new code')}>
        <ul>
          <li>
            {t(
              'OAuth 2.0 Security Best Current Practice (RFC 9700) は使用を禁止 (MUST NOT)。OAuth 2.1 では仕様から削除されています',
              'OAuth 2.0 Security Best Current Practice (RFC 9700) forbids it (MUST NOT). OAuth 2.1 removes it from the spec',
            )}
          </li>
          <li>
            {t(
              'アプリがユーザーのパスワードそのものを見る・扱う。アプリが侵害されればパスワードが漏れ、ユーザーはアプリを信用するしかない',
              "The app sees and handles the user's actual password. If the app is compromised the password leaks, and users have no choice but to trust the app",
            )}
          </li>
          <li>
            {t(
              'ログイン画面が Keycloak ではなくアプリなので、多要素認証 (OTP / WebAuthn)、パスワード変更の要求、外部 IdP 連携、同意画面、SSO が使えない',
              'The login screen belongs to the app, not Keycloak, so MFA (OTP / WebAuthn), required password changes, external IdP brokering, consent screens, and SSO are unavailable',
            )}
          </li>
          <li>
            {t(
              'ユーザーに「パスワードを他のサイトにも入力してよい」と教えることになり、フィッシングの温床になる',
              'It teaches users that typing their password into other sites is fine, which breeds phishing',
            )}
          </li>
        </ul>
        <p>
          {t(
            <>
              代わりに: ユーザーがいるなら <Link to="/oidc/auth-code">認可コードフロー + PKCE</Link>
              、入力しにくい端末なら <Link to="/oauth/device">デバイス認可グラント</Link>
              、ユーザーがいないなら <Link to="/oauth/client-credentials">クライアントクレデンシャル</Link>。
            </>,
            <>
              Instead: with a user, use <Link to="/oidc/auth-code">authorization code flow + PKCE</Link>; on input-constrained devices, the <Link to="/oauth/device">device authorization grant</Link>;
              with no user, <Link to="/oauth/client-credentials">client credentials</Link>.
            </>,
          )}
        </p>
      </Callout>

      <Step n={1} title={t('web-app がユーザー名とパスワードを Keycloak に送る', 'web-app sends the username and password to Keycloak')} done={!!access}>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <code className="font-mono text-sm font-semibold">{CLIENT_ID}</code>
          <Badge color="amber">{CLIENTS[CLIENT_ID].type}</Badge>
          <Badge color="red">Direct access grants: ON</Badge>
          <span className="text-slate-600">{t('このレルムでパスワードグラントを許可しているのは web-app だけです。', 'In this realm, only web-app allows the password grant.')}</span>
        </div>
        <Field label={t('クライアント認証', 'Client authentication')}>
          <Select
            value={authMethod}
            onChange={(v) => setAuthMethod(v as ClientAuthMethod)}
            options={[
              {
                value: 'client_secret_basic',
                label: t('client_secret_basic (Authorization ヘッダー)', 'client_secret_basic (Authorization header)'),
              },
              {
                value: 'client_secret_post',
                label: t('client_secret_post (ボディに client_secret)', 'client_secret_post (client_secret in body)'),
              },
            ]}
          />
        </Field>
        <HttpExchange
          spec={spec}
          sendLabel={t('トークンを取得', 'Get token')}
          onResponse={(entry, json) =>
            setTokens(
              entry.response?.status === 200
                ? saveTokenResponse(json, {
                    clientId: CLIENT_ID,
                    via: 'password',
                  })
                : [],
            )
          }
        />
        <Callout kind="tip" title={t('試してみよう', 'Try it')}>
          <ul>
            <li>
              {t(
                <>
                  <code>password</code> を間違える → <code>400 invalid_grant</code> "Invalid user credentials"。存在しないユーザー名でも同じメッセージ (ユーザーの有無を教えない)
                </>,
                <>
                  Get the <code>password</code> wrong → <code>400 invalid_grant</code> "Invalid user credentials". A nonexistent username gives the same message (it doesn't reveal whether the user
                  exists)
                </>,
              )}
            </li>
            <li>
              {t(
                <>
                  Authorization ヘッダーを外し、ボディの <code>client_id</code> を <code>spa</code> にして送る → <code>400 unauthorized_client</code> "Client not allowed for direct access grants" (spa
                  / cli は Direct access grants が OFF)
                </>,
                <>
                  Remove the Authorization header and send with <code>client_id</code> set to <code>spa</code> in the body → <code>400 unauthorized_client</code> "Client not allowed for direct access
                  grants" (spa / cli have Direct access grants OFF)
                </>,
              )}
            </li>
            <li>
              {t(
                <>
                  <code>scope</code> を <code>openid orders</code> にする → aud=orders-api のアクセストークン。中身は認可コードフローのものと同じ
                </>,
                <>
                  Set <code>scope</code> to <code>openid orders</code> → an access token with aud=orders-api. Its contents are the same as from the authorization code flow
                </>,
              )}
            </li>
          </ul>
        </Callout>
      </Step>

      {access && (
        <Step n={2} title={t('受け取ったトークン', 'Received tokens')} done>
          <p className="text-xs text-slate-600">{t(`ウォレットに ${tokens.length} 個保存しました (取得方法: パスワード)。`, `Saved ${tokens.length} to the wallet (obtained via: password).`)}</p>
          <TokenSummary raw={access.raw} />
          <Callout kind="info">
            {t(
              <>
                トークンの形は認可コードフローと区別がつきません (ユーザーセッションも作られ、sid も入る)。違うのは「ユーザーがどこでパスワードを入力したか」です。 Keycloak 側には LOGIN イベント
                (details.grant_type = password) として記録されます (<Link to="/inspect/events">イベント</Link>
                )。
              </>,
              <>
                The tokens are indistinguishable from the authorization code flow's (a user session is created and sid is included). The difference is where the user typed the password. Keycloak
                records it as a LOGIN event (details.grant_type = password) (<Link to="/inspect/events">Events</Link>).
              </>,
            )}
          </Callout>
          <div className="flex flex-wrap gap-3 text-sm">
            <Link className="text-indigo-600 underline" to="/oidc/refresh">
              {t('リフレッシュする →', 'Refresh →')}
            </Link>
            <Link className="text-indigo-600 underline" to="/oidc/token-tools">
              {t('UserInfo / イントロスペクション →', 'UserInfo / Introspection →')}
            </Link>
            <Link className="text-indigo-600 underline" to="/oidc/logout">
              {t('ログアウトする →', 'Log out →')}
            </Link>
          </div>
        </Step>
      )}

      <Callout kind="keycloak" title={t('管理コンソールで見るところ', 'Where to look in the admin console')}>
        <ul>
          <li>
            {t(
              'Clients → web-app → Settings → Capability config → Authentication flow の「Direct access grants」。OFF にするとパスワードグラントは unauthorized_client で拒否される',
              'Clients → web-app → Settings → Capability config → Authentication flow: "Direct access grants". Turn it OFF and the password grant is rejected with unauthorized_client',
            )}
          </li>
          <li>
            {t(
              'Authentication → Flows → direct grant: パスワードグラントで実行される認証フロー (ユーザー名・パスワードの確認のみで、ブラウザ用フローの OTP などは通らない)',
              "Authentication → Flows → direct grant: the authentication flow run for the password grant (only checks username and password; it skips the browser flow's OTP and similar steps)",
            )}
          </li>
        </ul>
      </Callout>
    </Page>
  );
}
