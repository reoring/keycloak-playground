import { useEffect, useState } from 'react';
import { openJwt } from '../components/JwtModal';
import { Badge, Button, Callout, Card, Page, Section, useNow } from '../components/ui';
import { adminApi } from '../lib/admin';
import { adminConsoleUrl } from '../lib/config';
import { decodeJwt, fmtDuration } from '../lib/jwt';
import { Link } from '../lib/router';
import { getLang, t, tr } from '../lib/i18n';
import { KIND_LABEL, tokenLabel, useWallet, VIA_LABEL, type WalletToken } from '../lib/wallet';

type SessionRep = {
  id: string;
  username: string;
  userId: string;
  ipAddress: string;
  start: number;
  lastAccess: number;
  rememberMe?: boolean;
  clients: Record<string, string>;
  transientUser?: boolean;
};

type ConsentRep = {
  clientId: string;
  grantedClientScopes?: string[];
  additionalGrants?: Array<{ client?: string; key: string }>;
  createdDate?: number;
  lastUpdatedDate?: number;
};

type UserSessions = { id: string; username: string; sessions: SessionRep[]; offlineSessions: SessionRep[]; consents: ConsentRep[] };

function SessionCard({
  s,
  offline,
  now,
  tokens,
  onLogout,
}: {
  s: SessionRep;
  offline?: boolean;
  now: number;
  tokens: WalletToken[];
  onLogout?: () => void;
}) {
  const clients = Object.values(s.clients);
  return (
    <div className={`space-y-2 rounded-md border p-3 text-xs ${offline ? 'border-violet-200 bg-violet-50/40' : 'border-slate-200 bg-white'}`}>
      <div className="flex flex-wrap items-center gap-2">
        <Badge color={offline ? 'violet' : 'green'}>{offline ? t('オフラインセッション', 'Offline session') : t('ユーザーセッション (SSO)', 'User session (SSO)')}</Badge>
        <span className="font-mono font-semibold" title={t('トークンの sid / 認可レスポンスの session_state と同じ値', "Same value as the token's sid / the authorization response's session_state")}>
          {s.id}
        </span>
        {s.rememberMe && <Badge color="amber">rememberMe</Badge>}
        <span className="flex-1" />
        {onLogout && (
          <Button small variant="danger" onClick={onLogout}>
            {t('このセッションをログアウト', 'Log out this session')}
          </Button>
        )}
      </div>
      <div className="grid gap-x-4 gap-y-1 text-slate-600 sm:grid-cols-3">
        <span>{t('開始: ', 'Started: ')}{new Date(s.start).toLocaleString(getLang() === 'ja' ? 'ja-JP' : 'en-US', { hour12: false })}</span>
        <span>{t(`最終アクセス: ${fmtDuration((now - s.lastAccess) / 1000)}前`, `Last access: ${fmtDuration((now - s.lastAccess) / 1000)} ago`)}</span>
        <span>IP: {s.ipAddress}</span>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-slate-500">{t('クライアントセッション:', 'Client sessions:')}</span>
        {clients.length ? clients.map((c) => <Badge key={c} color="indigo">{c}</Badge>) : <span className="text-slate-400">{t('(なし)', '(none)')}</span>}
      </div>
      {tokens.length > 0 && (
        <div className="space-y-1 border-t border-slate-100 pt-2">
          <div className="text-slate-500">{t('ウォレット内でこのセッション (sid) に紐づくトークン:', 'Tokens in the wallet bound to this session (sid):')}</div>
          <div className="flex flex-wrap gap-1.5">
            {tokens.map((tok) => (
              <button key={tok.id} type="button" onClick={() => openJwt(tok.raw)} className="rounded border border-slate-200 px-1.5 py-0.5 hover:border-indigo-400" title={tokenLabel(tok)}>
                {tr(KIND_LABEL[tok.kind])} · {tok.clientId} · {VIA_LABEL[tok.via] ? tr(VIA_LABEL[tok.via]) : tok.via}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export function Sessions() {
  const [data, setData] = useState<UserSessions[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [auto, setAuto] = useState(true);
  const now = useNow();
  const wallet = useWallet();

  async function load() {
    try {
      const res = await adminApi<{ users: UserSessions[] }>('sessions');
      setData(res.users);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  useEffect(() => {
    void load();
  }, []);

  useEffect(() => {
    if (!auto) return;
    const t = setInterval(() => void load(), 5000);
    return () => clearInterval(t);
  }, [auto]);

  async function act(label: string, path: string, method: 'POST' | 'DELETE') {
    try {
      await adminApi(path, method);
      setMessage(t(`${label}: 完了`, `${label}: done`));
    } catch (e) {
      setMessage(t(`${label}: 失敗 — ${e instanceof Error ? e.message : String(e)}`, `${label}: failed — ${e instanceof Error ? e.message : String(e)}`));
    }
    await load();
  }

  const tokensBySid = new Map<string, WalletToken[]>();
  for (const t of wallet) {
    const sid = decodeJwt(t.raw)?.payload.sid;
    if (typeof sid === 'string') tokensBySid.set(sid, [...(tokensBySid.get(sid) ?? []), t]);
  }

  return (
    <Page
      title={t('セッション', 'Sessions')}
      lead={
        t(
        <>
          <p>
            ブラウザで Keycloak にログインすると、Keycloak 側に<strong>ユーザーセッション (SSO セッション)</strong>ができます。その中に、ログインしたクライアントごとの<strong>クライアントセッション</strong>がぶら下がります。
            2 つ目のクライアントでログイン画面が出ないのは、同じユーザーセッションに新しいクライアントセッションを足しているからです (SSO)。
          </p>
          <p>
            トークンの <code>sid</code> クレームはユーザーセッション ID です。リフレッシュトークンはこのセッションが生きている間だけ使え、セッションが消える (ログアウト / SSO Session Idle 1800 秒 / Max 36000 秒) と <code>invalid_grant</code> "Session not active" になります。
          </p>
        </>,
        <>
          <p>
            When you log in to Keycloak in the browser, a <strong>user session (SSO session)</strong> is created on the Keycloak side. Under it hang <strong>client sessions</strong>, one per client you logged in to.
            The second client shows no login screen because a new client session is added to the same user session (SSO).
          </p>
          <p>
            A token's <code>sid</code> claim is the user session ID. Refresh tokens work only while this session is alive; once the session is gone (logout / SSO Session Idle 1800 s / Max 36000 s) you get <code>invalid_grant</code> "Session not active".
          </p>
        </>,
        )
      }
    >
      <div className="flex flex-wrap items-center gap-3">
        <Button small variant="secondary" onClick={() => void load()}>
          {t('更新', 'Refresh')}
        </Button>
        <label className="flex items-center gap-1 text-xs">
          <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> {t('5 秒ごとに自動更新', 'Auto-refresh every 5 seconds')}
        </label>
        {message && <span className="text-xs text-slate-600">{message}</span>}
      </div>
      {error && <Callout kind="danger">{t('セッションを取得できません: ', 'Could not fetch sessions: ')}{error}</Callout>}

      {data?.map((u) => (
        <Section
          key={u.id}
          title={
            <span className="flex items-center gap-2">
              {u.username}
              <Badge color={u.sessions.length ? 'green' : 'slate'}>{t('オンライン', 'Online')} {u.sessions.length}</Badge>
              {u.offlineSessions.length > 0 && <Badge color="violet">{t('オフライン', 'Offline')} {u.offlineSessions.length}</Badge>}
            </span>
          }
          aside={
            <Button small variant="danger" disabled={!u.sessions.length} onClick={() => void act(t(`${u.username} の全セッションをログアウト`, `Log out all sessions of ${u.username}`), `users/${encodeURIComponent(u.username)}/logout`, 'POST')}>
              {t('全セッションをログアウト', 'Log out all sessions')}
            </Button>
          }
        >
          <Card className="space-y-3">
            {u.sessions.length === 0 && u.offlineSessions.length === 0 && u.consents.length === 0 && <p className="text-xs text-slate-500">{t('セッションはありません。', 'No sessions.')}</p>}
            {u.sessions.map((s) => (
              <SessionCard
                key={s.id}
                s={s}
                now={now}
                tokens={tokensBySid.get(s.id) ?? []}
                onLogout={() => void act(t(`セッション ${s.id.slice(0, 8)}… をログアウト`, `Log out session ${s.id.slice(0, 8)}…`), `sessions/${encodeURIComponent(s.id)}`, 'DELETE')}
              />
            ))}
            {u.offlineSessions.map((s) => (
              <SessionCard key={`off-${s.id}`} s={s} offline now={now} tokens={tokensBySid.get(s.id) ?? []} />
            ))}
            {u.consents.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-xs font-semibold text-slate-600">{t('同意 (consent) / オフライントークンの付与', 'Consents / offline token grants')}</div>
                {u.consents.map((c) => (
                  <div key={c.clientId} className="flex flex-wrap items-center gap-2 rounded-md border border-slate-200 p-2 text-xs">
                    <span className="font-mono font-semibold">{c.clientId}</span>
                    {(c.grantedClientScopes ?? []).map((s) => (
                      <Badge key={s} color="sky">
                        {s}
                      </Badge>
                    ))}
                    {(c.additionalGrants ?? []).map((g) => (
                      <Badge key={g.key} color="violet">
                        {g.key}
                      </Badge>
                    ))}
                    <span className="flex-1" />
                    <Button small variant="secondary" onClick={() => void act(t(`${u.username} の ${c.clientId} への同意を取り消し`, `Revoke ${u.username}'s consent to ${c.clientId}`), `users/${encodeURIComponent(u.username)}/consents/${encodeURIComponent(c.clientId)}`, 'DELETE')}>
                      {t('同意を取り消す', 'Revoke consent')}
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </Section>
      ))}

      <Callout kind="info" title={t('セッションができる場合・できない場合', 'When a session is (and is not) created')}>
        {t(
        <>
        <ul>
          <li>
            <strong>認可コード / デバイスフロー / パスワードグラント</strong> — ユーザーセッション + そのクライアントのクライアントセッションができる
          </li>
          <li>
            <strong>トークン交換</strong> — 新しいユーザーセッションは作らない。refresh_token を要求した交換 (orders-api は「同じセッション」設定) では、元のユーザーセッションに orders-api のクライアントセッションが追加される。アクセストークンだけの交換では何も残らない
          </li>
          <li>
            <strong>クライアントクレデンシャル / 委任の交換</strong> — 一時的 (transient) なセッションで、ここには現れない。委任で作ったトークンには <code>sid</code> がない
          </li>
          <li>
            <strong>オフラインセッション</strong> (<code>offline_access</code> スコープ) — ユーザーセッションとは別に保存され、ログアウトしても残る (Offline Session Idle 30 日)。同意一覧に <code>Offline Token</code> の付与として現れ、「同意を取り消す」でオフラインセッションごと消える
          </li>
        </ul>
        </>,
        <>
        <ul>
          <li>
            <strong>Authorization code / device flow / password grant</strong> — a user session plus a client session for that client are created
          </li>
          <li>
            <strong>Token exchange</strong> — no new user session is created. An exchange that requests a refresh_token (orders-api is configured for "same session") adds an orders-api client session to the original user session. An access-token-only exchange leaves nothing behind
          </li>
          <li>
            <strong>Client credentials / delegation exchange</strong> — a transient session that does not appear here. Tokens made by delegation have no <code>sid</code>
          </li>
          <li>
            <strong>Offline session</strong> (<code>offline_access</code> scope) — stored separately from the user session and survives logout (Offline Session Idle 30 days). It appears in the consent list as an <code>Offline Token</code> grant, and "Revoke consent" removes it together with the offline session
          </li>
        </ul>
        </>,
        )}
      </Callout>

      <Callout kind="tip" title={t('試してみよう', 'Try it')}>
        {t(
        <>
        <ul>
          <li>
            <Link to="/oidc/auth-code">spa でログイン</Link>してから web-app でもログイン (prompt なし) → ログイン画面が出ず、同じセッションのクライアントセッションに web-app が増える
          </li>
          <li>
            ログイン後に「このセッションをログアウト」→ <Link to="/oidc/refresh">リフレッシュ</Link>すると 400 <code>invalid_grant</code> "Session not active"。web-app のクライアントセッションがあれば、Keycloak が web-app のバックチャネルログアウト URL に <code>logout_token</code> を POST する (compose で動かしているときだけ。HTTP トレースに「バックチャネルログアウト通知」が出る)
          </li>
          <li>
            <Link to="/oauth/password">パスワードグラント</Link>などで <code>offline_access</code> を付けてトークンを取る → オフラインセッションが現れる。「全セッションをログアウト」してもオフラインセッションは残り、そのリフレッシュトークンでまだリフレッシュできる。「同意を取り消す」と消える
          </li>
          <li>
            <Link to="/sts/exchange">トークン交換</Link>で refresh_token を要求する → ユーザー数・セッション数は増えず、元セッションのクライアントセッションに orders-api が加わる
          </li>
          <li>
            agent-chat (同意必須) でログインし同意する → 同意一覧に agent-chat と許可したスコープが出る。取り消すと次回のログインで再び同意画面が出る
          </li>
        </ul>
        </>,
        <>
        <ul>
          <li>
            <Link to="/oidc/auth-code">Log in with spa</Link>, then log in with web-app too (no prompt) → no login screen appears, and web-app is added to the client sessions of the same session
          </li>
          <li>
            After logging in, press "Log out this session" → <Link to="/oidc/refresh">refresh</Link> returns 400 <code>invalid_grant</code> "Session not active". If there is a web-app client session, Keycloak POSTs a <code>logout_token</code> to web-app's back-channel logout URL (only when running under compose; the HTTP trace shows a back-channel logout notification)
          </li>
          <li>
            Get tokens with <code>offline_access</code>, e.g. via the <Link to="/oauth/password">password grant</Link> → an offline session appears. "Log out all sessions" leaves the offline session, and its refresh token can still refresh. "Revoke consent" removes it
          </li>
          <li>
            Request a refresh_token in <Link to="/sts/exchange">token exchange</Link> → the number of users and sessions stays the same, and orders-api is added to the client sessions of the original session
          </li>
          <li>
            Log in with agent-chat (consent required) and grant consent → agent-chat and the granted scopes appear in the consent list. After revoking, the consent screen appears again on the next login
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
            <a href={adminConsoleUrl('/sessions')} target="_blank" rel="noreferrer">Sessions</a> — レルム全体のセッション一覧 (Regular SSO / Offline)。ユーザー詳細の Sessions / Consents タブでも同じものが見える
          </li>
          <li>
            セッションの寿命は <a href={adminConsoleUrl('/realm-settings/sessions')} target="_blank" rel="noreferrer">Realm settings → Sessions</a> (SSO Session Idle / Max、Offline Session Idle)
          </li>
          <li>このページの操作は Admin REST API の呼び出しなので、<Link to="/inspect/events">イベント</Link>の管理イベントタブに記録される</li>
        </ul>
        </>,
        <>
        <ul>
          <li>
            <a href={adminConsoleUrl('/sessions')} target="_blank" rel="noreferrer">Sessions</a> — the realm-wide session list (Regular SSO / Offline). The Sessions / Consents tabs in the user details show the same
          </li>
          <li>
            Session lifetimes are in <a href={adminConsoleUrl('/realm-settings/sessions')} target="_blank" rel="noreferrer">Realm settings → Sessions</a> (SSO Session Idle / Max, Offline Session Idle)
          </li>
          <li>The actions on this page are Admin REST API calls, so they are recorded in the admin events tab of <Link to="/inspect/events">Events</Link></li>
        </ul>
        </>,
        )}
      </Callout>
    </Page>
  );
}
