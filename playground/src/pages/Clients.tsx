import { useEffect, useState, type ReactNode } from 'react';
import { HttpExchange } from '../components/HttpExchange';
import { TokenSummary } from '../components/TokenPicker';
import { Badge, Button, Callout, Card, CopyButton, Expectation, ExternalLink, inputClass, Page, Section, StatusBadge } from '../components/ui';
import { adminApi } from '../lib/admin';
import { adminConsoleUrl, endpoints } from '../lib/config';
import { simulated } from '../lib/simulation';
import { clientAuthRows, responseJson, type RequestSpec } from '../lib/http';
import { t, tr, type Text } from '../lib/i18n';
import { decodeJwt } from '../lib/jwt';
import { CLIENTS, GRANT, SCOPE_INFO, TOKEN_TYPE } from '../lib/realm';
import { Link } from '../lib/router';
import type { TraceEntry } from '../lib/trace';
import { saveTokenResponse, wallet } from '../lib/wallet';

// ---------------------------------------------------------------- types (shape of /api/admin/clients/:clientId)

const FLAGS = ['standardFlowEnabled', 'implicitFlowEnabled', 'directAccessGrantsEnabled', 'serviceAccountsEnabled', 'consentRequired'] as const;
const ATTRS = ['oauth2.device.authorization.grant.enabled', 'standard.token.exchange.enabled', 'pkce.code.challenge.method'] as const;
type Flag = (typeof FLAGS)[number];
type Attr = (typeof ATTRS)[number];
type SettingKey = Flag | Attr;

type ClientRep = {
  id: string;
  clientId: string;
  name?: string;
  description?: string;
  enabled?: boolean;
  publicClient?: boolean;
  clientAuthenticatorType?: string;
  secret?: string;
  standardFlowEnabled?: boolean;
  implicitFlowEnabled?: boolean;
  directAccessGrantsEnabled?: boolean;
  serviceAccountsEnabled?: boolean;
  consentRequired?: boolean;
  fullScopeAllowed?: boolean;
  redirectUris?: string[];
  webOrigins?: string[];
  rootUrl?: string;
  baseUrl?: string;
  frontchannelLogout?: boolean;
  attributes?: Record<string, string>;
};

type ClientDetail = {
  client: ClientRep;
  defaultScopes: string[];
  optionalScopes: string[];
  serviceAccount: {
    username: string;
    realmRoles: string[];
    clientRoles: Record<string, string[]>;
  } | null;
  original: {
    flags: Record<Flag, boolean>;
    attributes: Record<Attr, string>;
  } | null;
};

type Patch = {
  flags?: Partial<Record<Flag, boolean>>;
  attributes?: Partial<Record<Attr, string>>;
};

const ORDER = ['spa', 'web-app', 'cli', 'batch-service', 'orders-api', 'inventory-api', 'billing-api', 'agent-chat', 'ai-agent'];
const HIDDEN_CLIENT = 'playground-backend';

// ---------------------------------------------------------------- settings that can be toggled from this page

type Setting = {
  key: SettingKey;
  kind: 'flag' | 'attr' | 'pkce';
  /** admin console name (English in both languages) */
  label: string;
  /** matrix column header */
  short: string;
  help: Text;
};

const SETTINGS: Setting[] = [
  {
    key: 'standardFlowEnabled',
    kind: 'flag',
    label: 'Standard flow',
    short: 'Standard flow',
    help: {
      ja: '認可コードフロー (response_type=code)。ブラウザでユーザーにログインさせるクライアントの基本',
      en: 'Authorization code flow (response_type=code). The basis for clients that log users in through a browser',
    },
  },
  {
    key: 'implicitFlowEnabled',
    kind: 'flag',
    label: 'Implicit flow',
    short: 'Implicit',
    help: {
      ja: 'response_type=token などでトークンを URL フラグメントで直接返すフロー。非推奨',
      en: 'Returns tokens directly in the URL fragment (response_type=token etc.). Deprecated',
    },
  },
  {
    key: 'directAccessGrantsEnabled',
    kind: 'flag',
    label: 'Direct access grants',
    short: 'Direct access',
    help: {
      ja: 'パスワードグラント (grant_type=password)。アプリがユーザーのパスワードを直接扱う。非推奨',
      en: "Password grant (grant_type=password). The app handles the user's password directly. Deprecated",
    },
  },
  {
    key: 'serviceAccountsEnabled',
    kind: 'flag',
    label: 'Service accounts roles',
    short: 'Service accounts',
    help: {
      ja: 'client_credentials でクライアント自身としてトークンを取る (サービスアカウント)',
      en: 'Obtain tokens as the client itself with client_credentials (service account)',
    },
  },
  {
    key: 'oauth2.device.authorization.grant.enabled',
    kind: 'attr',
    label: 'OAuth 2.0 Device Authorization Grant',
    short: 'Device grant',
    help: {
      ja: 'デバイス認可グラント (/auth/device)。入力の難しい機器や CLI 向け',
      en: 'Device authorization grant (/auth/device). For input-constrained devices and CLIs',
    },
  },
  {
    key: 'standard.token.exchange.enabled',
    kind: 'attr',
    label: 'Standard token exchange',
    short: 'Token exchange',
    help: {
      ja: 'このクライアントが requester として RFC 8693 トークン交換をしてよいか',
      en: 'Whether this client may perform RFC 8693 token exchange as the requester',
    },
  },
  {
    key: 'consentRequired',
    kind: 'flag',
    label: 'Consent required',
    short: 'Consent',
    help: {
      ja: 'ログイン時にユーザーの同意画面を出す (Settings → Login settings にある)',
      en: 'Show a consent screen to the user at login (located in Settings → Login settings)',
    },
  },
  {
    key: 'pkce.code.challenge.method',
    kind: 'pkce',
    label: 'Proof Key for Code Exchange Code Challenge Method',
    short: 'PKCE',
    help: {
      ja: '認可リクエストで code_challenge を必須にする (Advanced タブ)。空 = 必須にしない',
      en: 'Requires code_challenge in authorization requests (Advanced tab). Empty = not required',
    },
  },
];

function currentValue(d: ClientDetail, s: Setting): string {
  if (s.kind === 'flag') return String(d.client[s.key as Flag] === true);
  const v = d.client.attributes?.[s.key];
  if (s.kind === 'pkce') return v ?? '';
  return v === 'true' ? 'true' : 'false';
}

function originalValue(d: ClientDetail, s: Setting): string | undefined {
  if (!d.original) return undefined;
  if (s.kind === 'flag') return String(d.original.flags[s.key as Flag] === true);
  const v = d.original.attributes[s.key as Attr];
  if (s.kind === 'pkce') return v ?? '';
  return v === 'true' ? 'true' : 'false';
}

function differs(d: ClientDetail, s: Setting): boolean {
  const o = originalValue(d, s);
  return o !== undefined && o !== currentValue(d, s);
}

function valueLabel(s: Setting, v: string): string {
  if (s.kind === 'pkce') return v || t('なし (必須にしない)', 'none (not required)');
  return v === 'true' ? 'ON' : 'OFF';
}

const AUTHENTICATOR_INFO: Record<string, Text> = {
  'client-secret': {
    ja: 'Client Id and Secret: client_secret を client_secret_basic (Basic 認証ヘッダー) か client_secret_post (ボディ) で送る',
    en: 'Client Id and Secret: send the client_secret via client_secret_basic (Basic auth header) or client_secret_post (body)',
  },
  'client-jwt': {
    ja: 'Signed JWT: クライアントの秘密鍵で署名した JWT で認証する (private_key_jwt)',
    en: "Signed JWT: authenticate with a JWT signed by the client's private key (private_key_jwt)",
  },
  'client-secret-jwt': {
    ja: 'Signed JWT with Client Secret: client_secret で HMAC 署名した JWT (client_secret_jwt)',
    en: 'Signed JWT with Client Secret: a JWT HMAC-signed with the client_secret (client_secret_jwt)',
  },
  'client-x509': {
    ja: 'X509 Certificate: TLS クライアント証明書で認証する (mTLS)',
    en: 'X509 Certificate: authenticate with a TLS client certificate (mTLS)',
  },
};

// ---------------------------------------------------------------- experiments

/** RFC 7636 の例の値 (code_verifier = dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk) */
const CODE_CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';

type ExpCtx = { selfToken: string };

