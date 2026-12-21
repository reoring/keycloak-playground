import { endpoints } from './config';
import { getLang, t } from './i18n';
import { clientAuthRows, type ClientAuthMethod, type RequestSpec, type Row } from './http';
import { randomString, s256 } from './pkce';
import { GRANT } from './realm';
import { simulated, simulator } from './simulation';
import { addTrace } from './trace';

/** 認可リクエストを送ってから /callback に戻ってくるまでの間、sessionStorage に置いておく情報 */
export type PendingAuth = {
  state: string;
  /** 結果を受け取る画面のキー */
  flow: string;
  /** /callback のあと戻る画面 */
  returnTo: string;
  clientId: string;
  redirectUri: string;
  scope: string;
  nonce?: string;
  codeVerifier?: string;
  createdAt: number;
};

/** /callback で受け取った認可レスポンス */
export type AuthResult = {
  pending: PendingAuth;
  /** redirect_uri に付いてきたクエリ (code / state / session_state / iss / error …) */
  params: Record<string, string>;
  url: string;
  receivedAt: number;
};

const PENDING = 'kc-playground.pending.';
const RESULT = 'kc-playground.result.';

export function takePending(state: string): PendingAuth | null {
  const raw = sessionStorage.getItem(PENDING + state);
  if (!raw) return null;
  sessionStorage.removeItem(PENDING + state);
  return JSON.parse(raw) as PendingAuth;
}

export function saveResult(result: AuthResult) {
  sessionStorage.setItem(RESULT + result.pending.flow, JSON.stringify(result));
}

/** その画面の最新の認可レスポンス (新しい認可リクエストを始めるまで残る) */
export function loadResult(flow: string): AuthResult | null {
  const raw = sessionStorage.getItem(RESULT + flow);
  return raw ? (JSON.parse(raw) as AuthResult) : null;
}

export function clearResult(flow: string) {
  sessionStorage.removeItem(RESULT + flow);
}

export type AuthRequestOptions = {
  flow: string;
  returnTo: string;
  clientId: string;
  scope: string;
  /** PKCE を付けるか (public クライアントでは必須) */
  pkce?: boolean;
  prompt?: string;
  loginHint?: string;
};

export type PreparedAuth = {
  pending: PendingAuth;
  /** 認可エンドポイントに付けるクエリパラメータ (画面で編集できる) */
  params: Row[];
  codeChallenge?: string;
};

export async function prepareAuthorization(o: AuthRequestOptions): Promise<PreparedAuth> {
  const state = randomString(16);
  const nonce = randomString(16);
  const codeVerifier = o.pkce === false ? undefined : randomString(32);
  const codeChallenge = codeVerifier ? await s256(codeVerifier) : undefined;
  const redirectUri = endpoints().callback;
  const params: Row[] = [
    {
      key: 'response_type',
      value: 'code',
      hint: t('認可コードフロー。トークンではなく一時的な「認可コード」をリダイレクトで受け取る', 'Authorization code flow: the redirect carries a short-lived authorization code, not the tokens'),
    },
    { key: 'client_id', value: o.clientId, hint: t('どのクライアントとしてログインするか', 'Which client the user logs in to') },
    {
      key: 'redirect_uri',
      value: redirectUri,
      hint: t('ログイン後に戻る URL。クライアントに登録済みの値と一致しないと拒否される', 'Where to return after login. Rejected unless it matches a value registered on the client'),
    },
    {
      key: 'scope',
      value: o.scope,
      hint: t('openid があると OIDC (ID トークンが発行される)。他はクライアントスコープ名', 'openid makes it OIDC (an ID token is issued). The rest are client scope names'),
    },
    { key: 'state', value: state, hint: t('CSRF 対策。戻ってきた state が送った値と一致するか確認する', 'CSRF protection: check that the returned state matches the one sent') },
    { key: 'nonce', value: nonce, hint: t('ID トークンにそのまま入って返る。リプレイ攻撃対策', 'Echoed back inside the ID token, to prevent replay') },
  ];
  if (codeChallenge) {
    params.push(
      {
        key: 'code_challenge',
        value: codeChallenge,
        hint: t('BASE64URL(SHA256(code_verifier))。code_verifier 自体はまだ送らない', 'BASE64URL(SHA256(code_verifier)). The code_verifier itself is not sent yet'),
      },
      { key: 'code_challenge_method', value: 'S256', hint: t('spa / agent-chat は S256 が必須 (pkce.code.challenge.method)', 'spa / agent-chat require S256 (pkce.code.challenge.method)') },
    );
  }
  if (o.prompt) {
    params.push({
      key: 'prompt',
      value: o.prompt,
      hint: t('login=必ず再ログイン / consent=同意画面を出す / none=画面を出さない (未ログインならエラー)', 'login = always re-authenticate / consent = show the consent screen / none = no UI (error if not logged in)'),
    });
  }
  if (o.loginHint) params.push({ key: 'login_hint', value: o.loginHint, hint: t('ログイン画面のユーザー名欄に事前入力する', 'Pre-fills the username on the login page') });
  params.push({ key: 'ui_locales', value: getLang(), hint: t('Keycloak のログイン画面の言語 (この画面の言語に合わせている)', "Language of Keycloak's login page (follows this UI's language)") });
  return {
    pending: { state, flow: o.flow, returnTo: o.returnTo, clientId: o.clientId, redirectUri, scope: o.scope, nonce, codeVerifier, createdAt: Date.now() },
    params,
    codeChallenge,
  };
}

