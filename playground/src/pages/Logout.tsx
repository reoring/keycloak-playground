import { useEffect, useState } from 'react';
import { JwtView } from '../components/JwtView';
import { openJwt } from '../components/JwtModal';
import { RowsEditor } from '../components/RowsEditor';
import { TokenPicker } from '../components/TokenPicker';
import { Badge, Button, Callout, Card, CopyButton, Page, Section, Step } from '../components/ui';
import { adminApi } from '../lib/admin';
import { endpoints } from '../lib/config';
import type { Row } from '../lib/http';
import { audOf, decodeJwt, fmtEpoch } from '../lib/jwt';
import { t } from '../lib/i18n';
import { Link } from '../lib/router';
import { simulated, simulator } from '../lib/simulation';
import { addTrace, useTrace } from '../lib/trace';
import { wallet } from '../lib/wallet';

type AdminSession = {
  id: string;
  username: string;
  ipAddress: string;
  start: number;
  lastAccess: number;
  clients: Record<string, string>;
};

type AdminUser = {
  id: string;
  username: string;
  sessions: AdminSession[];
  offlineSessions: AdminSession[];
};

const BACKCHANNEL_EVENT = 'http://schemas.openid.net/event/backchannel-logout';

function logoutRows(idToken: string): Row[] {
  const payload = decodeJwt(idToken)?.payload;
  const clientId = audOf(payload)[0] ?? (typeof payload?.azp === 'string' ? payload.azp : '');
  return [
    {
      key: 'id_token_hint',
      value: idToken,
      enabled: !!idToken,
      hint: t(
        'ログイン時に受け取った ID トークン。誰の・どのセッションのログアウトかを Keycloak に示す。あれば確認画面を省略できる',
        'The ID token received at login. Tells Keycloak whose session, and which one, to log out. With it the confirmation screen can be skipped',
      ),
    },
    {
      key: 'post_logout_redirect_uri',
      value: endpoints().loggedOut,
      hint: t(
        'ログアウト後に戻る先。クライアントの Valid post logout redirect URIs に登録済みのものだけ',
        "Where to return after logout. Only values registered in the client's Valid post logout redirect URIs",
      ),
    },
    {
      key: 'client_id',
      value: clientId,
      hint: t(
        'ログアウトを要求するクライアント (ID トークンの aud)。id_token_hint がないときに post_logout_redirect_uri を検証するのに使う',
        'The client requesting logout (the ID token aud). Used to validate post_logout_redirect_uri when there is no id_token_hint',
      ),
    },
    {
      key: 'state',
      value: crypto.randomUUID().replace(/-/g, ''),
      hint: t('post_logout_redirect_uri にそのまま返る値。自分が始めたログアウトかを照合する', 'Returned as-is to post_logout_redirect_uri. Verifies that you initiated the logout'),
    },
  ];
}