type Experiment = {
  id: string;
  title: Text;
  /** the client whose settings decide the outcome */
  client: string;
  ok: boolean;
  explain: Text;
  spec: (ctx: ExpCtx) => RequestSpec;
  /** wallet "via" when the response contains tokens */
  via?: string;
  /** a setting worth flipping to see the other outcome */
  toggle?: { key: SettingKey; value: string; ok: boolean; explain: Text };
  /** needs a web-app access token first (token exchange of its own token) */
  needsSelfToken?: boolean;
};

function browserAuthSpec(label: string, params: Array<[string, string, string?]>): RequestSpec {
  return {
    from: 'browser',
    to: 'keycloak',
    label,
    method: 'GET',
    url: endpoints().auth,
    headers: [
      {
        key: 'Accept-Language',
        value: t('ja', 'en'),
        hint: t('Keycloak のエラー画面の言語', "Language of Keycloak's error page"),
      },
    ],
    params: params.map(([key, value, hint]) => ({ key, value, hint })),
  };
}

const EXPERIMENTS: Experiment[] = [
  {
    id: 'spa-password',
    title: { ja: 'spa でパスワードグラント', en: 'Password grant with spa' },
    client: 'spa',
    ok: false,
    explain: {
      ja: 'spa は Direct access grants が OFF。400 unauthorized_client "Client not allowed for direct access grants"。ユーザー名とパスワードを直接トークンエンドポイントへ送るフロー (ROPC) を、このクライアントには許していない',
      en: 'spa has Direct access grants OFF. 400 unauthorized_client "Client not allowed for direct access grants". The flow that sends the username and password straight to the token endpoint (ROPC) is not allowed for this client',
    },
    via: 'password',
    spec: () => ({
      from: 'spa',
      to: 'keycloak',
      label: t('spa がパスワードグラントでトークン要求', 'spa requests tokens with the password grant'),
      method: 'POST',
      url: endpoints().token,
      params: [
        {
          key: 'grant_type',
          value: GRANT.password,
          hint: t('パスワードグラント (Direct access grants)', 'Password grant (Direct access grants)'),
        },
        {
          key: 'client_id',
          value: 'spa',
          hint: t('public クライアントなので client_id だけ。秘密はない', 'Public client: client_id only, no secret'),
        },
        { key: 'username', value: 'alice' },
        { key: 'password', value: 'alice' },
      ],
    }),
    toggle: {
      key: 'directAccessGrantsEnabled',
      value: 'true',
      ok: true,
      explain: {
        ja: 'Direct access grants を ON にすると 200 でトークンが返る。送ったのはユーザー名・パスワード・client_id だけで、クライアントの秘密は一切ない (scope に openid を付けていないので ID トークンもない)。client_id "spa" は公開情報なので、誰でもこのクライアント名義でパスワードを試せる。しかもアプリ (ここではブラウザの JS) がユーザーのパスワードを直接受け取り、Keycloak のログイン画面 (MFA やソーシャルログインなど) を使えない。RFC 9700 (OAuth 2.0 Security BCP) はこのグラントを使ってはならないとしている。試したら必ず戻す',
        en: "With Direct access grants ON you get 200 and tokens. All that was sent is the username, password and client_id — no client secret at all (and no ID token, since scope has no openid). client_id \"spa\" is public, so anyone can try passwords in this client's name. Worse, the app (here, browser JS) receives the user's password directly and cannot use Keycloak's login page (MFA, social login, etc.). RFC 9700 (OAuth 2.0 Security BCP) says this grant must not be used. Always reset after trying",
      },
    },
  },
  {
    id: 'spa-cc',
    title: {
      ja: 'spa で client_credentials',
      en: 'client_credentials with spa',
    },
    client: 'spa',
    ok: false,
    explain: {
      ja: 'public クライアントは自分を証明する資格情報を持たないので、サービスアカウント (クライアント自身としてのトークン) は使えない。401 unauthorized_client "Public client not allowed to retrieve service account"',
      en: 'A public client has no credentials to prove its identity, so it cannot use a service account (a token as the client itself). 401 unauthorized_client "Public client not allowed to retrieve service account"',
    },
    via: 'client_credentials',
    spec: () => ({
      from: 'spa',
      to: 'keycloak',
      label: t('spa が client_credentials でトークン要求', 'spa requests a token with client_credentials'),
      method: 'POST',
      url: endpoints().token,
      params: [
        {
          key: 'grant_type',
          value: GRANT.clientCredentials,
          hint: t('クライアント自身としてトークンを取る', 'Obtain a token as the client itself'),
        },
        {
          key: 'client_id',
          value: 'spa',
          hint: t('public クライアントなので client_id だけ', 'Public client: client_id only'),
        },
      ],
    }),
    toggle: {
      key: 'serviceAccountsEnabled',
      value: 'true',
      ok: false,
      explain: {
        ja: 'Service accounts を ON にしても (Keycloak 26.8.2 ではこの変更自体は受け付けられる) 結果は同じ 401 "Public client not allowed to retrieve service account"。資格情報のないクライアントに、クライアント自身としての権限は与えられない。戻しておく',
        en: 'Even with Service accounts ON (Keycloak 26.8.2 accepts the change itself) the result is the same 401 "Public client not allowed to retrieve service account". A client without credentials cannot be given authority as itself. Reset afterwards',
      },
    },
  },
  {
    id: 'web-app-cc',
    title: {
      ja: 'web-app で client_credentials',
      en: 'client_credentials with web-app',
    },
    client: 'web-app',
    ok: false,
    explain: {
      ja: 'web-app は confidential で正しいシークレットを送っているが、Service accounts が OFF。401 unauthorized_client "Client not enabled to retrieve service account"。クライアント認証が通ることと、クライアント自身としてトークンをもらえることは別の設定',
      en: 'web-app is confidential and sends the correct secret, but Service accounts is OFF. 401 unauthorized_client "Client not enabled to retrieve service account". Passing client authentication and being allowed to get a token as the client itself are separate settings',
    },
    via: 'client_credentials',
    spec: () => {
      const ca = clientAuthRows('web-app', 'client_secret_basic');
      return {
        from: 'web-app',
        to: 'keycloak',
        label: t('web-app が client_credentials でトークン要求', 'web-app requests a token with client_credentials'),
        method: 'POST',
        url: endpoints().token,
        headers: ca.headers,
        params: [
          {
            key: 'grant_type',
            value: GRANT.clientCredentials,
            hint: t('クライアント自身としてトークンを取る', 'Obtain a token as the client itself'),
          },
          ...ca.params,
        ],
      };
    },
    toggle: {
      key: 'serviceAccountsEnabled',
      value: 'true',
      ok: true,
      explain: {
        ja: 'Service accounts を ON にすると 200 で service-account-web-app としてのアクセストークンが返る (リフレッシュトークン・ID トークンなし)。ON にした時点で Keycloak がサービスアカウント用のユーザーを作り、権限は Service accounts roles タブで割り当てる。web-app はユーザーのための Web アプリなので本来は不要な機能。戻しておく',
        en: 'With Service accounts ON you get 200 and an access token as service-account-web-app (no refresh token, no ID token). Keycloak creates the service account user when you turn it on; its permissions are assigned in the Service accounts roles tab. web-app is a web app acting for users, so it does not really need this. Reset afterwards',
      },
    },
  },
  {
    id: 'spa-device',
    title: {
      ja: 'spa でデバイス認可リクエスト',
      en: 'Device authorization request with spa',
    },
    client: 'spa',
    ok: false,
    explain: {
      ja: '400 unauthorized_client "Client is not allowed to initiate OAuth 2.0 Device Authorization Grant. The flow is disabled for the client."。デバイスグラントはクライアントごとに ON にする (このレルムでは cli だけ)',
      en: '400 unauthorized_client "Client is not allowed to initiate OAuth 2.0 Device Authorization Grant. The flow is disabled for the client.". The device grant is enabled per client (only cli in this realm)',
    },
    spec: () => ({
      from: 'spa',
      to: 'keycloak',
      label: t('spa がデバイス認可を要求', 'spa requests device authorization'),
      method: 'POST',
      url: endpoints().device,
      params: [
        { key: 'client_id', value: 'spa' },
        { key: 'scope', value: 'openid' },
        {
          key: 'code_challenge',
          value: CODE_CHALLENGE,
          hint: t('spa は PKCE (S256) 必須なので、デバイス認可リクエストにも code_challenge が要る', 'spa requires PKCE (S256), so the device authorization request also needs code_challenge'),
        },
        { key: 'code_challenge_method', value: 'S256' },
      ],
    }),
    toggle: {
      key: 'oauth2.device.authorization.grant.enabled',
      value: 'true',
      ok: true,
      explain: {
        ja: 'デバイスグラントを ON にすると 200 で device_code / user_code / verification_uri が返る。spa は PKCE 必須なので、code_challenge の行を外すと今度は 400 invalid_request "Missing parameter: code_challenge_method" になる。続きは「デバイス認可グラント」のページで。戻しておく',
        en: 'With the device grant ON you get 200 with device_code / user_code / verification_uri. Since spa requires PKCE, removing the code_challenge row now gives 400 invalid_request "Missing parameter: code_challenge_method". See the "Device authorization grant" page for the rest of the flow. Reset afterwards',
      },
    },
  },
  {
    id: 'web-app-noauth',
    title: {
      ja: 'web-app がクライアント認証なしで要求',
      en: 'web-app requests without client authentication',
    },
    client: 'web-app',
    ok: false,
    explain: {
      ja: 'confidential クライアントは毎回自分を認証する必要がある。client_id だけ、または誤ったシークレット (client_secret 行のチェックを入れる) だと 401 unauthorized_client "Invalid client or Invalid client credentials"',
      en: 'A confidential client must authenticate itself every time. With client_id only, or with a wrong secret (tick the client_secret row), you get 401 unauthorized_client "Invalid client or Invalid client credentials"',
    },
    via: 'password',
    spec: () => ({
      from: 'web-app',
      to: 'keycloak',
      label: t('web-app がクライアント認証なしでパスワードグラント', 'web-app sends a password grant without client authentication'),
      method: 'POST',
      url: endpoints().token,
      params: [
        {
          key: 'grant_type',
          value: GRANT.password,
          hint: t('web-app は Direct access grants が ON', 'web-app has Direct access grants ON'),
        },
        {
          key: 'client_id',
          value: 'web-app',
          hint: t('client_id だけでは confidential クライアントの認証にならない', 'client_id alone does not authenticate a confidential client'),
        },
        {
          key: 'client_secret',
          value: 'wrong-secret',
          enabled: false,
          hint: t('チェックを入れると誤ったシークレットで送る (結果は同じ)', 'Tick to send a wrong secret (same result)'),
        },
        { key: 'username', value: 'alice' },
        { key: 'password', value: 'alice' },
      ],
    }),
  },
  {
    id: 'spa-evil-redirect',
    title: {
      ja: '未登録の redirect_uri (spa)',
      en: 'Unregistered redirect_uri (spa)',
    },
    client: 'spa',
    ok: false,
    explain: {
      ja: '400 で Keycloak のエラー画面「Invalid parameter: redirect_uri」。登録されていない URI には決してリダイレクトしない (オープンリダイレクト・認可コード漏えい対策)。そのためエラーもクライアントには送られず、Keycloak の画面に表示される',
      en: '400 with Keycloak\'s error page "Invalid parameter: redirect_uri". Keycloak never redirects to an unregistered URI (protection against open redirects and leaked authorization codes), so the error is not sent to the client but shown on Keycloak\'s own page',
    },
    spec: () =>
      browserAuthSpec(t('認可リクエスト (spa、未登録の redirect_uri)', 'Authorization request (spa, unregistered redirect_uri)'), [
        ['client_id', 'spa'],
        ['response_type', 'code'],
        ['redirect_uri', 'http://evil.example/cb', t(`spa に登録されているのは ${endpoints().callback} だけ`, `Only ${endpoints().callback} is registered for spa`)],
        ['scope', 'openid'],
        ['state', 'demo-state'],
        ['code_challenge', CODE_CHALLENGE],
        ['code_challenge_method', 'S256'],
      ]),
  },
  {
    id: 'cli-redirect',
    title: {
      ja: 'cli でブラウザログインを始める',
      en: 'Start a browser login with cli',
    },
    client: 'cli',
    ok: false,
    explain: {
      ja: 'cli はリダイレクト URI を 1 つも登録しておらず、Standard flow も OFF (デバイスグラント専用)。ブラウザのログインは始められず、400 で「Invalid parameter: redirect_uri」',
      en: 'cli has no redirect URIs registered and Standard flow OFF (device grant only). A browser login cannot start: 400 "Invalid parameter: redirect_uri"',
    },
    spec: () =>
      browserAuthSpec(t('認可リクエスト (cli)', 'Authorization request (cli)'), [
        ['client_id', 'cli'],
        ['response_type', 'code'],
        ['redirect_uri', endpoints().callback, t('cli には登録されていない', 'Not registered for cli')],
        ['scope', 'openid'],
        ['state', 'demo-state'],
      ]),
  },
  {
    id: 'spa-implicit',
    title: { ja: 'spa でインプリシットフロー', en: 'Implicit flow with spa' },
    client: 'spa',
    ok: false,
    explain: {
      ja: '302 で redirect_uri に戻されるが、URL フラグメントに error=unauthorized_client "Client is not allowed to initiate browser login with given response_type. Implicit flow is disabled for the client."。redirect_uri 自体は登録済みなので、エラーはクライアントに返される',
      en: '302 back to redirect_uri, with error=unauthorized_client "Client is not allowed to initiate browser login with given response_type. Implicit flow is disabled for the client." in the URL fragment. The redirect_uri itself is registered, so the error is returned to the client',
    },
    spec: () =>
      browserAuthSpec(t('認可リクエスト (spa、response_type=token)', 'Authorization request (spa, response_type=token)'), [
        ['client_id', 'spa'],
        ['response_type', 'token', t('インプリシットフロー: トークンを URL フラグメントで直接受け取る', 'Implicit flow: receive the token directly in the URL fragment')],
        ['redirect_uri', endpoints().callback],
        ['scope', 'openid'],
        ['state', 'demo-state'],
        ['nonce', 'demo-nonce'],
      ]),
    toggle: {
      key: 'implicitFlowEnabled',
      value: 'true',
      ok: true,
      explain: {
        ja: 'Implicit flow を ON にすると 200 で Keycloak のログイン画面 (HTML) が返る = リクエストが受け付けられた。ログインするとアクセストークンが URL フラグメントで直接渡される (履歴・リファラー・ブラウザ拡張から漏れやすく、リフレッシュトークンもない)。RFC 9700 は使わないよう求めている。戻しておく',
        en: "With Implicit flow ON you get 200 with Keycloak's login page (HTML) = the request was accepted. After login the access token would be handed over directly in the URL fragment (easily leaked via history, referrers and browser extensions; no refresh token). RFC 9700 says not to use it. Reset afterwards",
      },
    },
  },
  {
    id: 'spa-no-pkce',
    title: {
      ja: 'spa で code_challenge なし',
      en: 'spa without code_challenge',
    },
    client: 'spa',
    ok: false,
    explain: {
      ja: '302 で redirect_uri に error=invalid_request "Missing parameter: code_challenge_method"。spa は Advanced タブで PKCE (S256) を必須にしている',
      en: '302 to redirect_uri with error=invalid_request "Missing parameter: code_challenge_method". spa requires PKCE (S256) in the Advanced tab',
    },
    spec: () =>
      browserAuthSpec(t('認可リクエスト (spa、PKCE なし)', 'Authorization request (spa, no PKCE)'), [
        ['client_id', 'spa'],
        ['response_type', 'code'],
        ['redirect_uri', endpoints().callback],
        ['scope', 'openid'],
        ['state', 'demo-state'],
      ]),
    toggle: {
      key: 'pkce.code.challenge.method',
      value: '',
      ok: true,
      explain: {
        ja: 'PKCE を必須にしないと、code_challenge なしでも 200 でログイン画面が返る。認可コードを横取りされたとき、秘密を持たない public クライアントには他に守りがない。戻しておく',
        en: 'If PKCE is not required, the login page is returned (200) even without code_challenge. If the authorization code is intercepted, a public client without a secret has no other protection. Reset afterwards',
      },
    },
  },
  {
    id: 'unknown-client',
    title: { ja: '存在しない client_id', en: 'Unknown client_id' },
    client: 'spa',
    ok: false,
    explain: {
      ja: '400 で Keycloak のエラー画面「Client not found.」。登録されていない client_id の要求は受け付けない',
      en: '400 with Keycloak\'s error page "Client not found.". Requests for an unregistered client_id are not accepted',
    },
    spec: () =>
      browserAuthSpec(t('認可リクエスト (client_id=nosuch)', 'Authorization request (client_id=nosuch)'), [
        ['client_id', 'nosuch', t('レルムに登録されていない', 'Not registered in the realm')],
        ['response_type', 'code'],
        ['redirect_uri', endpoints().callback],
        ['scope', 'openid'],
      ]),
  },
  {
    id: 'web-app-exchange',
    title: {
      ja: 'web-app が自分のトークンを交換',
      en: 'web-app exchanges its own token',
    },
    client: 'web-app',
    ok: false,
    explain: {
      ja: '400 invalid_request "Standard token exchange is not enabled for the requested client"。トークン交換は requester のクライアントごとに ON にする (このレルムでは orders-api と ai-agent)',
      en: '400 invalid_request "Standard token exchange is not enabled for the requested client". Token exchange is enabled per requester client (orders-api and ai-agent in this realm)',
    },
    via: 'token_exchange',
    needsSelfToken: true,
    spec: ({ selfToken }) => {
      const ca = clientAuthRows('web-app', 'client_secret_basic');
      return {
        from: 'web-app',
        to: 'keycloak',
        label: t('トークン交換 (requester=web-app)', 'Token exchange (requester=web-app)'),
        method: 'POST',
        url: endpoints().token,
        headers: ca.headers,
        params: [
          {
            key: 'grant_type',
            value: GRANT.tokenExchange,
            hint: t('RFC 8693 トークン交換', 'RFC 8693 token exchange'),
          },
          {
            key: 'subject_token',
            value: selfToken,
            hint: t('web-app 自身に発行されたアクセストークン (azp=web-app)', 'An access token issued to web-app itself (azp=web-app)'),
          },
          { key: 'subject_token_type', value: TOKEN_TYPE.access },
          ...ca.params,
        ],
      };
    },
    toggle: {
      key: 'standard.token.exchange.enabled',
      value: 'true',
      ok: true,
      explain: {
        ja: 'Standard token exchange を ON にすると同じリクエストが 200 になる。web-app が自分宛てに発行されたトークン (azp=web-app) を交換するのは許される。返るのはアクセストークンだけ (refresh_expires_in 0、リフレッシュトークンなし)。戻しておく',
        en: 'With Standard token exchange ON the same request returns 200. web-app may exchange a token issued to itself (azp=web-app). Only an access token comes back (refresh_expires_in 0, no refresh token). Reset afterwards',
      },
    },
  },
];