export function authorizeUrl(params: Row[]): string {
  const q = new URLSearchParams(params.filter((r) => r.enabled !== false && r.key).map((r) => [r.key, r.value]));
  return `${endpoints().auth}?${q.toString()}`;
}

/** pending を保存してブラウザを Keycloak のログイン画面へ移動させる */
export async function redirectToKeycloak(pending: PendingAuth, url: string, label = t('認可リクエスト', 'Authorization request')) {
  sessionStorage.setItem(PENDING + pending.state, JSON.stringify(pending));
  clearResult(pending.flow);
  await addTrace({
    from: 'browser',
    to: 'keycloak',
    kind: 'redirect',
    label: `${label} ${t('(ブラウザを Keycloak の認可エンドポイントへ移動)', '(browser navigates to the Keycloak authorization endpoint)')}`,
    request: { method: 'GET', url, headers: {} },
  });
  if (simulated) await simulator.interact(url);
  else window.location.assign(url);
}

/** 認可コード → トークンのリクエスト */
export function codeTokenSpec(result: AuthResult, auth: ClientAuthMethod = 'client_secret_basic'): RequestSpec {
  const { pending, params } = result;
  const ca = clientAuthRows(pending.clientId, auth);
  const rows: Row[] = [
    { key: 'grant_type', value: GRANT.authorizationCode, hint: t('認可コードをトークンに交換する', 'Exchange the authorization code for tokens') },
    {
      key: 'code',
      value: params.code ?? '',
      hint: t('リダイレクトで受け取った認可コード。1 回しか使えず、有効期限は短い (Keycloak 既定 60 秒)', 'The code from the redirect. Single use and short-lived (60 s by default in Keycloak)'),
    },
    { key: 'redirect_uri', value: pending.redirectUri, hint: t('認可リクエストと同じ値でなければならない', 'Must be the same value as in the authorization request') },
  ];
  if (pending.codeVerifier) {
    rows.push({
      key: 'code_verifier',
      value: pending.codeVerifier,
      hint: t('ここで初めて送る。Keycloak は SHA256 して code_challenge と一致するか確かめる', 'Sent for the first time here. Keycloak hashes it with SHA-256 and compares it with the code_challenge'),
    });
  }
  return {
    from: pending.clientId,
    to: 'keycloak',
    label: t('トークンリクエスト (authorization_code)', 'Token request (authorization_code)'),
    method: 'POST',
    url: endpoints().token,
    headers: ca.headers,
    params: [...rows, ...ca.params],
  };
}