export function Logout() {
  const [idToken, setIdToken] = useState(
    () =>
      wallet
        .all()
        .filter((tok) => tok.kind === 'id_token')
        .at(-1)?.raw ?? '',
  );
  const [rows, setRows] = useState<Row[]>(() => logoutRows(idToken));
  const params = new URLSearchParams(rows.filter((r) => r.enabled !== false && r.key).map((r) => [r.key, r.value]));
  const url = `${endpoints().logout}?${params.toString()}`;
  const idPayload = decodeJwt(idToken)?.payload;

  async function go() {
    await addTrace({
      from: 'browser',
      to: 'keycloak',
      kind: 'redirect',
      label: t('RP-Initiated Logout (ブラウザを end_session エンドポイントへ)', 'RP-Initiated Logout (browser to the end_session endpoint)'),
      request: { method: 'GET', url, headers: {} },
    });
    if (simulated) await simulator.interact(url);
    else window.location.assign(url);
  }

  return (
    <Page
      title={t('ログアウト', 'Logout')}
      lead={t(
        <>
          <p>
            OIDC のログアウトは「アプリのクッキーを消す」だけでは終わりません。Keycloak 側の<strong>ユーザーセッション (SSO セッション)</strong>{' '}
            が残っていれば、次のログインは画面なしで通ってしまいます。 ここでは 3 つの方法を試します: ブラウザを Keycloak に送る <strong>RP-Initiated Logout</strong>、Keycloak からアプリへの{' '}
            <strong>バックチャネルログアウト</strong> 通知、 管理者による
            <strong>セッション削除</strong>です。
          </p>
        </>,
        <>
          <p>
            OIDC logout doesn't end at "delete the app's cookie". If the <strong>user session (SSO session)</strong> on the Keycloak side remains, the next login goes through without any screen. Here
            we try three methods: <strong>RP-Initiated Logout</strong>, which sends the browser to Keycloak; <strong>back-channel logout</strong> notifications from Keycloak to the app; and{' '}
            <strong>session deletion</strong> by an administrator.
          </p>
        </>,
      )}
    >
      <Step n={1} title={t('RP-Initiated Logout: ログアウト URL を組み立てる', 'RP-Initiated Logout: build the logout URL')}>
        <TokenPicker
          label={t('id_token_hint にする ID トークン', 'ID token to use as id_token_hint')}
          value={idToken}
          kinds={['id_token']}
          onChange={(raw) => {
            setIdToken(raw);
            setRows(logoutRows(raw));
          }}
          hint={t('openid スコープでログインしたときに受け取った ID トークン', 'The ID token received when logging in with the openid scope')}
        />
        {!idToken && (
          <Callout kind="info">
            {t(
              <>
                ウォレットに ID トークンがありません。
                <Link to="/oidc/auth-code">認可コードフロー</Link>で (web-app を選ぶとバックチャネルログアウトも試せます) ログインしてから戻ってください。 id_token_hint
                なしでも送れますが、その場合は確認画面が出ます。
              </>,
              <>
                No ID token in the wallet. Log in with the <Link to="/oidc/auth-code">authorization code flow</Link> (choose web-app to also try back-channel logout) and come back. You can send
                without id_token_hint, but then a confirmation screen appears.
              </>,
            )}
          </Callout>
        )}
        {idPayload && (
          <div className="flex flex-wrap gap-2 text-xs">
            <Badge color="sky">{String(idPayload.preferred_username ?? idPayload.sub)}</Badge>
            <Badge>sid: {String(idPayload.sid ?? t('(なし)', '(none)'))}</Badge>
            <span className="text-slate-500">{t('この sid のユーザーセッションが終了します', 'The user session with this sid will end')}</span>
          </div>
        )}
        <RowsEditor rows={rows} onChange={setRows} addLabel={t('+ パラメータを追加', '+ Add parameter')} />
        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-600">
            <span>{t('ログアウト URL (ブラウザがこの URL を開く)', 'Logout URL (the browser opens this URL)')}</span>
            <CopyButton text={url} />
          </div>
          <div className="rounded-md bg-slate-100 p-2 font-mono text-[11px] break-all text-slate-700">{url}</div>
          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={() => void go()}>{t('Keycloak でログアウトする →', 'Log out at Keycloak →')}</Button>
            <Button small variant="ghost" onClick={() => setRows(logoutRows(idToken))}>
              {t('パラメータを初期値に戻す', 'Reset parameters')}
            </Button>
          </div>
        </div>
        <Callout kind="keycloak" title={t('Keycloak の動き (このサーバーで確認したもの)', 'Keycloak behavior (verified on this server)')}>
          <ul>
            <li>
              {t(
                <>
                  <code>id_token_hint</code> あり → 確認なしでログアウトし、
                  <code>post_logout_redirect_uri?state=…</code> に 302 で戻る
                </>,
                <>
                  With <code>id_token_hint</code> → logs out without confirmation and returns with a 302 to <code>post_logout_redirect_uri?state=…</code>
                </>,
              )}
            </li>
            <li>
              {t(
                <>
                  <code>id_token_hint</code> なし (<code>client_id</code> あり) でブラウザに SSO セッションがある → 「ログアウトしますか？」の
                  <strong>確認画面</strong>が出る。 誰かが仕込んだリンクで勝手にログアウトさせられないようにするため
                </>,
                <>
                  No <code>id_token_hint</code> (with <code>client_id</code>) and the browser has an SSO session → a "Do you want to log out?" <strong>confirmation screen</strong> appears. This
                  prevents being logged out by a link someone planted
                </>,
              )}
            </li>
            <li>
              {t(
                <>
                  <code>id_token_hint</code> も <code>client_id</code> もなく <code>post_logout_redirect_uri</code> だけ → エラー画面「不足しているパラメーター: id_token_hint」
                </>,
                <>
                  Neither <code>id_token_hint</code> nor <code>client_id</code>, only <code>post_logout_redirect_uri</code> → error screen "Missing parameters: id_token_hint"
                </>,
              )}
            </li>
            <li>
              {t(
                '登録されていない post_logout_redirect_uri → エラー画面「無効なリダイレクトURIです」(イベントは LOGOUT_ERROR / invalid_redirect_uri)',
                'Unregistered post_logout_redirect_uri → error screen "Invalid redirect uri" (event LOGOUT_ERROR / invalid_redirect_uri)',
              )}
            </li>
            <li>
              {t(
                <>
                  終わるのは<strong>ユーザーセッション全体</strong>
                  。同じブラウザで spa にも web-app にもログインしていれば、両方のクライアントセッションが一緒に終わる (シングルログアウト)
                </>,
                <>
                  What ends is the <strong>entire user session</strong>. If you are logged in to both spa and web-app in the same browser, both client sessions end together (single logout)
                </>,
              )}
            </li>
          </ul>
        </Callout>
        <Callout kind="tip" title={t('試してみよう', 'Try it')}>
          <ul>
            <li>
              {t(
                <>
                  <code>id_token_hint</code> のチェックを外して送る → Keycloak の確認画面が出る
                </>,
                <>
                  Uncheck <code>id_token_hint</code> and send → Keycloak's confirmation screen appears
                </>,
              )}
            </li>
            <li>
              {t(
                <>
                  <code>post_logout_redirect_uri</code> を <code>https://evil.example/</code> にする → 無効なリダイレクト URI のエラー画面
                </>,
                <>
                  Set <code>post_logout_redirect_uri</code> to <code>https://evil.example/</code> → invalid redirect URI error screen
                </>,
              )}
            </li>
            <li>
              {t(
                <>
                  戻ってきたページで <code>state</code> が送った値と同じか確かめる
                </>,
                <>
                  On the page you return to, check that <code>state</code> matches the value you sent
                </>,
              )}
            </li>
          </ul>
        </Callout>
      </Step>

      <BackchannelSection />

      <AdminLogoutSection />

      <Callout kind="tip" title={t('ログアウト後に確かめること', 'What to check after logout')}>
        <ul>
          <li>
            {t(
              <>
                <Link to="/oidc/refresh">リフレッシュ</Link> → <code>400 invalid_grant</code> "Session not active"
              </>,
              <>
                <Link to="/oidc/refresh">Refresh</Link> → <code>400 invalid_grant</code> "Session not active"
              </>,
            )}
          </li>
          <li>
            {t(
              <>
                <Link to="/oidc/token-tools">イントロスペクション</Link> → active: false。UserInfo → 401 (user_session_not_found)
              </>,
              <>
                <Link to="/oidc/token-tools">Introspection</Link> → active: false. UserInfo → 401 (user_session_not_found)
              </>,
            )}
          </li>
          <li>
            {t(
              <>
                <Link to="/sts/chain">マイクロサービス連鎖</Link> の検証方式 local → アクセストークンは exp まで受け付けられてしまう。introspect → 拒否される
              </>,
              <>
                <Link to="/sts/chain">Microservice chain</Link> with validation mode local → the access token is still accepted until exp. introspect → rejected
              </>,
            )}
          </li>
          <li>
            {t(
              <>
                <Link to="/inspect/sessions">セッション</Link> からユーザーセッションが消えている。オフラインセッション (offline_access) は残る
              </>,
              <>
                The user session is gone from <Link to="/inspect/sessions">Sessions</Link>. Offline sessions (offline_access) remain
              </>,
            )}
          </li>
        </ul>
      </Callout>
    </Page>
  );
}

