import { useEffect, useState } from 'react';
import { ClaimDiff } from '../components/ClaimDiff';
import { HttpExchange } from '../components/HttpExchange';
import { QuickLogin } from '../components/QuickLogin';
import { TokenPicker, TokenSummary } from '../components/TokenPicker';
import { Badge, Button, Callout, Card, Field, inputClass, Page, Section, Select, Step } from '../components/ui';
import { adminApi } from '../lib/admin';
import { endpoints } from '../lib/config';
import { clientAuthRows, type ClientAuthMethod, type RequestSpec, type Row } from '../lib/http';
import { t, tr, type Text } from '../lib/i18n';
import { decodeJwt, fmtDuration } from '../lib/jwt';
import { CLIENTS, GRANT } from '../lib/realm';
import { Link } from '../lib/router';
import { saveTokenResponse, useWallet, wallet, type WalletToken } from '../lib/wallet';

const RETURN_TO = '/oidc/refresh';

type RealmSettings = {
  accessTokenLifespan: number;
  ssoSessionIdleTimeout: number;
  ssoSessionMaxLifespan: number;
  offlineSessionIdleTimeout: number;
  revokeRefreshToken: boolean;
  refreshTokenMaxReuse: number;
};

const REALM_DEFAULTS: Pick<RealmSettings, 'accessTokenLifespan' | 'revokeRefreshToken' | 'refreshTokenMaxReuse'> = {
  accessTokenLifespan: 300,
  revokeRefreshToken: false,
  refreshTokenMaxReuse: 0,
};

/** Keycloak の error_description → 何が起きたか */
const REFRESH_ERRORS: Record<string, Text> = {
  'Session not active': {
    ja: 'ユーザーセッション (またはこのクライアントのセッション) がもう存在しない。ログアウト、管理者によるセッション削除、リフレッシュトークンの失効 (revoke)、SSO Session Idle / Max の期限切れのどれか',
    en: 'The user session (or this client\'s session) no longer exists. One of: logout, session deleted by an admin, refresh token revoked, or SSO Session Idle / Max expired',
  },
  'Maximum allowed refresh token reuse exceeded': {
    ja: 'Revoke Refresh Token が ON で、すでに使ったリフレッシュトークン (Refresh Token Max Reuse の回数を超えたもの) をもう一度使った。Keycloak は「盗まれたトークンが使われた」とみなす',
    en: 'Revoke Refresh Token is ON and an already-used refresh token (beyond Refresh Token Max Reuse) was used again. Keycloak treats this as "a stolen token was used"',
  },
  "Session doesn't have required client": {
    ja: '再利用の検知でこのクライアントのセッションが破棄されたあと、正規の新しいリフレッシュトークンを使った。盗まれた側・正規の側の両方を止めるための動き (ユーザーは再ログインが必要)',
    en: 'The legitimate new refresh token was used after this client\'s session was discarded by reuse detection. This stops both the stolen and the legitimate side (the user must log in again)',
  },
  "Invalid refresh token. Token client and authorized client don't match": {
    ja: 'リフレッシュトークンは発行先のクライアント (azp) でしか使えない。別のクライアントとして送った',
    en: 'A refresh token can only be used by the client it was issued to (azp). It was sent as a different client',
  },
  'Offline user session not found': {
    ja: 'オフラインセッションが削除済み (ログアウトエンドポイントにオフライントークンを送った、など)',
    en: 'The offline session has been deleted (e.g. the offline token was sent to the logout endpoint)',
  },
  'Invalid refresh token': { ja: 'リフレッシュトークンとして解釈できない (改ざん・切り詰め・別レルムのもの)', en: 'Cannot be parsed as a refresh token (tampered, truncated, or from another realm)' },
  'Invalid client or Invalid client credentials': { ja: 'confidential クライアントの認証 (client_secret) がない・間違っている', en: 'Confidential client authentication (client_secret) is missing or wrong' },
};

function latestRefresh(tokens: WalletToken[]): WalletToken | undefined {
  return tokens.filter((tok) => tok.kind === 'refresh_token' && tok.via !== 'DPoP').at(-1);
}

