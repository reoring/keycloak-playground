import { useEffect, useState } from 'react';
import { HttpExchange } from '../components/HttpExchange';
import { JwtView } from '../components/JwtView';
import { RowsEditor } from '../components/RowsEditor';
import { Badge, Button, Callout, Chips, CopyButton, Field, Page, Select, Step } from '../components/ui';
import { config, endpoints } from '../lib/config';
import { clientAuthRows, type ClientAuthMethod, type RequestSpec, type Row } from '../lib/http';
import { tr, t, type Text } from '../lib/i18n';
import { decodeJwt } from '../lib/jwt';
import { authorizeUrl, codeTokenSpec, loadResult, prepareAuthorization, redirectToKeycloak, type PreparedAuth } from '../lib/oauth';
import { CLIENTS, SCOPE_INFO, USERS } from '../lib/realm';
import { Link } from '../lib/router';
import { KIND_LABEL, saveTokenResponse, type WalletToken } from '../lib/wallet';

const FLOW = 'auth-code';
const RETURN_TO = '/oidc/auth-code';
const LOGIN_CLIENTS = ['spa', 'web-app', 'agent-chat'];
const DEFAULT_SCOPES: Record<string, string[]> = { spa: ['orders'], 'web-app': ['orders'], 'agent-chat': [] };

const CALLBACK_PARAM_INFO: Record<string, Text> = {
  code: { ja: '認可コード。これ自体ではAPIを呼べない。クライアントがトークンエンドポイントでトークンに交換する', en: 'The authorization code. It cannot call APIs by itself; the client exchanges it for tokens at the token endpoint' },
  state: { ja: '送った state がそのまま返る。一致しなければ他人が仕込んだレスポンス (CSRF) なので捨てる', en: 'The state you sent is returned as-is. If it does not match, the response was planted by someone else (CSRF) and must be discarded' },
  session_state: { ja: 'Keycloak のユーザーセッション ID (トークンの sid と同じ)', en: 'Keycloak user session ID (same as the token\'s sid)' },
  iss: { ja: '認可サーバーの識別子 (RFC 9207)。複数の IdP を使うときの mix-up 攻撃対策に照合する', en: 'Authorization server identifier (RFC 9207). Checked to prevent mix-up attacks when using multiple IdPs' },
  error: { ja: 'エラーコード', en: 'Error code' },
  error_description: { ja: 'エラーの説明', en: 'Error description' },
};

const AUTH_ERRORS: Record<string, Text> = {
  access_denied: { ja: 'ユーザーが同意画面で「いいえ」を押した、またはアクセスが拒否された', en: 'The user clicked "No" on the consent screen, or access was denied' },
  invalid_scope: { ja: 'クライアントに割り当てられていないスコープを要求した', en: 'A scope not assigned to the client was requested' },
  login_required: { ja: 'prompt=none なのに Keycloak にログインしていない (SSO セッションがない)', en: 'prompt=none but not logged in to Keycloak (no SSO session)' },
  consent_required: { ja: 'prompt=none だが同意が必要', en: 'prompt=none but consent is required' },
  interaction_required: { ja: 'prompt=none だがユーザー操作が必要', en: 'prompt=none but user interaction is required' },
  invalid_request: { ja: 'パラメータが不足・不正 (例: PKCE 必須のクライアントで code_challenge がない)', en: 'Missing or invalid parameters (e.g. no code_challenge for a client that requires PKCE)' },
  unauthorized_client: { ja: 'このクライアントには許可されていないフロー', en: 'This flow is not allowed for this client' },
};