function BackchannelSection() {
  const trace = useTrace();
  const notices = trace
    .filter((e) => e.kind === 'incoming' && e.to === 'web-app')
    .slice(-3)
    .reverse();
  return (
    <Section title={t('バックチャネルログアウト (Keycloak → アプリ)', 'Back-channel logout (Keycloak → app)')}>
      <Card>
        <div className="space-y-3 text-sm text-slate-700">
          <p>
            {t(
              <>
                ユーザーセッションが終わると、Keycloak はそのセッションに参加していたクライアントのうち <strong>Backchannel logout URL</strong> を設定しているものへ、サーバー間で直接
                <code className="font-mono"> logout_token</code> (署名付き JWT) を POST します。ブラウザを経由しないので、アプリのタブが閉じていても届きます。 アプリは logout_token の署名を検証し、
                <code className="font-mono">sid</code> (または sub) に対応する自分のセッションを破棄します。
              </>,
              <>
                When a user session ends, Keycloak POSTs a <code className="font-mono">logout_token</code> (signed JWT) server-to-server directly to every client in that session that has a{' '}
                <strong>Backchannel logout URL</strong> configured. It does not go through the browser, so it arrives even if the app's tab is closed. The app verifies the logout_token signature and
                destroys its own session matching the <code className="font-mono">sid</code> (or sub).
              </>,
            )}
          </p>
          <ul className="list-disc space-y-1 pl-5 text-xs">
            <li>
              {t(
                <>
                  web-app の Backchannel logout URL: <code>http://playground:3000/backchannel-logout</code> (Backchannel logout session required = ON なので logout_token に sid が入る)
                </>,
                <>
                  web-app's Backchannel logout URL: <code>http://playground:3000/backchannel-logout</code> (Backchannel logout session required = ON, so the logout_token includes sid)
                </>,
              )}
            </li>
            <li>
              {t(
                <>
                  logout_token には <code>events</code> クレーム (<code>{`{"${BACKCHANNEL_EVENT}": {}}`}</code>) が入り、ID トークンと取り違えられないようになっている
                </>,
                <>
                  The logout_token carries an <code>events</code> claim (<code>{`{"${BACKCHANNEL_EVENT}": {}}`}</code>) so it cannot be mistaken for an ID token
                </>,
              )}
            </li>
            <li>
              {simulated ? t('模擬版では web-app への通知もこのタブ内で処理します。', 'The simulator processes the web-app notification inside this tab.') : t(
                <>
                  Keycloak (コンテナ) から <code>playground</code> というホスト名で届くため、playground を <strong>docker compose で動かしているときだけ</strong>
                  受信できる
                </>,
                <>
                  It arrives from Keycloak (a container) at the hostname <code>playground</code>, so it can be received <strong>only when the playground runs under docker compose</strong>
                </>,
              )}
            </li>
          </ul>
          <Callout kind="info" title={t('手順', 'Steps')}>
            <ol className="list-decimal pl-5">
              <li>
                {t(
                  <>
                    <Link to="/oidc/auth-code">認可コードフロー</Link>で <strong>web-app</strong> を選んでログインする
                  </>,
                  <>
                    Log in with the <Link to="/oidc/auth-code">authorization code flow</Link>, choosing <strong>web-app</strong>
                  </>,
                )}
              </li>
              <li>{t('上の RP-Initiated Logout、または下のセッション削除でログアウトする', 'Log out with RP-Initiated Logout above, or session deletion below')}</li>
              <li>{t('HTTP トレースと、ここに「バックチャネルログアウト通知」が現れる', 'A "back-channel logout notification" appears in the HTTP trace and here')}</li>
            </ol>
          </Callout>
          {notices.length === 0 ? (
            <p className="text-xs text-slate-500">{t('まだバックチャネルログアウト通知は届いていません。', 'No back-channel logout notification has arrived yet.')}</p>
          ) : (
            notices.map((n) => {
              const raw = new URLSearchParams(n.request?.body ?? '').get('logout_token') ?? '';
              const p = decodeJwt(raw)?.payload;
              return (
                <div key={n.id} className="space-y-2 rounded-md border border-slate-200 p-3">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <Badge color="violet">{t('受信', 'Received')}</Badge>
                    <span className="font-semibold">{n.label}</span>
                    <span className="text-slate-500">
                      {new Date(n.ts).toLocaleString(t('ja-JP', 'en-US'), {
                        hour12: false,
                      })}
                    </span>
                    {raw && (
                      <button type="button" className="text-indigo-600 underline" onClick={() => openJwt(raw)}>
                        {t('logout_token の中身を見る', 'View logout_token contents')}
                      </button>
                    )}
                  </div>
                  {p ? (
                    <>
                      <div className="flex flex-wrap gap-2 text-xs">
                        <Badge>typ: {String(p.typ ?? t('(なし)', '(none)'))}</Badge>
                        <Badge color="amber">aud: {audOf(p).join(', ')}</Badge>
                        <Badge color="sky">sid: {String(p.sid ?? t('(なし)', '(none)'))}</Badge>
                        <Badge color={p.events && typeof p.events === 'object' && BACKCHANNEL_EVENT in p.events ? 'green' : 'red'}>
                          events: {p.events ? Object.keys(p.events as object).join(', ') : t('(なし)', '(none)')}
                        </Badge>
                      </div>
                      <details className="text-xs">
                        <summary className="cursor-pointer font-semibold text-slate-600">{t('logout_token をデコード', 'Decode logout_token')}</summary>
                        <div className="mt-2">
                          <JwtView raw={raw} />
                        </div>
                      </details>
                    </>
                  ) : (
                    <p className="text-xs text-slate-500">{t('リクエストボディから logout_token を読み取れませんでした。', 'Could not read logout_token from the request body.')}</p>
                  )}
                </div>
              );
            })
          )}
        </div>
      </Card>
    </Section>
  );
}