const EXP_KEY = 'kc-playground.clients.experiment';

// ---------------------------------------------------------------- response helpers

function headerOf(entry: TraceEntry, name: string): string | undefined {
  const h = entry.response?.headers ?? {};
  return Object.entries(h).find(([k]) => k.toLowerCase() === name)?.[1];
}

function kcErrorMessage(html: string): string | undefined {
  if (!html.includes('kc-error-message')) return undefined;
  const el = new DOMParser().parseFromString(html, 'text/html').getElementById('kc-error-message');
  const text = el?.textContent?.replace(/\s+/g, ' ').trim();
  return text || undefined;
}

function locationParams(location: string): Array<[string, string]> {
  try {
    const u = new URL(location);
    return [...new URLSearchParams(u.search).entries(), ...new URLSearchParams(u.hash.replace(/^#/, '')).entries()];
  } catch {
    return [];
  }
}

/** 成功 = 2xx、またはエラーを含まないリダイレクト */
function succeeded(entry: TraceEntry): boolean {
  const status = entry.response?.status ?? 0;
  if (status >= 200 && status < 300) return true;
  if (status >= 300 && status < 400) {
    const loc = headerOf(entry, 'location');
    return !!loc && !locationParams(loc).some(([k]) => k === 'error');
  }
  return false;
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function latestSelfToken(): string {
  const tok = [...wallet.all()].reverse().find((w) => w.kind === 'access_token' && w.clientId === 'web-app' && w.via === 'password');
  const exp = tok && decodeJwt(tok.raw)?.payload.exp;
  return tok && typeof exp === 'number' && exp * 1000 > Date.now() ? tok.raw : '';
}

// ---------------------------------------------------------------- page

export function Clients() {
  const [ids, setIds] = useState<string[]>([]);
  const [details, setDetails] = useState<Record<string, ClientDetail>>({});
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState('spa');
  const [busy, setBusy] = useState<string | null>(null);
  const [changeError, setChangeError] = useState<{
    clientId: string;
    message: string;
  } | null>(null);
  const [expId, setExpId] = useState(() => sessionStorage.getItem(EXP_KEY) ?? EXPERIMENTS[0].id);
  const [lastEntry, setLastEntry] = useState<TraceEntry | null>(null);
  const [issuedRaw, setIssuedRaw] = useState('');
  const [selfToken, setSelfToken] = useState(latestSelfToken);

  async function load() {
    setLoading(true);
    setLoadError(null);
    try {
      const list = await adminApi<Array<{ id: string; clientId: string; name?: string }>>('clients');
      const known = list.map((c) => c.clientId).filter((c) => c !== HIDDEN_CLIENT);
      const ordered = [...ORDER.filter((c) => known.includes(c)), ...known.filter((c) => !ORDER.includes(c))];
      const entries = await Promise.all(ordered.map(async (c) => [c, await adminApi<ClientDetail>(`clients/${encodeURIComponent(c)}`)] as const));
      setIds(ordered);
      setDetails(Object.fromEntries(entries));
    } catch (e) {
      setLoadError(errorText(e));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function refreshOne(clientId: string) {
    try {
      const d = await adminApi<ClientDetail>(`clients/${encodeURIComponent(clientId)}`);
      setDetails((prev) => ({ ...prev, [clientId]: d }));
    } catch {
      // keep the previous value; the error from the change is already shown
    }
  }

  async function change(clientId: string, body: Patch | 'reset') {
    setBusy(clientId);
    setChangeError(null);
    try {
      const path = `clients/${encodeURIComponent(clientId)}`;
      const d = body === 'reset' ? await adminApi<ClientDetail>(`${path}/reset`, 'POST') : await adminApi<ClientDetail>(path, 'PUT', body);
      setDetails((prev) => ({ ...prev, [clientId]: d }));
    } catch (e) {
      setChangeError({ clientId, message: errorText(e) });
      await refreshOne(clientId);
    } finally {
      setBusy(null);
    }
  }

  const setValue = (clientId: string, s: Setting, value: string) => void change(clientId, s.kind === 'flag' ? { flags: { [s.key]: value === 'true' } } : { attributes: { [s.key]: value } });
  const reset = (clientId: string) => void change(clientId, 'reset');

  const changed = ids.filter((c) => details[c] && SETTINGS.some((s) => differs(details[c], s)));
  const detail = details[selected];
  const exp = EXPERIMENTS.find((e) => e.id === expId) ?? EXPERIMENTS[0];

  function chooseExperiment(e: Experiment) {
    sessionStorage.setItem(EXP_KEY, e.id);
    setExpId(e.id);
    setLastEntry(null);
    setIssuedRaw('');
    if (details[e.client]) setSelected(e.client);
  }

  return (
    <Page
      title={t('クライアント (Client)', 'Clients')}
      lead={t(
        <>
          <p>
            <strong>クライアント</strong>は Keycloak に登録されたアプリケーションです。<code>client_id</code> で識別され、ユーザーの代わりに (認可コードフローなど)、 またはクライアント自身として (
            <code>client_credentials</code>) トークンを取得します。Keycloak では orders-api のようなリソースサーバーもクライアントとして登録します。
            トークンのイントロスペクションやトークン交換のときに、自分自身を認証する必要があるからです。
          </p>
          <p>
            クライアントの設定で、どのグラントを使えるか (Capability config)、ブラウザをどこへ戻してよいか (リダイレクト URI、Web オリジン、ログアウト後のリダイレクト URI)、PKCE や同意画面が必須か、
            そしてクライアントスコープやロールのスコープマッピングと組み合わせて、トークンに何が入るか (<Link to="/oidc/scopes">スコープとクレーム</Link>) が決まります。
          </p>
        </>,
        <>
          <p>
            A <strong>client</strong> is an application registered with Keycloak. It is identified by its <code>client_id</code> and obtains tokens either on behalf of a user (authorization code flow,
            etc.) or as itself (<code>client_credentials</code>). In Keycloak, resource servers such as orders-api are registered as clients too, because they need to authenticate themselves for token
            introspection and token exchange.
          </p>
          <p>
            Client settings decide which grants may be used (Capability config), where the browser may be sent back to (redirect URIs, web origins, post-logout redirect URIs), whether PKCE and consent
            are required, and — together with client scopes and role scope mappings — what goes into tokens (<Link to="/oidc/scopes">Scopes and claims</Link>).
          </p>
        </>,
      )}
    >
      <Card>
        <div className="grid gap-4 text-xs md:grid-cols-2">
          <div>
            <h3 className="mb-1 text-sm font-semibold text-slate-900">
              public <span className="font-normal text-slate-500">(Client authentication OFF)</span>
            </h3>
            {t(
              <ul className="list-disc space-y-1 pl-4 text-slate-700">
                <li>ブラウザ・モバイル・CLI のように、配布されたコードの中に秘密を隠せないクライアント</li>
                <li>client_id を送るだけで、クライアント認証はしない</li>
                <li>だから認可コードを PKCE で守る。client_credentials (サービスアカウント) は使えない</li>
                <li>
                  例: <code>spa</code>, <code>cli</code>, <code>agent-chat</code>
                </li>
              </ul>,
              <ul className="list-disc space-y-1 pl-4 text-slate-700">
                <li>Clients that cannot hide a secret inside distributed code, such as browsers, mobile apps and CLIs</li>
                <li>They only send client_id; there is no client authentication</li>
                <li>So the authorization code is protected with PKCE, and client_credentials (service account) is not available</li>
                <li>
                  Examples: <code>spa</code>, <code>cli</code>, <code>agent-chat</code>
                </li>
              </ul>,
            )}
          </div>
          <div>
            <h3 className="mb-1 text-sm font-semibold text-slate-900">
              confidential <span className="font-normal text-slate-500">(Client authentication ON)</span>
            </h3>
            {t(
              <ul className="list-disc space-y-1 pl-4 text-slate-700">
                <li>サーバー側で動き、資格情報を安全に保管できるクライアント。トークンエンドポイントなどで毎回自分を認証する</li>
                <li>
                  基本は client_secret: Authorization: Basic ヘッダーで送る <code>client_secret_basic</code>、ボディで送る <code>client_secret_post</code>
                </li>
                <li>Keycloak は署名付き JWT (private_key_jwt / client_secret_jwt) や X.509 証明書 (mTLS) にも対応 (Credentials タブの Client Authenticator)</li>
                <li>
                  例: <code>web-app</code>, <code>batch-service</code>, <code>orders-api</code>, <code>ai-agent</code>
                </li>
              </ul>,
              <ul className="list-disc space-y-1 pl-4 text-slate-700">
                <li>Clients running server-side that can store credentials safely. They authenticate themselves every time at the token endpoint and similar</li>
                <li>
                  The basic method is a client_secret: <code>client_secret_basic</code> sends it in an Authorization: Basic header, <code>client_secret_post</code> in the body
                </li>
                <li>Keycloak also supports signed JWTs (private_key_jwt / client_secret_jwt) and X.509 certificates (mTLS) (Client Authenticator in the Credentials tab)</li>
                <li>
                  Examples: <code>web-app</code>, <code>batch-service</code>, <code>orders-api</code>, <code>ai-agent</code>
                </li>
              </ul>,
            )}
          </div>
        </div>
      </Card>

      <Section
        title={t('このレルムのクライアント', 'Clients in this realm')}
        aside={
          <Button variant="secondary" small onClick={() => void load()} disabled={loading}>
            {loading ? t('読み込み中…', 'Loading…') : t('再読み込み', 'Reload')}
          </Button>
        }
      >
        <p className="text-xs text-slate-600">
          {t(
            'Admin REST API から取得した現在の設定です。行をクリックすると下に詳細が出ます。オレンジのセルはレルム定義ファイル (playground-realm.json) の値から変更されています。',
            'Current settings fetched from the Admin REST API. Click a row to see its details below. Orange cells differ from the realm file (playground-realm.json).',
          )}
        </p>
        {loadError && (
          <Callout kind="danger" title={t('クライアント設定を取得できませんでした', 'Could not fetch client settings')}>
            {loadError}
          </Callout>
        )}
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white shadow-sm">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 text-slate-600">
              <tr>
                <th className="px-2 py-1.5 text-left font-semibold">client_id</th>
                <th className="px-2 py-1.5 text-left font-semibold">{t('種類', 'Type')}</th>
                {SETTINGS.map((s) => (
                  <th key={s.key} className="px-2 py-1.5 text-center font-semibold whitespace-nowrap" title={s.label}>
                    {s.short}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {ids.map((c) => {
                const d = details[c];
                if (!d) return null;
                const isSel = c === selected;
                return (
                  <tr key={c} onClick={() => setSelected(c)} className={`cursor-pointer border-t border-slate-100 ${isSel ? 'bg-indigo-50' : 'hover:bg-slate-50'}`}>
                    <td className="px-2 py-1.5 font-mono font-semibold whitespace-nowrap text-slate-800">{c}</td>
                    <td className="px-2 py-1.5">
                      <Badge color={d.client.publicClient ? 'sky' : 'violet'}>{d.client.publicClient ? 'public' : 'confidential'}</Badge>
                    </td>
                    {SETTINGS.map((s) => {
                      const v = currentValue(d, s);
                      const diff = differs(d, s);
                      const orig = originalValue(d, s);
                      return (
                        <td
                          key={s.key}
                          className={`px-2 py-1.5 text-center ${diff ? 'bg-amber-100 font-semibold text-amber-900' : ''}`}
                          title={diff && orig !== undefined ? t(`レルム定義の値: ${valueLabel(s, orig)}`, `Realm file value: ${valueLabel(s, orig)}`) : `${s.label}: ${valueLabel(s, v)}`}
                        >
                          {s.kind === 'pkce' ? (
                            v ? (
                              <span className="font-mono">{v}</span>
                            ) : (
                              <span className="text-slate-300">—</span>
                            )
                          ) : v === 'true' ? (
                            <span className="text-emerald-600">✓</span>
                          ) : (
                            <span className="text-slate-300">—</span>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
              {!ids.length && !loadError && (
                <tr>
                  <td colSpan={SETTINGS.length + 2} className="px-2 py-3 text-center text-slate-500">
                    {t('読み込み中…', 'Loading…')}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {changed.length > 0 && (
          <Callout kind="warn" title={t('レルム定義から変更されたクライアントがあります', 'Some clients differ from the realm file')}>
            <div className="flex flex-wrap items-center gap-2">
              <span>{changed.join(', ')}</span>
              <Button
                variant="secondary"
                small
                disabled={busy !== null}
                onClick={() =>
                  void (async () => {
                    for (const c of changed) await change(c, 'reset');
                  })()
                }
              >
                {t('すべてレルム定義の値に戻す', 'Reset all to the realm file')}
              </Button>
            </div>
            <div className="mt-1 text-xs">{t('他のページの実験は、レルム定義どおりの設定を前提にしています。', 'Experiments on other pages assume the settings from the realm file.')}</div>
          </Callout>
        )}
      </Section>

      {detail && (
        <ClientDetailPanel
          detail={detail}
          busy={busy === selected}
          error={changeError?.clientId === selected ? changeError.message : null}
          onSet={(s, v) => setValue(selected, s, v)}
          onReset={() => reset(selected)}
        />
      )}

      <Section title={t('挙動を確かめる', 'Check the behavior')}>
        <p className="text-xs text-slate-600">
          {simulated ? t(
            '実験を選ぶと模擬リクエストを編集できます。リダイレクト先には移動せず、302 と Location またはエラーの内容を表示します。',
            'Choose an experiment to edit its simulated request. Redirects are not followed: inspect the 302 and Location or the error response.',
          ) : t(
            '実験を選ぶと、そのリクエストが下に用意されます。送信は本物の Keycloak に届きます。認可エンドポイントへの GET はブラウザの代わりに playground サーバーが送り、リダイレクトは追いかけないので、302 と Location ヘッダー、または Keycloak のエラー画面 (HTML) がそのまま見えます。',
            "Choosing an experiment prepares its request below. Requests go to the real Keycloak. GETs to the authorization endpoint are sent by the playground server on behalf of the browser and redirects are not followed, so you see the 302 and its Location header, or Keycloak's error page (HTML), as-is.",
          )}
        </p>
        <div className="grid gap-2 md:grid-cols-3">
          {EXPERIMENTS.map((e) => (
            <button
              key={e.id}
              type="button"
              onClick={() => chooseExperiment(e)}
              className={`rounded-lg border p-2.5 text-left text-xs transition-colors ${exp.id === e.id ? 'border-indigo-500 bg-indigo-50 ring-1 ring-indigo-500' : 'border-slate-200 bg-white hover:border-indigo-300'}`}
            >
              <div className="flex items-center gap-1.5">
                <span>{e.ok ? '✅' : '❌'}</span>
                <span className="font-semibold text-slate-800">{tr(e.title)}</span>
              </div>
            </button>
          ))}
        </div>
        <ExperimentPanel
          exp={exp}
          detail={details[exp.client]}
          busy={busy === exp.client}
          error={changeError?.clientId === exp.client ? changeError.message : null}
          onSet={(s, v) => setValue(exp.client, s, v)}
          onReset={() => reset(exp.client)}
          selfToken={selfToken}
          onSelfToken={setSelfToken}
          lastEntry={lastEntry}
          issuedRaw={issuedRaw}
          onResponse={(entry, json) => {
            setLastEntry(entry);
            setIssuedRaw('');
            if (exp.via && entry.response?.status === 200) {
              const saved = saveTokenResponse(json, {
                clientId: exp.spec({ selfToken }).from,
                via: exp.via,
                parentId: exp.needsSelfToken ? wallet.findByRaw(selfToken)?.id : undefined,
              });
              setIssuedRaw(saved.find((w) => w.kind === 'access_token')?.raw ?? '');
            }
          }}
        />
      </Section>

      <Callout kind="keycloak" title={t('管理コンソールで見るところ', 'Where to look in the admin console')}>
        {t(
          <ul>
            <li>
              Clients → (クライアント) → Settings → Capability config: 「Client authentication」(ON = confidential) と Authentication flow のチェックボックス — Standard flow、Direct access
              grants、Implicit flow、Service accounts roles、OAuth 2.0 Device Authorization Grant、Standard token exchange
            </li>
            <li>
              Settings → Access settings (Root URL、Valid redirect URIs、Valid post logout redirect URIs、Web origins)、Login settings (Consent required)、Logout settings (Front channel
              logout、Backchannel logout URL)
            </li>
            <li>Credentials タブ: Client Authenticator (Client Id and Secret / Signed JWT / X509 Certificate など) と Client Secret (confidential のみ)</li>
            <li>Client scopes タブ: Default / Optional の割り当て。Evaluate でトークンの中身を事前に確認できる</li>
            <li>Service accounts roles タブ: Service accounts を ON にしたクライアントの、クライアント自身の権限</li>
            <li>Advanced タブ → Advanced settings: 「Proof Key for Code Exchange Code Challenge Method」</li>
          </ul>,
          <ul>
            <li>
              Clients → (client) → Settings → Capability config: "Client authentication" (ON = confidential) and the Authentication flow checkboxes — Standard flow, Direct access grants, Implicit
              flow, Service accounts roles, OAuth 2.0 Device Authorization Grant, Standard token exchange
            </li>
            <li>
              Settings → Access settings (Root URL, Valid redirect URIs, Valid post logout redirect URIs, Web origins), Login settings (Consent required), Logout settings (Front channel logout,
              Backchannel logout URL)
            </li>
            <li>Credentials tab: Client Authenticator (Client Id and Secret / Signed JWT / X509 Certificate, etc.) and Client Secret (confidential only)</li>
            <li>Client scopes tab: Default / Optional assignments. Evaluate lets you preview token contents</li>
            <li>Service accounts roles tab: the client's own permissions for clients with Service accounts ON</li>
            <li>Advanced tab → Advanced settings: "Proof Key for Code Exchange Code Challenge Method"</li>
          </ul>,
        )}
      </Callout>
    </Page>
  );
}

// ---------------------------------------------------------------- detail panel

function SettingControl({ detail, setting, busy, onSet }: { detail: ClientDetail; setting: Setting; busy: boolean; onSet: (s: Setting, v: string) => void }) {
  const v = currentValue(detail, setting);
  const diff = differs(detail, setting);
  const orig = originalValue(detail, setting);
  return (
    <div className={`flex items-start gap-2 rounded-md border p-2 text-xs ${diff ? 'border-amber-300 bg-amber-50' : 'border-slate-200 bg-white'}`}>
      {setting.kind === 'pkce' ? null : <input type="checkbox" className="mt-0.5" checked={v === 'true'} disabled={busy} onChange={(e) => onSet(setting, e.target.checked ? 'true' : 'false')} />}
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="font-semibold text-slate-800">{setting.label}</span>
          {diff && orig !== undefined && <Badge color="amber">{t(`変更中 (レルム定義: ${valueLabel(setting, orig)})`, `Changed (realm file: ${valueLabel(setting, orig)})`)}</Badge>}
        </div>
        <div className="text-slate-500">{tr(setting.help)}</div>
        {setting.kind === 'pkce' && (
          <select className={`${inputClass} max-w-xs font-sans`} value={v} disabled={busy} onChange={(e) => onSet(setting, e.target.value)}>
            <option value="">{t('(なし: 必須にしない)', '(none: not required)')}</option>
            <option value="S256">S256</option>
            <option value="plain">plain</option>
          </select>
        )}
      </div>
    </div>
  );
}

function UriList({ values }: { values: string[] }) {
  if (!values.length) return <span className="text-slate-400">{t('(なし)', '(none)')}</span>;
  return (
    <div className="flex flex-wrap gap-1">
      {values.map((v) => (
        <code key={v} className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] break-all text-slate-800">
          {v}
        </code>
      ))}
    </div>
  );
}

function ScopeChips({ scopes }: { scopes: string[] }) {
  if (!scopes.length) return <span className="text-slate-400">{t('(なし)', '(none)')}</span>;
  return (
    <div className="flex flex-wrap gap-1.5">
      {scopes.map((s) => (
        <span key={s} title={SCOPE_INFO[s] && tr(SCOPE_INFO[s])} className="rounded-full border border-slate-300 bg-white px-2.5 py-0.5 font-mono text-xs text-slate-700">
          {s}
        </span>
      ))}
    </div>
  );
}

function Row({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="grid gap-1 border-b border-slate-100 py-1.5 text-xs last:border-0 md:grid-cols-[200px_1fr]">
      <div className="font-semibold text-slate-600">{label}</div>
      <div className="min-w-0 text-slate-800">{children}</div>
    </div>
  );
}

function ClientDetailPanel({ detail, busy, error, onSet, onReset }: { detail: ClientDetail; busy: boolean; error: string | null; onSet: (s: Setting, v: string) => void; onReset: () => void }) {
  const c = detail.client;
  const info = CLIENTS[c.clientId];
  const attrs = c.attributes ?? {};
  const secret = c.secret ?? info?.secret;
  const postLogout = (attrs['post.logout.redirect.uris'] ?? '').split('##').filter(Boolean);
  const anyDiff = SETTINGS.some((s) => differs(detail, s));
  const auth = c.clientAuthenticatorType;

  return (
    <Section
      title={t(`クライアントの設定: ${c.clientId}`, `Client settings: ${c.clientId}`)}
      aside={<ExternalLink href={adminConsoleUrl('/clients/' + c.id + '/settings')}>{t('管理コンソールで開く', 'Open in the admin console')}</ExternalLink>}
    >
      <Card>
        <h3 className="mb-1 text-sm font-semibold text-slate-900">{t('基本情報', 'Identity')}</h3>
        <Row label="client_id">
          <code className="font-mono">{c.clientId}</code>
        </Row>
        {info && (
          <Row label={t('役割', 'Role')}>
            <div className="font-medium">{tr(info.title)}</div>
            <div className="text-slate-600">{tr(info.description)}</div>
          </Row>
        )}
        {c.name && (
          <Row label={t('Keycloak 上の Name', 'Name in Keycloak')}>
            {c.name}
          </Row>
        )}
        <Row label={t('アクセスタイプ', 'Access type')}>
          {c.publicClient ? (
            <>
              <Badge color="sky">public</Badge> {t('Client authentication OFF: client_id だけを送る', 'Client authentication OFF: sends client_id only')}
            </>
          ) : (
            <>
              <Badge color="violet">confidential</Badge> {t('Client authentication ON: 毎回クライアント認証が必要', 'Client authentication ON: client authentication required every time')}
            </>
          )}
        </Row>
        {!c.publicClient && (
          <Row label="Client Authenticator">
            <code className="font-mono">{auth ?? '—'}</code>
            {auth && AUTHENTICATOR_INFO[auth] && <div className="text-slate-600">{tr(AUTHENTICATOR_INFO[auth])}</div>}
          </Row>
        )}
        {!c.publicClient && secret && (
          <Row label="Client Secret">
            <code className="font-mono">{secret}</code> <CopyButton text={secret} label={t('コピー', 'Copy')} />
            <div className="text-slate-500">
              {t(
                'デモ用の値なので表示しています。本番ではシークレットを画面やリポジトリに出さない。',
                'Shown because this is a demo value. In production, never expose secrets on screen or in repositories.',
              )}
            </div>
          </Row>
        )}
        {c.enabled === false && (
          <Row label="Enabled">
            <Badge color="red">OFF</Badge>
          </Row>
        )}
      </Card>

      <Card>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-slate-900">{t('使えるフローと要件 (切り替えられます)', 'Allowed flows and requirements (switchable)')}</h3>
          <Button variant="secondary" small disabled={busy || !anyDiff || !detail.original} onClick={onReset}>
            {t('レルム定義の値に戻す', 'Reset to realm file')}
          </Button>
        </div>
        <p className="mb-2 text-xs text-slate-500">
          {t(
            '切り替えると playground サーバーが Admin REST API (PUT /admin/realms/playground/clients/{id}) で即座に変更し、そのリクエストは HTTP トレースに残ります。下の「挙動を確かめる」で違いを試せます。',
            'Switching makes the playground server change it immediately via the Admin REST API (PUT /admin/realms/playground/clients/{id}); that request is recorded in the HTTP trace. Try the difference in "Check the behavior" below.',
          )}
        </p>
        {error && (
          <div className="mb-2">
            <Callout kind="danger" title={t('Keycloak が変更を拒否しました', 'Keycloak rejected the change')}>
              {error}
            </Callout>
          </div>
        )}
        <div className="grid gap-2 md:grid-cols-2">
          {SETTINGS.map((s) => (
            <SettingControl key={s.key} detail={detail} setting={s} busy={busy} onSet={onSet} />
          ))}
        </div>
      </Card>

      <Card>
        <h3 className="mb-1 text-sm font-semibold text-slate-900">{t('ブラウザの戻り先とログアウト', 'Browser return targets and logout')}</h3>
        {c.rootUrl && (
          <Row label="Root URL">
            <code className="font-mono">{c.rootUrl}</code>
          </Row>
        )}
        {c.baseUrl && (
          <Row label="Home URL">
            <code className="font-mono">{c.baseUrl}</code>
          </Row>
        )}
        <Row label="Valid redirect URIs">
          <UriList values={c.redirectUris ?? []} />
          <div className="mt-1 text-slate-500">
            {t(
              '認可レスポンス (code やエラー) を返してよい URI。これ以外には決してリダイレクトしない',
              'URIs the authorization response (code or error) may be sent to. Keycloak never redirects anywhere else',
            )}
          </div>
        </Row>
        <Row label="Web origins">
          <UriList values={c.webOrigins ?? []} />
          <div className="mt-1 text-slate-500">
            {t('CORS で許可するオリジン。「+」はリダイレクト URI のオリジンをすべて許可する意味', 'Origins allowed by CORS. "+" means all origins of the redirect URIs')}
          </div>
        </Row>
        <Row label="Valid post logout redirect URIs">
          <UriList values={postLogout} />
          <div className="mt-1 text-slate-500">
            {t(
              <>
                ログアウト後に <code>post_logout_redirect_uri</code> で戻ってよい URI (<Link to="/oidc/logout">ログアウト</Link>)
              </>,
              <>
                URIs that <code>post_logout_redirect_uri</code> may return to after logout (<Link to="/oidc/logout">Logout</Link>)
              </>,
            )}
          </div>
        </Row>
        <Row label="Front channel logout">{c.frontchannelLogout ? 'ON' : 'OFF'}</Row>
        <Row label="Backchannel logout URL">
          {attrs['backchannel.logout.url'] ? <code className="font-mono break-all">{attrs['backchannel.logout.url']}</code> : <span className="text-slate-400">{t('(なし)', '(none)')}</span>}
          {attrs['backchannel.logout.url'] && (
            <div className="mt-1 text-slate-500">
              {t(
                `ログアウト時に Keycloak がサーバー間で logout_token を POST する先 (Backchannel logout session required: ${attrs['backchannel.logout.session.required'] === 'true' ? 'ON' : 'OFF'})`,
                `Where Keycloak POSTs a logout_token server-to-server at logout (Backchannel logout session required: ${attrs['backchannel.logout.session.required'] === 'true' ? 'ON' : 'OFF'})`,
              )}
            </div>
          )}
        </Row>
      </Card>

      <Card>
        <h3 className="mb-1 text-sm font-semibold text-slate-900">{t('トークンに入るもの', 'What goes into tokens')}</h3>
        <Row label={t('Default クライアントスコープ', 'Default client scopes')}>
          <ScopeChips scopes={detail.defaultScopes} />
          <div className="mt-1 text-slate-500">{t('要求しなくても常に適用される', 'Always applied, even when not requested')}</div>
        </Row>
        <Row label={t('Optional クライアントスコープ', 'Optional client scopes')}>
          <ScopeChips scopes={detail.optionalScopes} />
          <div className="mt-1 text-slate-500">
            {t(
              <>
                scope パラメータで要求したときだけ適用される。中身は <Link to="/oidc/scopes">スコープとクレーム</Link> で確認できる
              </>,
              <>
                Applied only when requested in the scope parameter. See their contents in <Link to="/oidc/scopes">Scopes and claims</Link>
              </>,
            )}
          </div>
        </Row>
        <Row label="Full scope allowed">
          {c.fullScopeAllowed ? 'ON' : 'OFF'}
          <div className="mt-1 text-slate-500">
            {t(
              'ON だとユーザーの全ロールがトークンに入る。OFF ならロールのスコープマッピング (クライアントとクライアントスコープの Scope タブ) で許したロールだけ。Keycloak 26.8 では非推奨になり、この playground のクライアントはすべて OFF',
              "When ON, all of the user's roles go into tokens. When OFF, only roles allowed by role scope mappings (the Scope tab of the client and of client scopes). Deprecated in Keycloak 26.8; every playground client has it OFF",
            )}
          </div>
        </Row>
        {detail.serviceAccount && (
          <Row label={t('サービスアカウントのロール', 'Service account roles')}>
            <div>
              <code className="font-mono">{detail.serviceAccount.username}</code>
            </div>
            <div className="mt-1 flex flex-wrap gap-1">
              {detail.serviceAccount.realmRoles.map((r) => (
                <Badge key={r} color="slate" title={t('レルムロール', 'Realm role')}>
                  {r}
                </Badge>
              ))}
              {Object.entries(detail.serviceAccount.clientRoles).flatMap(([client, roles]) =>
                roles.map((r) => (
                  <Badge key={`${client}:${r}`} color="indigo" title={t('クライアントロール', 'Client role')}>
                    {client}: {r}
                  </Badge>
                )),
              )}
            </div>
            <div className="mt-1 text-slate-500">
              {t(
                <>
                  client_credentials で取ったトークンに入りうる権限 (<Link to="/oauth/client-credentials">クライアントクレデンシャル</Link>)
                </>,
                <>
                  Permissions that can appear in tokens obtained with client_credentials (<Link to="/oauth/client-credentials">Client credentials</Link>)
                </>,
              )}
            </div>
          </Row>
        )}
      </Card>
    </Section>
  );
}

// ---------------------------------------------------------------- experiment panel

function ExperimentPanel({
  exp,
  detail,
  busy,
  error,
  onSet,
  onReset,
  selfToken,
  onSelfToken,
  lastEntry,
  issuedRaw,
  onResponse,
}: {
  exp: Experiment;
  detail: ClientDetail | undefined;
  busy: boolean;
  error: string | null;
  onSet: (s: Setting, v: string) => void;
  onReset: () => void;
  selfToken: string;
  onSelfToken: (raw: string) => void;
  lastEntry: TraceEntry | null;
  issuedRaw: string;
  onResponse: (entry: TraceEntry, json: Record<string, unknown> | undefined) => void;
}) {
  const toggleSetting = exp.toggle && SETTINGS.find((s) => s.key === exp.toggle!.key);
  const toggled = !!(exp.toggle && toggleSetting && detail && currentValue(detail, toggleSetting) === exp.toggle.value);
  const expectOk = toggled ? exp.toggle!.ok : exp.ok;
  const expectText = toggled ? exp.toggle!.explain : exp.explain;
  const otherDiffs = detail ? SETTINGS.filter((s) => s.key !== exp.toggle?.key && differs(detail, s)) : [];
  const spec = exp.spec({ selfToken });

  return (
    <Card className="space-y-3">
      <Expectation ok={expectOk}>{tr(expectText)}</Expectation>

      {exp.toggle && toggleSetting && detail && (
        <div className="flex flex-wrap items-center gap-2 rounded-md bg-slate-50 p-2 text-xs">
          <span className="font-mono font-semibold">{exp.client}</span>
          <span>→ {toggleSetting.label}:</span>
          <Badge color={differs(detail, toggleSetting) ? 'amber' : 'slate'}>{valueLabel(toggleSetting, currentValue(detail, toggleSetting))}</Badge>
          {!toggled ? (
            <Button small disabled={busy} onClick={() => onSet(toggleSetting, exp.toggle!.value)}>
              {t(`${valueLabel(toggleSetting, exp.toggle.value)} にする`, `Set to ${valueLabel(toggleSetting, exp.toggle.value)}`)}
            </Button>
          ) : (
            <span className="text-slate-500">{t('→ もう一度送信して違いを見る', '→ send again to see the difference')}</span>
          )}
          <Button variant="secondary" small disabled={busy || !SETTINGS.some((s) => differs(detail, s))} onClick={onReset}>
            {t('レルム定義の値に戻す', 'Reset to realm file')}
          </Button>
        </div>
      )}
      {error && (
        <Callout kind="danger" title={t('Keycloak が変更を拒否しました', 'Keycloak rejected the change')}>
          {error}
        </Callout>
      )}
      {otherDiffs.length > 0 && (
        <Callout kind="warn">
          {t(
            `${exp.client} の設定がレルム定義から変わっています (${otherDiffs.map((s) => s.short).join(', ')})。予想と違う結果になることがあります。`,
            `${exp.client}'s settings differ from the realm file (${otherDiffs.map((s) => s.short).join(', ')}). The result may not match the expectation.`,
          )}
        </Callout>
      )}

      {exp.needsSelfToken && (
        <div className="space-y-2 rounded-md border border-slate-200 p-3">
          <div className="text-sm font-semibold text-slate-800">{t('1. web-app で alice のトークンを取る (パスワードグラント)', '1. Get a token for alice with web-app (password grant)')}</div>
          <HttpExchange
            spec={(() => {
              const ca = clientAuthRows('web-app', 'client_secret_basic');
              return {
                from: 'web-app',
                to: 'keycloak',
                label: t('web-app がパスワードグラントでトークン要求', 'web-app requests tokens with the password grant'),
                method: 'POST' as const,
                url: endpoints().token,
                headers: ca.headers,
                params: [
                  {
                    key: 'grant_type',
                    value: GRANT.password,
                    hint: t('web-app は Direct access grants が ON', 'web-app has Direct access grants ON'),
                  },
                  { key: 'username', value: 'alice' },
                  { key: 'password', value: 'alice' },
                  { key: 'scope', value: 'openid' },
                  ...ca.params,
                ],
              };
            })()}
            sendLabel={t('トークンを取る', 'Get tokens')}
            onResponse={(entry, json) => {
              if (entry.response?.status !== 200) return;
              const saved = saveTokenResponse(json, {
                clientId: 'web-app',
                via: 'password',
              });
              const at = saved.find((w) => w.kind === 'access_token');
              if (at) onSelfToken(at.raw);
            }}
          />
          {selfToken && <TokenSummary raw={selfToken} />}
          <div className="text-sm font-semibold text-slate-800">{t('2. web-app がそのトークンを交換する', '2. web-app exchanges that token')}</div>
        </div>
      )}

      <HttpExchange spec={spec} onResponse={onResponse}>
        {exp.needsSelfToken && !selfToken && (
          <Callout kind="warn" title={t('subject_token が空です', 'subject_token is empty')}>
            {t('先に 1. で web-app のトークンを取ってください。', 'First get a web-app token in step 1.')}
          </Callout>
        )}
      </HttpExchange>

      {lastEntry && <Outcome entry={lastEntry} expectOk={expectOk} issuedRaw={issuedRaw} />}
    </Card>
  );
}

function Outcome({ entry, expectOk, issuedRaw }: { entry: TraceEntry; expectOk: boolean; issuedRaw: string }) {
  const ok = succeeded(entry);
  const status = entry.response?.status;
  const json = responseJson(entry);
  const body = entry.response?.body ?? '';
  const location = headerOf(entry, 'location');
  const locParams = location ? locationParams(location) : [];
  const kcError = json ? undefined : kcErrorMessage(body);
  const isLoginPage = !json && !kcError && status === 200 && /<html/i.test(body);

  return (
    <div className="space-y-2 rounded-md border border-slate-200 bg-white p-3 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold text-slate-600">{t('結果のまとめ', 'Result summary')}</span>
        <StatusBadge status={status} error={entry.error} />
        <span>{ok ? t('✅ 受け付けられた', '✅ accepted') : t('❌ 拒否された', '❌ rejected')}</span>
        {ok === expectOk ? <Badge color="green">{t('予想どおり', 'As expected')}</Badge> : <Badge color="amber">{t('予想と違う (設定を確認してみよう)', 'Unexpected (check the settings)')}</Badge>}
      </div>
      {json && typeof json.error === 'string' && (
        <div>
          <code className="font-mono font-semibold">{json.error}</code>
          {typeof json.error_description === 'string' && <span> — {json.error_description}</span>}
        </div>
      )}
      {location && (
        <div className="space-y-1">
          <div>
            <span className="font-semibold text-slate-600">Location: </span>
            <code className="font-mono break-all">{location}</code>
          </div>
          {locParams.length > 0 && (
            <table className="font-mono text-[11px]">
              <tbody>
                {locParams.map(([k, v], i) => (
                  <tr key={i} className="align-top">
                    <td className="pr-2 font-semibold whitespace-nowrap">{k}</td>
                    <td className="break-all">{v}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <div className="text-slate-500">
            {t(
              'redirect_uri が登録済みなので、Keycloak はブラウザをクライアントへ戻す (エラーもクライアントが受け取る)。インプリシットフローの応答は # の後ろ (フラグメント) に入る。',
              'Because redirect_uri is registered, Keycloak sends the browser back to the client (the client receives the error too). Implicit-flow responses go after the # (fragment).',
            )}
          </div>
        </div>
      )}
      {kcError && (
        <div>
          <span className="font-semibold text-slate-600">{t('Keycloak のエラー画面: ', 'Keycloak error page: ')}</span>
          <span className="font-semibold text-rose-700">{kcError}</span>
          <div className="text-slate-500">
            {t(
              'ブラウザはクライアントに戻らず、Keycloak の画面にエラーが表示される (HTML の id="kc-error-message" 要素から抜き出した文言)。',
              'The browser is not sent back to the client; the error is shown on Keycloak\'s page (text extracted from the id="kc-error-message" element in the HTML).',
            )}
          </div>
        </div>
      )}
      {isLoginPage && (
        <div className="text-slate-700">
          {t('Keycloak のログイン画面 (HTML) が返った = 認可リクエストは受け付けられた。', "Keycloak's login page (HTML) came back = the authorization request was accepted.")}
        </div>
      )}
      {issuedRaw && (
        <div className="space-y-1">
          <div className="text-slate-600">{t('発行されたアクセストークン (ウォレットに保存しました)', 'Issued access token (saved to the wallet)')}</div>
          <TokenSummary raw={issuedRaw} />
        </div>
      )}
    </div>
  );
}