const RESPONSE_INFO: Record<string, Text> = {
  access_token: { ja: 'API を呼ぶときに Authorization: Bearer で送るトークン', en: 'The token sent as Authorization: Bearer when calling APIs' },
  expires_in: { ja: 'アクセストークンの有効秒数 (レルム設定 Access Token Lifespan。既定 300 秒)', en: 'Access token lifetime in seconds (realm setting Access Token Lifespan; default 300)' },
  refresh_expires_in: { ja: 'リフレッシュトークンの有効秒数 (SSO Session Idle。既定 1800 秒)。offline_access を要求したオフライントークンでは Offline Session Idle (既定 30 日 = 2592000)', en: 'Refresh token lifetime in seconds (SSO Session Idle; default 1800). For offline tokens requested with offline_access, Offline Session Idle (default 30 days = 2592000)' },
  refresh_token: { ja: 'アクセストークンを取り直すためのトークン。クライアントだけが保持し、API には送らない', en: 'A token for obtaining new access tokens. Only the client holds it; it is never sent to APIs' },
  token_type: { ja: 'Bearer = 持っている人なら誰でも使えるトークン', en: 'Bearer = a token anyone who holds it can use' },
  id_token: { ja: 'ログインしたユーザーが誰かをクライアントに伝える (OIDC)。API には送らない', en: 'Tells the client who the logged-in user is (OIDC). Never sent to APIs' },
  'not-before-policy': { ja: 'この時刻より前に発行されたトークンは無効 (管理者が失効ポリシーを push したとき)', en: 'Tokens issued before this time are invalid (when an admin pushes a revocation policy)' },
  session_state: { ja: 'ユーザーセッション ID', en: 'User session ID' },
  scope: { ja: '実際に付与されたスコープ。要求していなくてもデフォルトスコープは付く', en: 'The scopes actually granted. Default scopes are included even if not requested' },
};

function rowValue(rows: Row[], key: string): string | undefined {
  return rows.find((r) => r.key === key && r.enabled !== false)?.value;
}