function AdminLogoutSection() {
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function load() {
    try {
      const data = await adminApi<{ users: AdminUser[] }>('sessions');
      setUsers(data.users);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function act(method: 'POST' | 'DELETE', path: string) {
    setBusy(true);
    try {
      await adminApi(path, method);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      await load();
    }
  }

  const withSessions = (users ?? []).filter((u) => u.sessions.length > 0 || u.offlineSessions.length > 0);

  return (
    <Section
      title={t('管理者によるログアウト', 'Logout by an administrator')}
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
              'Keycloak 管理コンソールの Sessions 画面 (または Users → ユーザー → Sessions) と同じ操作を Admin REST API で行います。ユーザーのブラウザを経由しないので、端末の紛失やアカウント停止のときに使います。web-app のクライアントセッションがあれば、ここでもバックチャネルログアウトが送られます。',
              "Performs the same operations as the admin console's Sessions screen (or Users → user → Sessions) via the Admin REST API. It doesn't go through the user's browser, so it is used for lost devices or account suspension. If there is a web-app client session, a back-channel logout is sent here too.",
            )}
          </p>
          {error && <Callout kind="danger">{error}</Callout>}
          {users && withSessions.length === 0 && <p className="text-xs text-slate-500">{t('いまアクティブなユーザーセッションはありません。', 'There are no active user sessions right now.')}</p>}
          {withSessions.map((u) => (
            <div key={u.id} className="space-y-2 rounded-md border border-slate-200 p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-sm font-semibold">{u.username}</span>
                <Badge color="sky">{t(`セッション ${u.sessions.length}`, `Sessions ${u.sessions.length}`)}</Badge>
                {u.offlineSessions.length > 0 && <Badge color="violet">{t(`オフライン ${u.offlineSessions.length}`, `Offline ${u.offlineSessions.length}`)}</Badge>}
                <div className="flex-1" />
                <Button small variant="danger" disabled={busy || u.sessions.length === 0} onClick={() => void act('POST', `users/${encodeURIComponent(u.username)}/logout`)}>
                  {t(`${u.username} の全セッションをログアウト`, `Log out all sessions of ${u.username}`)}
                </Button>
              </div>
              {u.sessions.length > 0 && (
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-left text-slate-500">
                      <th className="py-1 pr-2 font-medium">{t('セッション ID (= sid)', 'Session ID (= sid)')}</th>
                      <th className="py-1 pr-2 font-medium">{t('開始', 'Started')}</th>
                      <th className="py-1 pr-2 font-medium">{t('最終アクセス', 'Last access')}</th>
                      <th className="py-1 pr-2 font-medium">{t('クライアント', 'Clients')}</th>
                      <th className="py-1 font-medium" />
                    </tr>
                  </thead>
                  <tbody>
                    {u.sessions.map((s) => (
                      <tr key={s.id} className="border-b border-slate-100 align-top">
                        <td className="py-1 pr-2 font-mono break-all">{s.id}</td>
                        <td className="py-1 pr-2 whitespace-nowrap">{fmtEpoch(s.start / 1000)}</td>
                        <td className="py-1 pr-2 whitespace-nowrap">{fmtEpoch(s.lastAccess / 1000)}</td>
                        <td className="py-1 pr-2">
                          <div className="flex flex-wrap gap-1">
                            {Object.values(s.clients).map((c) => (
                              <Badge key={c} color={c === 'web-app' ? 'amber' : 'slate'}>
                                {c}
                              </Badge>
                            ))}
                          </div>
                        </td>
                        <td className="py-1 text-right">
                          <Button small variant="secondary" disabled={busy} onClick={() => void act('DELETE', `sessions/${encodeURIComponent(s.id)}`)}>
                            {t('削除', 'Delete')}
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          ))}
          <Callout kind="keycloak">
            <ul>
              <li>
                {t(
                  '「削除」は 1 つのユーザーセッション (sid) だけを終わらせる。「全セッションをログアウト」はそのユーザーの全ブラウザ・全端末のセッションを終わらせる',
                  '"Delete" ends only one user session (sid). "Log out all sessions" ends the user\'s sessions in every browser and on every device',
                )}
              </li>
              <li>
                {t(
                  'どちらもオフラインセッション (offline_access) には影響しない。ユーザーの全セッションをログアウトしても、オフライントークンでのリフレッシュは成功し続けた',
                  "Neither affects offline sessions (offline_access). Even after logging out all of the user's sessions, refreshing with an offline token kept succeeding",
                )}
              </li>
              <li>
                {t(
                  <>
                    操作は Admin REST API 呼び出しとして HTTP トレースに残り、Keycloak の <Link to="/inspect/events">管理イベント</Link> にも記録される
                  </>,
                  <>
                    Operations remain in the HTTP trace as Admin REST API calls and are also recorded in Keycloak's <Link to="/inspect/events">admin events</Link>
                  </>,
                )}
              </li>
            </ul>
          </Callout>
        </div>
      </Card>
    </Section>
  );
}