export function Refresh() {
  const tokens = useWallet();
  const [rt, setRt] = useState(() => latestRefresh(wallet.all())?.raw ?? '');
  const [authMethod, setAuthMethod] = useState<ClientAuthMethod>('client_secret_basic');
  const [diff, setDiff] = useState<{ before?: Record<string, unknown>; after: Record<string, unknown>; newRefresh?: WalletToken } | null>(null);
  const [lastError, setLastError] = useState<{ status: number; error: string; description: string } | null>(null);

  useEffect(() => {
    if (!rt) {
      const found = latestRefresh(tokens);
      if (found) setRt(found.raw);
    }
  }, [tokens, rt]);

  const rtToken = wallet.findByRaw(rt);
  const rtPayload = decodeJwt(rt)?.payload;
  const clientId = rtToken?.clientId ?? (typeof rtPayload?.azp === 'string' ? rtPayload.azp : '');
  const client = CLIENTS[clientId];
  const ca = clientAuthRows(clientId, authMethod);
  const grantedScope = typeof rtPayload?.scope === 'string' ? rtPayload.scope.split(' ') : [];
  const downScope = ['openid', 'profile'].filter((s) => grantedScope.includes(s)).join(' ') || 'openid';

  const params: Row[] = [
    { key: 'grant_type', value: GRANT.refreshToken, hint: t('リフレッシュトークンで新しいアクセストークンをもらう', 'Get a new access token with the refresh token') },
    { key: 'refresh_token', value: rt, hint: t('ログイン時 (または前回のリフレッシュ) に受け取ったリフレッシュトークン', 'The refresh token received at login (or the previous refresh)') },
    {
      key: 'scope',
      value: downScope,
      enabled: false,
      hint: t(
        '省略すると元と同じスコープ。元のスコープの一部だけを指定すると絞り込める (例: orders を外すと aud=orders-api が消える)。元にないスコープを足しても無視される',
        'If omitted, the same scopes as before. Specifying a subset of the original scopes narrows them (e.g. removing orders drops aud=orders-api). Scopes not in the original are ignored',
      ),
    },
    ...ca.params,
  ];
  const spec: RequestSpec = {
    from: clientId || 'browser',
    to: 'keycloak',
    label: t(`リフレッシュ (${clientId || '?'})`, `Refresh (${clientId || '?'})`),
    method: 'POST',
    url: endpoints().token,
    headers: ca.headers,
    params,
  };

  function onSaved(json: Record<string, unknown> | undefined) {
    const before = rtToken ? wallet.all().find((tok) => tok.groupId === rtToken.groupId && tok.kind === 'access_token') : undefined;
    const saved = saveTokenResponse(json, { clientId, via: 'refresh_token', parentId: rtToken?.id });
    const access = saved.find((tok) => tok.kind === 'access_token');
    const after = decodeJwt(access?.raw)?.payload;
    if (!after) return;
    setDiff({ before: decodeJwt(before?.raw)?.payload, after, newRefresh: saved.find((tok) => tok.kind === 'refresh_token') });
  }

  const offlineTokens = tokens.filter((tok) => tok.kind === 'refresh_token' && decodeJwt(tok.raw)?.payload.typ === 'Offline');

  return (
    <Page
      title={t('リフレッシュトークン', 'Refresh Tokens')}
      lead={t(
        <>
          <p>
            アクセストークンは短命 (このレルムでは 300 秒) にしておき、切れたらクライアントが<strong>リフレッシュトークン</strong>をトークンエンドポイントに送って取り直します。
            ユーザーをもう一度ログイン画面に送らずに済み、しかも API に流れるトークンは短時間で使えなくなります。
          </p>
          <p>
            リフレッシュトークンは Keycloak の<strong>ユーザーセッション</strong>に結びついています。セッションが終わる (ログアウト・失効・タイムアウト) とリフレッシュもできなくなります。
          </p>
        </>,
        <>
          <p>
            Access tokens are kept short-lived (300 seconds in this realm); when one expires, the client sends its <strong>refresh token</strong> to the token endpoint to get a new one.
            The user does not have to be sent to the login screen again, and tokens flowing to APIs become unusable quickly.
          </p>
          <p>
            A refresh token is bound to a Keycloak <strong>user session</strong>. When the session ends (logout, revocation, timeout), refreshing stops working too.
          </p>
        </>,
      )}
    >
      <Step n={1} title={t('リフレッシュトークンを選ぶ', 'Choose a refresh token')} done={!!rt}>
        <TokenPicker
          label="refresh_token"
          value={rt}
          kinds={['refresh_token']}
          onChange={(raw) => {
            setRt(raw);
            setDiff(null);
            setLastError(null);
          }}
          hint={t('ウォレットのリフレッシュトークン。どのクライアントのものかで、送るクライアント認証が決まる', 'Refresh tokens in the wallet. Which client it belongs to determines the client authentication sent')}
        />
        {rt && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
            <span>{t('送るクライアント:', 'Sending client:')}</span>
            <code className="font-mono font-semibold">{clientId || t('(不明)', '(unknown)')}</code>
            {client && <Badge color={client.type === 'public' ? 'sky' : 'amber'}>{client.type}</Badge>}
            <span>{rtToken ? t('(ウォレットの取得元クライアント)', '(client that obtained it, from the wallet)') : t('(トークンの azp から推定)', '(inferred from the token\'s azp)')}</span>
          </div>
        )}
        {!latestRefresh(tokens) && (
          <Callout kind="info" title={t('通常のリフレッシュには DPoP 以外のトークンが必要です', 'For a regular refresh, get a token without DPoP')}>
            <QuickLogin flow="refresh-login" returnTo={RETURN_TO} clientId="spa" scope="openid orders" label={t('spa でログイン', 'Log in with spa')} onTokens={(saved) => setRt(saved.find((tok) => tok.kind === 'refresh_token')?.raw ?? '')} />
          </Callout>
        )}
      </Step>

      <Step n={2} title={clientId ? t(`${clientId} がトークンエンドポイントにリフレッシュを要求する`, `${clientId} requests a refresh at the token endpoint`) : t('クライアント がトークンエンドポイントにリフレッシュを要求する', 'The client requests a refresh at the token endpoint')} done={!!diff}>
        {client?.type === 'confidential' && (
          <Field label={t('クライアント認証', 'Client authentication')}>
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
        {client && (
          <p className="text-xs text-slate-600">
            {client.type === 'public'
              ? t('public クライアントは client_id だけを送ります。リフレッシュトークンを盗まれると誰でも使えてしまうため、ブラウザでは保管場所と寿命に注意が必要です。', 'A public client sends only its client_id. If the refresh token is stolen anyone can use it, so in the browser be careful about where it is stored and how long it lives.')
              : t('confidential クライアントはリフレッシュのたびにクライアント認証をします。リフレッシュトークンだけを盗んでも、client_secret がなければ使えません。', 'A confidential client authenticates on every refresh. Stealing only the refresh token is useless without the client_secret.')}
          </p>
        )}
        <HttpExchange
          spec={spec}
          sendLabel={t('リフレッシュする', 'Refresh')}
          disabled={!rt}
          onResponse={(entry, json) => {
            const status = entry.response?.status ?? 0;
            if (status === 200) {
              setLastError(null);
              onSaved(json);
              return;
            }
            setDiff(null);
            setLastError({ status, error: String(json?.error ?? ''), description: String(json?.error_description ?? '') });
          }}
        />
        {lastError && REFRESH_ERRORS[lastError.description] && (
          <Callout kind="danger" title={`${lastError.status} ${lastError.error}: ${lastError.description}`}>
            {tr(REFRESH_ERRORS[lastError.description])}
          </Callout>
        )}
        <Callout kind="tip" title={t('試してみよう', 'Try it')}>
          {t(
            <ul>
              <li>
                同じリフレッシュトークンでもう一度送る → このレルムの既定 (Revoke Refresh Token = OFF) では<strong>古いリフレッシュトークンも使える</strong>
              </li>
              <li>
                <code>scope</code> 行にチェックを入れて送る → 元のスコープの一部だけのトークンになる (orders を外せば aud から orders-api が消える)。元にない <code>groups</code> などを書いても、エラーにならず無視される
              </li>
              <li>
                下の「レルム設定」で Revoke Refresh Token を ON → 1 回リフレッシュ → 古いリフレッシュトークンで再送 → <code>400 invalid_grant</code> "Maximum allowed refresh token reuse exceeded"。
                続けて新しい方を使っても "Session doesn't have required client" (再利用を検知した時点でクライアントセッションごと破棄される)
              </li>
              <li>
                spa のリフレッシュトークンで <code>client_id</code> を別の public クライアント (例: <code>cli</code>) に書き換えて送る → "Invalid refresh token. Token client and authorized client don't match"
              </li>
              <li>
                <Link to="/oidc/logout">ログアウト</Link>してから送る → <code>400 invalid_grant</code> "Session not active"
              </li>
            </ul>,
            <ul>
              <li>
                Send the same refresh token again → with this realm's default (Revoke Refresh Token = OFF), <strong>the old refresh token still works</strong>
              </li>
              <li>
                Check the <code>scope</code> row and send → the token gets only a subset of the original scopes (remove orders and orders-api disappears from aud). Adding something not in the original, like <code>groups</code>, is silently ignored rather than an error
              </li>
              <li>
                Turn Revoke Refresh Token ON in "Realm settings" below → refresh once → resend the old refresh token → <code>400 invalid_grant</code> "Maximum allowed refresh token reuse exceeded".
                Using the new one afterwards also fails with "Session doesn't have required client" (the client session is discarded when reuse is detected)
              </li>
              <li>
                With a spa refresh token, change <code>client_id</code> to another public client (e.g. <code>cli</code>) and send → "Invalid refresh token. Token client and authorized client don't match"
              </li>
              <li>
                <Link to="/oidc/logout">Log out</Link> and then send → <code>400 invalid_grant</code> "Session not active"
              </li>
            </ul>,
          )}
        </Callout>
      </Step>

      {diff && (
        <Step n={3} title={t('リフレッシュ前後のアクセストークンを比べる', 'Compare access tokens before and after refresh')} done>
          {diff.newRefresh && (
            <div className="text-xs text-slate-600">
              {t('新しいリフレッシュトークン: ', 'New refresh token: ')}
              <TokenSummary raw={diff.newRefresh.raw} />
            </div>
          )}
          {diff.before ? (
            <ClaimDiff
              before={diff.before}
              after={diff.after}
              beforeLabel={t('前のアクセストークン (同じレスポンスで受け取ったもの)', 'Previous access token (received in the same response)')}
              afterLabel={t('新しいアクセストークン', 'New access token')}
              focus={['iat', 'exp', 'jti', 'sid', 'scope', 'aud', 'azp', 'sub', 'auth_time']}
            />
          ) : (
            <p className="text-xs text-slate-500">
              {t(
                'ウォレットに元のアクセストークンが見つからないため、差分は表示できません (貼り付けたリフレッシュトークンなど)。',
                'The original access token is not in the wallet, so the diff cannot be shown (e.g. a pasted refresh token).',
              )}
            </p>
          )}
          <Callout kind="keycloak" title={t('何が変わって、何が変わらないか', 'What changes and what does not')}>
            {t(
              <ul>
                <li>
                  <code>iat</code> / <code>exp</code> / <code>jti</code> は新しくなる (新しいトークンなので有効期限も延びる)
                </li>
                <li>
                  <code>sid</code> (ユーザーセッション ID) と <code>auth_time</code> (ログインした時刻) は同じ。再ログインではなく、同じセッションの続き
                </li>
                <li>
                  レスポンスには<strong>新しいリフレッシュトークン</strong>も入っている。クライアントは今後こちらを使う (Revoke Refresh Token = ON のときは必須)
                </li>
                <li>リフレッシュするたびに SSO Session Idle のタイマーがリセットされる。ただし SSO Session Max (このレルムでは 10 時間) を超えて延命はできない</li>
              </ul>,
              <ul>
                <li>
                  <code>iat</code> / <code>exp</code> / <code>jti</code> are new (it is a new token, so the expiry is extended too)
                </li>
                <li>
                  <code>sid</code> (user session ID) and <code>auth_time</code> (login time) stay the same. Not a re-login but a continuation of the same session
                </li>
                <li>
                  The response also contains a <strong>new refresh token</strong>. The client uses it from now on (mandatory when Revoke Refresh Token = ON)
                </li>
                <li>Each refresh resets the SSO Session Idle timer. But it cannot be extended beyond SSO Session Max (10 hours in this realm)</li>
              </ul>,
            )}
          </Callout>
          {diff.newRefresh && (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                small
                variant="secondary"
                onClick={() => {
                  setRt(diff.newRefresh!.raw);
                  setDiff(null);
                }}
              >
                {t('新しいリフレッシュトークンを選ぶ', 'Select the new refresh token')}
              </Button>
              <span className="text-xs text-slate-500">{t('古い方はそのまま選択中なので、再利用の実験にすぐ使えます。', 'The old one stays selected, so you can use it right away for the reuse experiment.')}</span>
            </div>
          )}
        </Step>
      )}

      <RealmSettingsPanel />

      <Section title={t('オフラインアクセス (offline_access)', 'Offline access (offline_access)')}>
        <Card>
          <div className="space-y-2 text-sm text-slate-700">
            {t(
              <>
                <p>
                  <code className="font-mono">offline_access</code> スコープを要求すると、リフレッシュトークンの代わりに<strong>オフライントークン</strong> (<code className="font-mono">typ: Offline</code>)
                  が発行されます。ユーザーがブラウザにいない間も、夜間バッチなどで長期間 API を呼び続けるためのものです。
                </p>
                <ul className="list-disc space-y-1 pl-5 text-xs">
                  <li>
                    通常のユーザーセッションとは別の<strong>オフラインセッション</strong>に結びつく。このレルムでは <code>refresh_expires_in</code> が 2592000 (Offline Session Idle = 30 日) になった
                  </li>
                  <li>ユーザーセッションを終わらせても (管理者の「ログアウト」で確認) オフライントークンでのリフレッシュは続けて成功する</li>
                  <li>
                    オフライントークンをログアウトエンドポイント (<code>POST /logout</code> に <code>refresh_token</code>) へ送るとオフラインセッションが消え、以後のリフレッシュは "Offline user session not found"
                  </li>
                  <li>
                    オフラインセッションは <Link to="/inspect/sessions">セッション</Link> 画面の offlineSessions に出る。Keycloak 管理コンソールでは Users → (ユーザー) → Sessions
                  </li>
                </ul>
              </>,
              <>
                <p>
                  Requesting the <code className="font-mono">offline_access</code> scope issues an <strong>offline token</strong> (<code className="font-mono">typ: Offline</code>) instead of a refresh token.
                  It is for calling APIs over long periods, e.g. nightly batches, while the user is not at the browser.
                </p>
                <ul className="list-disc space-y-1 pl-5 text-xs">
                  <li>
                    It is bound to an <strong>offline session</strong>, separate from the normal user session. In this realm <code>refresh_expires_in</code> became 2592000 (Offline Session Idle = 30 days)
                  </li>
                  <li>Even after the user session ends (check with the admin "Logout"), refreshing with the offline token keeps succeeding</li>
                  <li>
                    Sending the offline token to the logout endpoint (<code>refresh_token</code> to <code>POST /logout</code>) removes the offline session, and later refreshes fail with "Offline user session not found"
                  </li>
                  <li>
                    Offline sessions appear under offlineSessions on the <Link to="/inspect/sessions">Sessions</Link> page. In the Keycloak admin console: Users → (user) → Sessions
                  </li>
                </ul>
              </>,
            )}
            <QuickLogin
              flow="refresh-offline"
              returnTo={RETURN_TO}
              clientId="spa"
              scope="openid offline_access"
              label={t('spa でオフライントークンを取得', 'Get an offline token with spa')}
              onTokens={(saved) => {
                const off = saved.find((tok) => tok.kind === 'refresh_token');
                if (off) setRt(off.raw);
              }}
            />
            {offlineTokens.length > 0 && (
              <p className="text-xs text-emerald-700">
                {t(
                  `ウォレットにオフライントークンが ${offlineTokens.length} 個あります。上の Step 1 で選んでリフレッシュしてみてください。`,
                  `There are ${offlineTokens.length} offline token(s) in the wallet. Select one in Step 1 above and try refreshing.`,
                )}
              </p>
            )}
          </div>
        </Card>
      </Section>

      <Callout kind="info" title={t('関連ページ', 'Related pages')}>
        {t(
          <ul>
            <li>
              <Link to="/oidc/token-tools">失効 (revoke)</Link> でリフレッシュトークンを無効にすると、ここでのリフレッシュが "Session not active" になる
            </li>
            <li>
              <Link to="/oidc/logout">ログアウト</Link> / <Link to="/inspect/sessions">セッション</Link> でユーザーセッションを終わらせてから、ここに戻って試す
            </li>
            <li>
              <Link to="/inspect/events">Keycloak イベント</Link> に REFRESH_TOKEN / REFRESH_TOKEN_ERROR が記録される
            </li>
          </ul>,
          <ul>
            <li>
              If you invalidate the refresh token with <Link to="/oidc/token-tools">revoke</Link>, refreshing here returns "Session not active"
            </li>
            <li>
              End the user session via <Link to="/oidc/logout">Logout</Link> / <Link to="/inspect/sessions">Sessions</Link>, then come back here and try
            </li>
            <li>
              REFRESH_TOKEN / REFRESH_TOKEN_ERROR are recorded in <Link to="/inspect/events">Keycloak events</Link>
            </li>
          </ul>,
        )}
      </Callout>
    </Page>
  );
}

function RealmSettingsPanel() {
  const [current, setCurrent] = useState<RealmSettings | null>(null);
  const [draft, setDraft] = useState<RealmSettings | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    try {
      const s = await adminApi<RealmSettings>('realm-settings');
      setCurrent(s);
      setDraft(s);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function save(patch: Partial<RealmSettings>) {
    setBusy(true);
    try {
      const s = await adminApi<RealmSettings>('realm-settings', 'PUT', patch);
      setCurrent(s);
      setDraft(s);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const changed =
    current &&
    draft &&
    (current.revokeRefreshToken !== draft.revokeRefreshToken || current.refreshTokenMaxReuse !== draft.refreshTokenMaxReuse || current.accessTokenLifespan !== draft.accessTokenLifespan);
  const nonDefault =
    current &&
    (current.revokeRefreshToken !== REALM_DEFAULTS.revokeRefreshToken ||
      current.refreshTokenMaxReuse !== REALM_DEFAULTS.refreshTokenMaxReuse ||
      current.accessTokenLifespan !== REALM_DEFAULTS.accessTokenLifespan);

  return (
    <Section
      title={t('レルム設定 (リフレッシュトークンのローテーション)', 'Realm settings (refresh token rotation)')}
      aside={
        <Button small variant="ghost" onClick={() => void load()}>
          {t('再読み込み', 'Reload')}
        </Button>
      }
    >
      <Card>
        <div className="space-y-3">
          <p className="text-xs text-slate-600">
            {t(
              <>
                Keycloak 管理コンソールの Realm settings → Sessions / Tokens にある設定です。playground のバックエンドが Admin REST API で読み書きします (変更はトレースに記録されます)。
                <strong>レルム全体</strong>に効くので、実験が終わったら既定に戻してください。
              </>,
              <>
                These are the settings under Realm settings → Sessions / Tokens in the Keycloak admin console. The playground backend reads and writes them via the Admin REST API (changes are recorded in the trace).
                They affect the <strong>whole realm</strong>, so restore the defaults when you are done experimenting.
              </>,
            )}
          </p>
          {error && <Callout kind="danger">{error}</Callout>}
          {draft && current && (
            <>
              <div className="grid gap-3 md:grid-cols-3">
                <Field
                  label="Revoke Refresh Token"
                  hint={t(
                    'ON: リフレッシュトークンを使い捨てにする (ローテーション)。使用済みのものを再び使うとエラーになり、そのクライアントセッションも破棄される',
                    'ON: refresh tokens become single-use (rotation). Reusing a used one fails and that client session is discarded too',
                  )}
                >
                  <label className="flex items-center gap-2 pt-1 text-sm">
                    <input type="checkbox" checked={draft.revokeRefreshToken} onChange={(e) => setDraft({ ...draft, revokeRefreshToken: e.target.checked })} />
                    {draft.revokeRefreshToken ? 'ON' : t('OFF (既定)', 'OFF (default)')}
                  </label>
                </Field>
                <Field
                  label="Refresh Token Max Reuse"
                  hint={t(
                    'ON のとき、同じリフレッシュトークンを追加で何回まで使えるか。0 = 1 回だけ。1 にすると 2 回目までは成功し 3 回目で拒否された',
                    'When ON, how many additional times the same refresh token can be used. 0 = once only. With 1, the 2nd use succeeded and the 3rd was rejected',
                  )}
                >
                  <input
                    type="number"
                    min={0}
                    className={inputClass}
                    value={draft.refreshTokenMaxReuse}
                    disabled={!draft.revokeRefreshToken}
                    onChange={(e) => setDraft({ ...draft, refreshTokenMaxReuse: Number(e.target.value) })}
                  />
                </Field>
                <Field
                  label={t('Access Token Lifespan (秒)', 'Access Token Lifespan (seconds)')}
                  hint={t(
                    `アクセストークンの寿命 = レスポンスの expires_in。短くするとリフレッシュの必要性を体感できる (現在 ${fmtDuration(current.accessTokenLifespan)})`,
                    `Access token lifetime = expires_in in the response. Shorten it to feel the need for refresh (currently ${fmtDuration(current.accessTokenLifespan)})`,
                  )}
                >
                  <input type="number" min={10} className={inputClass} value={draft.accessTokenLifespan} onChange={(e) => setDraft({ ...draft, accessTokenLifespan: Number(e.target.value) })} />
                </Field>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  small
                  disabled={!changed || busy}
                  onClick={() =>
                    void save({ revokeRefreshToken: draft.revokeRefreshToken, refreshTokenMaxReuse: draft.refreshTokenMaxReuse, accessTokenLifespan: draft.accessTokenLifespan })
                  }
                >
                  {t('変更を保存', 'Save changes')}
                </Button>
                <Button small variant="secondary" disabled={!nonDefault || busy} onClick={() => void save(REALM_DEFAULTS)}>
                  {t('既定に戻す (OFF / 0 / 300 秒)', 'Restore defaults (OFF / 0 / 300 s)')}
                </Button>
                {nonDefault && <Badge color="amber">{t('既定から変更中', 'Changed from default')}</Badge>}
              </div>
              <div className="text-xs text-slate-500">
                {t('参考: ', 'Reference: ')}SSO Session Idle {fmtDuration(current.ssoSessionIdleTimeout)} {t('(= 通常の refresh_expires_in)', '(= normal refresh_expires_in)')} / SSO Session Max{' '}
                {fmtDuration(current.ssoSessionMaxLifespan)} / Offline Session Idle{' '}
                {fmtDuration(current.offlineSessionIdleTimeout)}
              </div>
            </>
          )}
          <Callout kind="keycloak" title={t('なぜローテーションするのか', 'Why rotate?')}>
            {t(
              <>
                リフレッシュトークンが盗まれても、正規のクライアントと攻撃者のどちらかが「使用済み」のトークンを出した時点で Keycloak が気づけます。
                Keycloak は再利用を検知するとそのクライアントセッションを破棄するので、攻撃者が手にした新しいトークンも使えなくなります (正規ユーザーは再ログイン)。
                OAuth 2.0 Security BCP は、public クライアントのリフレッシュトークンにはローテーションか送信者制約 (DPoP など) を求めています。
              </>,
              <>
                Even if a refresh token is stolen, Keycloak notices as soon as either the legitimate client or the attacker presents a "used" token.
                On detecting reuse, Keycloak discards that client session, so the new token the attacker obtained becomes unusable too (the legitimate user logs in again).
                The OAuth 2.0 Security BCP requires rotation or sender-constraining (e.g. DPoP) for refresh tokens of public clients.
              </>,
            )}
          </Callout>
        </div>
      </Card>
    </Section>
  );
}