export function AuthCode() {
  const [clientId, setClientId] = useState('spa');
  const client = CLIENTS[clientId];
  const [openid, setOpenid] = useState(true);
  const [scopes, setScopes] = useState<string[]>(DEFAULT_SCOPES.spa);
  const [pkce, setPkce] = useState(true);
  const [prompt, setPrompt] = useState('');
  const [loginHint, setLoginHint] = useState('');
  const [usePar, setUsePar] = useState(false);
  const [authMethod, setAuthMethod] = useState<ClientAuthMethod>('client_secret_basic');
  const [regen, setRegen] = useState(0);
  const [prepared, setPrepared] = useState<PreparedAuth | null>(null);
  const [authParams, setAuthParams] = useState<Row[]>([]);
  const [requestUri, setRequestUri] = useState<string | null>(null);
  const [result] = useState(() => loadResult(FLOW));
  const [tokens, setTokens] = useState<WalletToken[]>([]);
  const [tab, setTab] = useState<'id_token' | 'access_token' | 'refresh_token'>('id_token');
  const ep = endpoints();

  const scope = [openid ? 'openid' : '', ...scopes.filter((s) => client.optionalScopes.includes(s))].filter(Boolean).join(' ');

  useEffect(() => {
    let cancelled = false;
    void prepareAuthorization({ flow: FLOW, returnTo: RETURN_TO, clientId, scope, pkce, prompt: prompt || undefined, loginHint: loginHint || undefined }).then((p) => {
      if (cancelled) return;
      setPrepared(p);
      setAuthParams(p.params);
      setRequestUri(null);
    });
    return () => {
      cancelled = true;
    };
  }, [clientId, scope, pkce, prompt, loginHint, regen]);

  function selectClient(id: string) {
    setClientId(id);
    setScopes(DEFAULT_SCOPES[id] ?? []);
    setPkce(true);
  }

  async function go(url: string) {
    if (!prepared) return;
    // 画面で編集した値を正として pending に残す (state を変えたら callback での照合もその値で行う)
    const pending = {
      ...prepared.pending,
      state: rowValue(authParams, 'state') ?? '',
      redirectUri: rowValue(authParams, 'redirect_uri') ?? prepared.pending.redirectUri,
      scope: rowValue(authParams, 'scope') ?? '',
      nonce: rowValue(authParams, 'nonce'),
    };
    await redirectToKeycloak(pending, url, t(`認可リクエスト (${clientId})`, `Authorization request (${clientId})`));
  }

  const ca = clientAuthRows(clientId, authMethod);
  const parSpec: RequestSpec = {
    from: clientId,
    to: 'keycloak',
    label: t('PAR: 認可リクエストのパラメータを先にバックチャネルで登録', 'PAR: register authorization request parameters via back channel first'),
    method: 'POST',
    url: ep.par,
    headers: ca.headers,
    params: [...authParams, ...ca.params],
  };
  const authUrl = usePar
    ? requestUri
      ? `${ep.auth}?${new URLSearchParams({ client_id: clientId, request_uri: requestUri }).toString()}`
      : null
    : authorizeUrl(authParams);

  const idToken = tokens.find((tok) => tok.kind === 'id_token');
  const idPayload = decodeJwt(idToken?.raw)?.payload;
  const shown = tokens.find((tok) => tok.kind === tab) ?? tokens[0];

  return (
    <Page
      title={t('認可コードフロー + PKCE', 'Authorization Code Flow + PKCE')}
      lead={
        <>
          {t(
            <p>
              ブラウザを Keycloak のログイン画面へ送り、戻ってきた<strong>認可コード</strong>をクライアントがトークンに交換する、OIDC / OAuth 2.0 の基本フローです。
              各ステップで実際に送るパラメータを確認・編集できます。HTTP のやりとりは右の「HTTP トレース」に流れます。
            </p>,
            <p>
              The basic OIDC / OAuth 2.0 flow: the browser is sent to the Keycloak login page, and the client exchanges the returned <strong>authorization code</strong> for tokens.
              You can inspect and edit the parameters sent at each step. HTTP exchanges appear in the "HTTP trace" on the right.
            </p>,
          )}
          <p>
            {t('ログインに使えるユーザー: ', 'Users you can log in with: ')}
            {USERS.map((u) => `${u.username} / ${u.password}`).join(t('、', ', '))}
          </p>
        </>
      }
    >
      <Step n={1} title={t('クライアントとスコープを選ぶ', 'Choose a client and scopes')}>
        <div className="grid gap-2 md:grid-cols-3">
          {LOGIN_CLIENTS.map((id) => (
            <button
              key={id}
              type="button"
              onClick={() => selectClient(id)}
              className={`rounded-lg border p-3 text-left text-xs transition-colors ${clientId === id ? 'border-indigo-500 bg-indigo-50 ring-1 ring-indigo-500' : 'border-slate-200 hover:border-indigo-300'}`}
            >
              <div className="flex items-center gap-2">
                <span className="font-mono text-sm font-semibold">{id}</span>
                <Badge color={CLIENTS[id].type === 'public' ? 'sky' : 'amber'}>{CLIENTS[id].type}</Badge>
                {CLIENTS[id].consentRequired && <Badge color="violet">{t('同意必須', 'Consent required')}</Badge>}
              </div>
              <p className="mt-1 text-slate-600">{tr(CLIENTS[id].description)}</p>
            </button>
          ))}
        </div>
        <Field
          label="scope"
          hint={t(
            `デフォルトスコープ (${client.defaultScopes.join(', ')}) は要求しなくても常に付きます。ここで選ぶのはオプションスコープです。`,
            `Default scopes (${client.defaultScopes.join(', ')}) are always included even if not requested. Here you choose optional scopes.`,
          )}
        >
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-1 text-xs">
              <input type="checkbox" checked={openid} onChange={(e) => setOpenid(e.target.checked)} /> <code className="font-mono">openid</code>
            </label>
            <Chips
              options={client.optionalScopes.map((s) => ({ value: s, title: SCOPE_INFO[s] && tr(SCOPE_INFO[s]) }))}
              selected={scopes}
              onToggle={(s) => setScopes(scopes.includes(s) ? scopes.filter((x) => x !== s) : [...scopes, s])}
            />
          </div>
        </Field>
        <div className="space-y-1 text-xs text-slate-600">
          {['openid', ...scopes].filter((s) => SCOPE_INFO[s] && (s !== 'openid' || openid)).map((s) => (
            <div key={s}>
              <code className="font-mono font-semibold">{s}</code>: {SCOPE_INFO[s] && tr(SCOPE_INFO[s])}
            </div>
          ))}
        </div>
        <div className="grid gap-3 md:grid-cols-4">
          <Field label="prompt">
            <Select
              value={prompt}
              onChange={setPrompt}
              options={[
                { value: '', label: t('(指定なし) SSO セッションがあれば画面なし', '(unset) no screen if an SSO session exists') },
                { value: 'login', label: t('login — 必ずログイン画面', 'login — always show the login screen') },
                { value: 'consent', label: t('consent — 同意画面を出す', 'consent — show the consent screen') },
                { value: 'none', label: t('none — 画面を出さない', 'none — show no screen') },
              ]}
            />
          </Field>
          <Field label="login_hint">
            <Select value={loginHint} onChange={setLoginHint} options={[{ value: '', label: t('(なし)', '(none)') }, ...USERS.map((u) => ({ value: u.username, label: u.username }))]} />
          </Field>
          <Field label="PKCE">
            <label className="flex items-center gap-1 pt-1.5 text-xs">
              <input type="checkbox" checked={pkce} onChange={(e) => setPkce(e.target.checked)} /> {t('code_challenge を付ける', 'Add code_challenge')}
            </label>
          </Field>
          <Field label="PAR (RFC 9126)">
            <label className="flex items-center gap-1 pt-1.5 text-xs">
              <input type="checkbox" checked={usePar} onChange={(e) => setUsePar(e.target.checked)} /> {t('パラメータを先に POST する', 'POST parameters first')}
            </label>
          </Field>
        </div>
        {!pkce && client.type === 'public' && (
          <Callout kind="warn">
            {t(
              `${clientId} は PKCE (S256) 必須に設定されています。code_challenge なしで進むと Keycloak がエラーを返す様子を確認できます。`,
              `${clientId} is configured to require PKCE (S256). Proceed without code_challenge to see Keycloak return an error.`,
            )}
          </Callout>
        )}
      </Step>

      <Step
        n={2}
        title={t('state / nonce / PKCE の値を作る (ブラウザ内)', 'Generate state / nonce / PKCE values (in the browser)')}
        aside={
          <Button small variant="secondary" onClick={() => setRegen(regen + 1)}>
            {t('作り直す', 'Regenerate')}
          </Button>
        }
      >
        {prepared && (
          <table className="w-full text-xs">
            <tbody>
              {[
                ['state', prepared.pending.state, t('ランダム値。sessionStorage に保存しておき、戻ってきた値と照合する', 'Random value. Saved in sessionStorage and compared with the returned value')],
                ['nonce', prepared.pending.nonce ?? '', t('ランダム値。ID トークンの nonce クレームと照合する', 'Random value. Compared with the nonce claim in the ID token')],
                ['code_verifier', prepared.pending.codeVerifier ?? t('(PKCE なし)', '(no PKCE)'), t('ランダム値 (43〜128 文字)。ブラウザ内に秘密として保持し、トークンリクエストで初めて送る', 'Random value (43–128 chars). Kept secret in the browser and sent only in the token request')],
                ['code_challenge', prepared.codeChallenge ?? t('(PKCE なし)', '(no PKCE)'), t('BASE64URL(SHA256(code_verifier))。認可リクエストで送る。ここから verifier は逆算できない', 'BASE64URL(SHA256(code_verifier)). Sent in the authorization request. The verifier cannot be derived from it')],
              ].map(([k, v, d]) => (
                <tr key={k} className="border-b border-slate-100 align-top">
                  <td className="w-32 py-1.5 pr-2 font-mono font-semibold">{k}</td>
                  <td className="py-1.5 pr-2 font-mono break-all">{v}</td>
                  <td className="w-[45%] py-1.5 text-slate-500">{d}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <Callout kind="info">
          {t(
            'PKCE は「認可コードを盗まれても、code_verifier を知らない攻撃者はトークンに交換できない」ようにする仕組みです。client_secret を持てない SPA やネイティブアプリでは必須で、OAuth 2.1 では全クライアントに推奨されています。',
            'PKCE ensures that even if an authorization code is stolen, an attacker who does not know the code_verifier cannot exchange it for tokens. It is mandatory for SPAs and native apps that cannot hold a client_secret, and OAuth 2.1 recommends it for all clients.',
          )}
        </Callout>
      </Step>

      <Step
        n={3}
        title={
          usePar
            ? t('PAR でパラメータを登録してから、ブラウザを Keycloak へ', 'Register parameters with PAR, then send the browser to Keycloak')
            : t('認可リクエスト: ブラウザを Keycloak へ移動させる', 'Authorization request: send the browser to Keycloak')
        }
      >
        <p className="text-xs text-slate-600">
          {t(
            <>
              パラメータは編集できます (例: <code className="font-mono">redirect_uri</code> を変える、<code className="font-mono">code_challenge</code> を外す)。チェックを外した行は送りません。
            </>,
            <>
              You can edit the parameters (e.g. change <code className="font-mono">redirect_uri</code>, remove <code className="font-mono">code_challenge</code>). Unchecked rows are not sent.
            </>,
          )}
        </p>
        {usePar ? (
          <>
            <Callout kind="info">
              {t(
                <>
                  PAR では、認可リクエストのパラメータをブラウザの URL に載せず、クライアントがバックチャネルで先に Keycloak へ POST します。返ってきた <code>request_uri</code> だけをブラウザで渡すので、URL の改ざんやパラメータの漏えいを防げます。
                </>,
                <>
                  With PAR, the authorization request parameters are not put in the browser URL; the client first POSTs them to Keycloak over the back channel. Only the returned <code>request_uri</code> is passed through the browser, preventing URL tampering and parameter leakage.
                </>,
              )}
            </Callout>
            <HttpExchange spec={parSpec} sendLabel={t('PAR を送信', 'Send PAR')} onResponse={(_, json) => setRequestUri(typeof json?.request_uri === 'string' ? json.request_uri : null)} />
          </>
        ) : (
          <RowsEditor rows={authParams} onChange={setAuthParams} addLabel={t('+ パラメータを追加', '+ Add parameter')} />
        )}
        {authUrl && (
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs font-semibold text-slate-600">
              <span>{t('認可リクエスト URL (ブラウザがこの URL を開く)', 'Authorization request URL (the browser opens this URL)')}</span>
              <CopyButton text={authUrl} />
            </div>
            <div className="rounded-md bg-slate-100 p-2 font-mono text-[11px] break-all text-slate-700">{authUrl}</div>
            <Button onClick={() => void go(authUrl)}>{t('Keycloak でログインする →', 'Log in with Keycloak →')}</Button>
            <p className="text-xs text-slate-500">
              {t(
                'Keycloak にすでにログイン済み (SSO セッションあり) なら、ログイン画面を出さずにすぐ戻ってきます。別ユーザーで試すには prompt=login を選んでください。',
                'If you are already logged in to Keycloak (SSO session exists), you return immediately without a login screen. To try another user, choose prompt=login.',
              )}
            </p>
          </div>
        )}
      </Step>

      {result && (
        <Step n={4} title={t('認可レスポンス: Keycloak が redirect_uri へ戻した', 'Authorization response: Keycloak redirected back to redirect_uri')} done={!result.params.error}>
          <p className="text-xs text-slate-600">
            <code className="font-mono">{result.url}</code>
          </p>
          <table className="w-full text-xs">
            <tbody>
              {Object.entries(result.params).map(([k, v]) => (
                <tr key={k} className="border-b border-slate-100 align-top">
                  <td className="w-32 py-1.5 pr-2 font-mono font-semibold">{k}</td>
                  <td className="py-1.5 pr-2 font-mono break-all">
                    {v}
                    {k === 'state' && <span className="ml-2 font-sans text-emerald-700">{t('✓ 送った state と一致', '✓ matches the state sent')}</span>}
                    {k === 'iss' &&
                      (v === config.issuer ? (
                        <span className="ml-2 font-sans text-emerald-700">{t('✓ 期待する issuer と一致', '✓ matches the expected issuer')}</span>
                      ) : (
                        <span className="ml-2 font-sans text-rose-700">{t('✗ issuer が違う', '✗ issuer mismatch')}</span>
                      ))}
                  </td>
                  <td className="w-[45%] py-1.5 text-slate-500">{CALLBACK_PARAM_INFO[k] && tr(CALLBACK_PARAM_INFO[k])}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {result.params.error && (
            <Callout kind="danger" title={t(`エラー: ${result.params.error}`, `Error: ${result.params.error}`)}>
              <p>{result.params.error_description}</p>
              {AUTH_ERRORS[result.params.error] && (
                <p>
                  {t('よくある原因: ', 'Common cause: ')}
                  {tr(AUTH_ERRORS[result.params.error])}
                </p>
              )}
            </Callout>
          )}
          <p className="text-xs text-slate-500">
            {t('クライアント: ', 'Client: ')}
            <code className="font-mono">{result.pending.clientId}</code> / scope: <code className="font-mono">{result.pending.scope}</code>
          </p>
        </Step>
      )}

      {result && !result.params.error && (
        <Step n={5} title={t('トークンリクエスト: 認可コードをトークンに交換する (バックチャネル)', 'Token request: exchange the authorization code for tokens (back channel)')} done={tokens.length > 0}>
          {CLIENTS[result.pending.clientId]?.type === 'confidential' && (
            <Field label={t('クライアント認証方式', 'Client authentication method')}>
              <Select
                value={authMethod}
                onChange={(v) => setAuthMethod(v as ClientAuthMethod)}
                options={[
                  { value: 'client_secret_basic', label: t('client_secret_basic (Authorization ヘッダー)', 'client_secret_basic (Authorization header)') },
                  { value: 'client_secret_post', label: t('client_secret_post (ボディに client_secret)', 'client_secret_post (client_secret in body)') },
                ]}
              />
            </Field>
          )}
          <HttpExchange
            spec={codeTokenSpec(result, authMethod)}
            sendLabel={t('トークンを取得', 'Get tokens')}
            onResponse={(entry, json) => {
              if (entry.response?.status !== 200) return;
              const saved = saveTokenResponse(json, { clientId: result.pending.clientId, via: 'authorization_code' });
              setTokens(saved);
              setTab('id_token');
            }}
          />
          <Callout kind="tip" title={t('試してみよう', 'Try it')}>
            {t(
              <ul>
                <li>成功したあと、もう一度「トークンを取得」を押す → 認可コードは 1 回しか使えないので <code>invalid_grant</code></li>
                <li>
                  <code>code_verifier</code> を 1 文字変えて送る → <code>invalid_grant</code> (PKCE の検証失敗)。コードを盗んだだけの攻撃者はトークンを取れない
                </li>
                <li>
                  <code>redirect_uri</code> を変えて送る → 認可リクエストと違うので <code>invalid_grant</code>
                </li>
                <li>ログインから 1 分以上待って送る → 認可コードの有効期限切れ</li>
              </ul>,
              <ul>
                <li>After success, press "Get tokens" again → an authorization code can be used only once, so <code>invalid_grant</code></li>
                <li>
                  Change one character of <code>code_verifier</code> and send → <code>invalid_grant</code> (PKCE verification fails). An attacker who only stole the code cannot get tokens
                </li>
                <li>
                  Change <code>redirect_uri</code> and send → differs from the authorization request, so <code>invalid_grant</code>
                </li>
                <li>Wait more than 1 minute after login and send → the authorization code has expired</li>
              </ul>,
            )}
          </Callout>
        </Step>
      )}

      {tokens.length > 0 && (
        <Step n={6} title={t('受け取ったトークン', 'Received tokens')} done>
          <div className="grid gap-2 text-xs md:grid-cols-2">
            {Object.entries(RESPONSE_INFO).map(([k, v]) => (
              <div key={k}>
                <code className="font-mono font-semibold">{k}</code>: {tr(v)}
              </div>
            ))}
          </div>
          {idPayload && (
            <div className="flex flex-wrap gap-2 text-xs">
              <Badge color={idPayload.nonce === result?.pending.nonce ? 'green' : 'red'}>
                {idPayload.nonce === result?.pending.nonce ? t('✓ ID トークンの nonce が送った値と一致', '✓ ID token nonce matches the value sent') : t('✗ nonce が一致しない', '✗ nonce does not match')}
              </Badge>
              <Badge color={idPayload.aud === result?.pending.clientId ? 'green' : 'red'}>
                {idPayload.aud === result?.pending.clientId ? t(`✓ ID トークンの aud = ${String(idPayload.aud)} (自分)`, `✓ ID token aud = ${String(idPayload.aud)} (this client)`) : `aud = ${String(idPayload.aud)}`}
              </Badge>
            </div>
          )}
          <div className="flex gap-1 border-b border-slate-200">
            {tokens.map((tok) => (
              <button
                key={tok.id}
                type="button"
                onClick={() => setTab(tok.kind as typeof tab)}
                className={`-mb-px border-b-2 px-3 py-1.5 text-sm ${shown?.id === tok.id ? 'border-indigo-600 font-semibold text-indigo-700' : 'border-transparent text-slate-500 hover:text-slate-800'}`}
              >
                {tr(KIND_LABEL[tok.kind])}
              </button>
            ))}
          </div>
          {shown && <JwtView raw={shown.raw} />}
          <Callout kind="keycloak" title={t('比べてみよう', 'Compare')}>
            {t(
              <ul>
                <li>ID トークンの aud は自分 (クライアント) だが、アクセストークンの aud は API (orders スコープを付けたなら orders-api)</li>
                <li>アクセストークンの realm_access / resource_access は、クライアントのロールスコープ設定で絞り込まれている (spa は staff / manager と orders スコープのロールだけ)</li>
                <li>リフレッシュトークンも JWT だが、Keycloak だけが読む前提のもの (typ: Refresh)</li>
              </ul>,
              <ul>
                <li>The ID token's aud is this client, but the access token's aud is the API (orders-api if you added the orders scope)</li>
                <li>The access token's realm_access / resource_access are narrowed by the client's role scope settings (spa gets only staff / manager and the orders scope roles)</li>
                <li>The refresh token is also a JWT, but it is meant to be read only by Keycloak (typ: Refresh)</li>
              </ul>,
            )}
          </Callout>
          <div className="flex flex-wrap gap-2 text-sm">
            <Link className="text-indigo-600 underline" to="/oidc/token-tools">
              {t('UserInfo / イントロスペクションを試す →', 'Try UserInfo / introspection →')}
            </Link>
            <Link className="text-indigo-600 underline" to="/oidc/refresh">
              {t('リフレッシュする →', 'Refresh →')}
            </Link>
            <Link className="text-indigo-600 underline" to="/sts/chain">
              {t('このトークンで orders-api を呼ぶ →', 'Call orders-api with this token →')}
            </Link>
            <Link className="text-indigo-600 underline" to="/sts/exchange">
              {t('トークン交換に使う →', 'Use for token exchange →')}
            </Link>
            <Link className="text-indigo-600 underline" to="/oidc/logout">
              {t('ログアウトする →', 'Log out →')}
            </Link>
          </div>
        </Step>
      )}

      {!result && (
        <p className="text-xs text-slate-500">
          {t(
            <>
              ステップ 4 以降は Keycloak から <code className="font-mono">{ep.callback}</code> に戻ってきたあとに表示されます。
            </>,
            <>
              Steps 4 and later appear after Keycloak redirects back to <code className="font-mono">{ep.callback}</code>.
            </>,
          )}
        </p>
      )}
    </Page>
  );
}
