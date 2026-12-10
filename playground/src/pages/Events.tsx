import { Fragment, useEffect, useState } from 'react';
import { JsonView } from '../components/JsonView';
import { Badge, Button, Callout, Field, Page, Section, Select } from '../components/ui';
import { adminApi } from '../lib/admin';
import { adminConsoleUrl } from '../lib/config';
import { getLang, t, tr, type Text } from '../lib/i18n';
import { Link } from '../lib/router';

type KcEvent = {
  id?: string;
  time: number;
  type: string;
  clientId?: string;
  userId?: string;
  sessionId?: string;
  ipAddress?: string;
  error?: string;
  details?: Record<string, string>;
};

type AdminEvent = {
  id?: string;
  time: number;
  operationType: string;
  resourceType: string;
  resourcePath?: string;
  representation?: string;
  error?: string;
  authDetails?: { clientId?: string; userId?: string; ipAddress?: string };
};

const SUMMARY_KEYS = ['grant_type', 'scope', 'audience', 'actor', 'subject_token_client_id', 'token_issued_for', 'requested_token_type', 'reason', 'error', 'redirect_uri', 'username'];

const LEGEND: Array<[string, Text]> = [
  ['LOGIN', { ja: 'ブラウザでのログイン成功 (認可エンドポイント)。ユーザーセッション (sid) がここで作られる。SSO で画面なしに戻ったときも記録される', en: "Successful browser login (authorization endpoint). The user session (sid) is created here. Also recorded when SSO returns without a screen" }],
  ['CODE_TO_TOKEN', { ja: '認可コードをトークンに交換した (トークンエンドポイント)。code_id はユーザーセッション ID', en: "An authorization code was exchanged for tokens (token endpoint). code_id is the user session ID" }],
  ['CLIENT_LOGIN', { ja: 'クライアントクレデンシャル (サービスアカウント) でトークンを取得した。playground-backend の管理 API 用トークンもこれ', en: "A token was obtained with client credentials (service account). The token playground-backend uses for the admin API is one of these" }],
  ['REFRESH_TOKEN', { ja: 'リフレッシュトークンで新しいトークンを取得した', en: "New tokens were obtained with a refresh token" }],
  ['INTROSPECT_TOKEN', { ja: 'イントロスペクション (トークンの有効性問い合わせ) が成功した。レスポンスが {"active": false} のときは INTROSPECT_TOKEN_ERROR になり、reason に理由 (例: Client \'web-app\' is not in the token audience) が残る', en: "Introspection (token validity query) succeeded. When the response is {\"active\": false} it becomes INTROSPECT_TOKEN_ERROR, and reason records why (e.g. Client 'web-app' is not in the token audience)" }],
  ['USER_INFO_REQUEST', { ja: 'UserInfo エンドポイントが呼ばれた', en: "The UserInfo endpoint was called" }],
  ['TOKEN_EXCHANGE', { ja: 'RFC 8693 トークン交換。details に subject_token_client_id / audience / scope、委任なら actor が入る', en: "RFC 8693 token exchange. details contain subject_token_client_id / audience / scope, plus actor for delegation" }],
  ['REVOKE_GRANT', { ja: 'リフレッシュトークンの失効 (/revoke) など、付与 (グラント) が取り消された', en: "A grant was revoked, e.g. refresh token revocation (/revoke)" }],
  ['LOGOUT', { ja: 'ログアウト (RP-Initiated Logout、管理者によるセッション削除など)', en: "Logout (RP-Initiated Logout, session deletion by an admin, etc.)" }],
  ['GRANT_CONSENT', { ja: '同意画面でユーザーが許可した (consent required のクライアント)', en: "The user approved on the consent screen (clients with consent required)" }],
  ['OAUTH2_DEVICE_*', { ja: 'デバイスフロー: AUTH = デバイスコード発行、VERIFY_USER_CODE = ユーザーコード入力、CODE_TO_TOKEN = ポーリングでトークン取得', en: "Device flow: AUTH = device code issued, VERIFY_USER_CODE = user code entered, CODE_TO_TOKEN = token obtained by polling" }],
  ['*_ERROR', { ja: '同じ操作の失敗。error 列に Keycloak 内部のエラーコード (invalid_code / invalid_client_credentials / not_allowed など) が入る', en: "Failure of the same operation. The error column holds Keycloak's internal error code (invalid_code / invalid_client_credentials / not_allowed, etc.)" }],
];

function fmtTime(ms: number): string {
  return new Date(ms).toLocaleTimeString(getLang() === 'ja' ? 'ja-JP' : 'en-US', { hour12: false });
}

function UserEvents() {
  const [events, setEvents] = useState<KcEvent[]>([]);
  const [users, setUsers] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [auto, setAuto] = useState(true);
  const [fetchedAt, setFetchedAt] = useState<number | null>(null);
  const [type, setType] = useState('');
  const [client, setClient] = useState('');
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [hideBackend, setHideBackend] = useState(true);
  const [open, setOpen] = useState<Set<string>>(new Set());

  async function load() {
    try {
      setEvents(await adminApi<KcEvent[]>('events?max=200'));
      setFetchedAt(Date.now());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function loadUsers() {
    try {
      const res = await adminApi<{ users: Array<{ id: string; username: string }> }>('sessions');
      setUsers(Object.fromEntries(res.users.map((u) => [u.id, u.username])));
    } catch {
      // ユーザー名が引けなくても ID の短縮表示で続ける
    }
  }

  useEffect(() => {
    void load();
    void loadUsers();
  }, []);

  useEffect(() => {
    if (!auto) return;
    const t = setInterval(() => void load(), 3000);
    return () => clearInterval(t);
  }, [auto]);

  async function clearAll() {
    try {
      await adminApi('events', 'DELETE');
      setOpen(new Set());
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  const types = [...new Set(events.map((e) => e.type))].sort();
  const clients = [...new Set(events.map((e) => e.clientId).filter((c): c is string => !!c))].sort();
  const shown = events
    .filter((e) => !type || e.type === type)
    .filter((e) => !client || e.clientId === client)
    .filter((e) => !errorsOnly || e.type.endsWith('_ERROR'))
    .filter((e) => !hideBackend || client === 'playground-backend' || e.clientId !== 'playground-backend')
    .sort((a, b) => b.time - a.time);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-56">
          <Field label={t('種類 (type)', 'Type')}>
            <Select value={type} onChange={setType} options={[{ value: '', label: t(`すべて (${types.length} 種類)`, `All (${types.length} types)`) }, ...types.map((ty) => ({ value: ty, label: ty }))]} />
          </Field>
        </div>
        <div className="w-48">
          <Field label={t('クライアント', 'Client')}>
            <Select value={client} onChange={setClient} options={[{ value: '', label: t('すべて', 'All') }, ...clients.map((c) => ({ value: c, label: c }))]} />
          </Field>
        </div>
        <label className="flex items-center gap-1 pb-2 text-xs">
          <input type="checkbox" checked={errorsOnly} onChange={(e) => setErrorsOnly(e.target.checked)} /> {t('エラーのみ', 'Errors only')}
        </label>
        <label className="flex items-center gap-1 pb-2 text-xs" title={t('playground サーバーが管理 API を呼ぶために取得するトークン (CLIENT_LOGIN)', 'Tokens the playground server obtains to call the admin API (CLIENT_LOGIN)')}>
          <input type="checkbox" checked={hideBackend} onChange={(e) => setHideBackend(e.target.checked)} /> {t('playground-backend を隠す', 'Hide playground-backend')}
        </label>
        <span className="flex-1" />
        <label className="flex items-center gap-1 pb-2 text-xs">
          <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> {t('3 秒ごとに自動更新', 'Auto-refresh every 3 seconds')}
        </label>
        <Button small variant="secondary" onClick={() => void Promise.all([load(), loadUsers()])}>
          {t('更新', 'Refresh')}
        </Button>
        <Button small variant="danger" onClick={() => void clearAll()}>
          {t('イベントを削除', 'Delete events')}
        </Button>
      </div>
      {error && <Callout kind="danger">{t('イベントを取得できません: ', 'Could not fetch events: ')}{error}</Callout>}
      <p className="text-xs text-slate-500">
        {t(`${events.length} 件中 ${shown.length} 件を表示 (新しい順)`, `Showing ${shown.length} of ${events.length} (newest first)`)}{fetchedAt && t(` — 最終取得 ${fmtTime(fetchedAt)}`, ` — last fetched ${fmtTime(fetchedAt)}`)}
      </p>
      {shown.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-300 p-6 text-center text-xs text-slate-500">
          {t(
            <>
              イベントはまだありません。<Link to="/oidc/auth-code">ログイン</Link>や<Link to="/oauth/client-credentials">トークン取得</Link>をすると、数秒でここに現れます。
            </>,
            <>
              No events yet. <Link to="/oidc/auth-code">Log in</Link> or <Link to="/oauth/client-credentials">get a token</Link> and they will appear here within a few seconds.
            </>,
          )}
        </div>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-left text-slate-500">
                <th className="px-2 py-1.5">{t('時刻', 'Time')}</th>
                <th className="px-2 py-1.5">type</th>
                <th className="px-2 py-1.5">clientId</th>
                <th className="px-2 py-1.5">{t('ユーザー', 'User')}</th>
                <th className="px-2 py-1.5">{t('セッション', 'Session')}</th>
                <th className="px-2 py-1.5">{t('詳細', 'Details')}</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((e, i) => {
                const k = e.id ?? `${e.time}-${i}`;
                const isOpen = open.has(k);
                const isError = e.type.endsWith('_ERROR');
                const summary = [
                  ...(e.error ? [['error', e.error] as const] : []),
                  ...SUMMARY_KEYS.filter((s) => s !== 'error' && e.details?.[s]).map((s) => [s, e.details![s]] as const),
                ];
                const user = e.userId ? (users[e.userId] ?? e.details?.username ?? e.userId.slice(0, 8)) : '';
                return (
                  <Fragment key={k}>
                    <tr className={`cursor-pointer border-b border-slate-100 align-top hover:bg-slate-50 ${isError ? 'bg-rose-50/40' : ''}`} onClick={() => setOpen((s) => {
                      const next = new Set(s);
                      if (next.has(k)) next.delete(k);
                      else next.add(k);
                      return next;
                    })}>
                      <td className="px-2 py-1.5 font-mono whitespace-nowrap">{fmtTime(e.time)}</td>
                      <td className="px-2 py-1.5">
                        <Badge color={isError ? 'red' : e.type.startsWith('TOKEN_EXCHANGE') ? 'violet' : 'indigo'}>{e.type}</Badge>
                      </td>
                      <td className="px-2 py-1.5 font-mono">{e.clientId}</td>
                      <td className="px-2 py-1.5 font-mono" title={e.userId}>
                        {user}
                      </td>
                      <td className="px-2 py-1.5 font-mono" title={e.sessionId}>
                        {e.sessionId ? `${e.sessionId.slice(0, 8)}…` : ''}
                      </td>
                      <td className="min-w-64 px-2 py-1.5">
                        <div className="flex flex-wrap gap-x-3 gap-y-0.5">
                          {summary.map(([key, v]) => (
                            <span key={key} className={key === 'error' || key === 'reason' ? 'text-rose-700' : ''}>
                              <span className="text-slate-400">{key}=</span>
                              <span className="font-mono break-all">{v}</span>
                            </span>
                          ))}
                          <span className="text-indigo-600">{isOpen ? t('▲ 閉じる', '▲ Close') : '▼ JSON'}</span>
                        </div>
                      </td>
                    </tr>
                    {isOpen && (
                      <tr className="border-b border-slate-100">
                        <td colSpan={6} className="p-2">
                          <JsonView value={e} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function AdminEvents() {
  const [events, setEvents] = useState<AdminEvent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  async function load() {
    try {
      setEvents(await adminApi<AdminEvent[]>('admin-events?max=100'));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function clearAll() {
    try {
      await adminApi('admin-events', 'DELETE');
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  const sorted = [...events].sort((a, b) => b.time - a.time);

  return (
    <div className="space-y-4">
      <p className="text-xs text-slate-600">
        {t(
          <>
        管理イベントは Admin REST API (= 管理コンソール) による設定変更の記録です。このページの「ログアウト」「同意の取り消し」や<Link to="/sts/delegation">委任ページ</Link>の権限作成、
        セッション期限の変更などで増えます。representation には変更内容 (adminEventsDetailsEnabled = true のため本文付き) が入ります。
          </>,
          <>
            Admin events record configuration changes made through the Admin REST API (= the admin console). They increase with this page's "log out" and "revoke consent" actions, permission creation on the <Link to="/sts/delegation">delegation page</Link>,
            session lifetime changes, and so on. representation holds the change (with body, since adminEventsDetailsEnabled = true).
          </>,
        )}
      </p>
      <div className="flex gap-2">
        <Button small variant="secondary" onClick={() => void load()}>
          {t('更新', 'Refresh')}
        </Button>
        <Button small variant="danger" onClick={() => void clearAll()}>
          {t('管理イベントを削除', 'Delete admin events')}
        </Button>
      </div>
      {error && <Callout kind="danger">{t('管理イベントを取得できません: ', 'Could not fetch admin events: ')}{error}</Callout>}
      {sorted.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-300 p-6 text-center text-xs text-slate-500">{t('管理イベントはまだありません。', 'No admin events yet.')}</div>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-left text-slate-500">
                <th className="px-2 py-1.5">{t('時刻', 'Time')}</th>
                <th className="px-2 py-1.5">operationType</th>
                <th className="px-2 py-1.5">resourceType</th>
                <th className="px-2 py-1.5">resourcePath</th>
                <th className="px-2 py-1.5">representation</th>
              </tr>
            </thead>
            <tbody>
              {sorted.map((e, i) => {
                const k = e.id ?? `${e.time}-${i}`;
                let rep: unknown = e.representation;
                try {
                  rep = e.representation ? JSON.parse(e.representation) : undefined;
                } catch {
                  // JSON でなければ文字列のまま表示
                }
                return (
                  <Fragment key={k}>
                    <tr className="border-b border-slate-100 align-top">
                      <td className="px-2 py-1.5 font-mono whitespace-nowrap">{fmtTime(e.time)}</td>
                      <td className="px-2 py-1.5">
                        <Badge color={e.error || e.operationType === 'DELETE' ? 'red' : e.operationType === 'CREATE' ? 'green' : e.operationType === 'UPDATE' ? 'amber' : 'slate'}>{e.operationType}</Badge>
                      </td>
                      <td className="px-2 py-1.5 font-mono">{e.resourceType}</td>
                      <td className="px-2 py-1.5 font-mono break-all">{e.resourcePath}</td>
                      <td className="px-2 py-1.5">
                        {rep !== undefined ? (
                          <button type="button" className="text-indigo-600" onClick={() => setOpen(open === k ? null : k)}>
                            {open === k ? t('▲ 閉じる', '▲ Close') : t('▼ 表示', '▼ Show')}
                          </button>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                        {e.error && <span className="ml-2 text-rose-700">{e.error}</span>}
                      </td>
                    </tr>
                    {open === k && (
                      <tr className="border-b border-slate-100">
                        <td colSpan={5} className="p-2">
                          <JsonView value={{ authDetails: e.authDetails, representation: rep }} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function Events() {
  const [tab, setTab] = useState<'user' | 'admin'>('user');
  return (
    <Page
      title={t('Keycloak イベント', 'Keycloak events')}
      lead={
        t(
        <>
          <p>
            Keycloak は「誰が・どのクライアントで・何をしたか」をイベントとして記録します。右の HTTP トレースが<strong>通信</strong>の記録なら、こちらは Keycloak 自身が見た<strong>判断</strong>の記録です。
            失敗したリクエストでは、レスポンスより詳しい理由 (<code>error</code> / <code>reason</code>) がここに残ることがあります。
          </p>
          <p>
            このレルムでは <code>eventsEnabled: true</code> と <code>enabledEventTypes</code> (保存する種類の一覧)、<code>adminEventsEnabled</code> / <code>adminEventsDetailsEnabled</code> をレルム JSON (<code>keycloak/import/playground-realm.json</code>) で有効にしています。
            既定ではユーザーイベントは保存されないので、自分の環境では明示的に有効にする必要があります。
          </p>
        </>,
        <>
          <p>
            Keycloak records "who did what with which client" as events. If the HTTP trace on the right is a record of <strong>traffic</strong>, this is a record of the <strong>decisions</strong> Keycloak itself made.
            For failed requests, a more detailed reason (<code>error</code> / <code>reason</code>) than the response may be kept here.
          </p>
          <p>
            This realm enables <code>eventsEnabled: true</code>, <code>enabledEventTypes</code> (the list of types to store), and <code>adminEventsEnabled</code> / <code>adminEventsDetailsEnabled</code> in the realm JSON (<code>keycloak/import/playground-realm.json</code>).
            User events are not stored by default, so you must enable them explicitly in your own environment.
          </p>
        </>,
        )
      }
    >
      <div className="flex gap-1 border-b border-slate-200">
        {(
          [
            ['user', t('ユーザーイベント', 'User events')],
            ['admin', t('管理イベント', 'Admin events')],
          ] as const
        ).map(([k, label]) => (
          <button
            key={k}
            type="button"
            onClick={() => setTab(k)}
            className={`-mb-px border-b-2 px-3 py-1.5 text-sm ${tab === k ? 'border-indigo-600 font-semibold text-indigo-700' : 'border-transparent text-slate-500 hover:text-slate-800'}`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'user' ? <UserEvents /> : <AdminEvents />}

      <Section title={t('主なイベントの種類', 'Main event types')}>
        <table className="w-full text-xs">
          <tbody>
            {LEGEND.map(([ty, d]) => (
              <tr key={ty} className="border-b border-slate-100 align-top">
                <td className="w-48 py-1.5 pr-2">
                  <Badge color={ty === '*_ERROR' ? 'red' : ty === 'TOKEN_EXCHANGE' ? 'violet' : 'indigo'}>{ty}</Badge>
                </td>
                <td className="py-1.5 text-slate-600">{tr(d)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>

      <Callout kind="tip" title={t('試してみよう', 'Try it')}>
        {t(
        <>
        <ul>
          <li>
            <Link to="/oidc/auth-code">認可コードフロー</Link>でログイン → <code>LOGIN</code> と <code>CODE_TO_TOKEN</code> が同じ sessionId で並ぶ。もう一度同じコードでトークンを取得すると <code>CODE_TO_TOKEN_ERROR</code> (error = <code>invalid_code</code>)
          </li>
          <li>
            <Link to="/oauth/client-credentials">クライアントクレデンシャル</Link>でシークレットを間違える → <code>CLIENT_LOGIN_ERROR</code>。レスポンスは <code>unauthorized_client</code> だが、イベントの error は <code>invalid_client_credentials</code> と具体的
          </li>
          <li>
            <Link to="/sts/exchange">トークン交換</Link>を成功・失敗させる → <code>TOKEN_EXCHANGE</code> / <code>TOKEN_EXCHANGE_ERROR</code> の details に <code>subject_token_client_id</code> / <code>audience</code> / <code>scope</code> / <code>reason</code>。<Link to="/sts/delegation">委任</Link>では <code>actor</code> / <code>actor_type</code> も入る
          </li>
          <li>
            <Link to="/oidc/token-tools">イントロスペクション / UserInfo / 失効</Link>を呼ぶ → <code>INTROSPECT_TOKEN</code> / <code>USER_INFO_REQUEST</code> / <code>REVOKE_GRANT</code>。aud に入っていないクライアントでイントロスペクションすると、レスポンスは <code>{'{"active": false}'}</code> だけだが、イベントは <code>INTROSPECT_TOKEN_ERROR</code> で reason に「not in the token audience」と理由が出る
          </li>
          <li>
            <Link to="/inspect/sessions">セッション</Link>ページでログアウトさせる → 管理イベントタブに DELETE / ACTION の記録が増える
          </li>
        </ul>
        </>,
        <>
        <ul>
          <li>
            Log in with the <Link to="/oidc/auth-code">authorization code flow</Link> → <code>LOGIN</code> and <code>CODE_TO_TOKEN</code> line up with the same sessionId. Getting tokens again with the same code gives <code>CODE_TO_TOKEN_ERROR</code> (error = <code>invalid_code</code>)
          </li>
          <li>
            Use a wrong secret with <Link to="/oauth/client-credentials">client credentials</Link> → <code>CLIENT_LOGIN_ERROR</code>. The response says <code>unauthorized_client</code>, but the event's error is the more specific <code>invalid_client_credentials</code>
          </li>
          <li>
            Make <Link to="/sts/exchange">token exchange</Link> succeed and fail → the details of <code>TOKEN_EXCHANGE</code> / <code>TOKEN_EXCHANGE_ERROR</code> contain <code>subject_token_client_id</code> / <code>audience</code> / <code>scope</code> / <code>reason</code>. With <Link to="/sts/delegation">delegation</Link>, <code>actor</code> / <code>actor_type</code> are included too
          </li>
          <li>
            Call <Link to="/oidc/token-tools">introspection / UserInfo / revocation</Link> → <code>INTROSPECT_TOKEN</code> / <code>USER_INFO_REQUEST</code> / <code>REVOKE_GRANT</code>. Introspecting with a client not in aud returns only <code>{'{"active": false}'}</code>, but the event is <code>INTROSPECT_TOKEN_ERROR</code> with the reason "not in the token audience"
          </li>
          <li>
            Log out from the <Link to="/inspect/sessions">Sessions</Link> page → DELETE / ACTION records are added to the admin events tab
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
            設定: <a href={adminConsoleUrl('/realm-settings/events')} target="_blank" rel="noreferrer">Realm settings → Events</a> (User events settings / Admin events settings タブ)。保存するイベント種類と保存期間 (このレルムは 7 日) を選ぶ
          </li>
          <li>
            閲覧: <a href={adminConsoleUrl('/events')} target="_blank" rel="noreferrer">Events</a> (User events / Admin events)。このページは同じ Admin REST API (<code>GET /admin/realms/playground/events</code>) を playground サーバー経由で読んでいる
          </li>
          <li>本番ではイベントリスナー (Event listeners) で外部の監査基盤へ送るのが一般的。DB への保存は量が多いと負荷になる</li>
        </ul>
        </>,
        <>
        <ul>
          <li>
            Settings: <a href={adminConsoleUrl('/realm-settings/events')} target="_blank" rel="noreferrer">Realm settings → Events</a> (User events settings / Admin events settings tabs). Choose which event types to store and for how long (7 days in this realm)
          </li>
          <li>
            Browsing: <a href={adminConsoleUrl('/events')} target="_blank" rel="noreferrer">Events</a> (User events / Admin events). This page reads the same Admin REST API (<code>GET /admin/realms/playground/events</code>) through the playground server
          </li>
          <li>In production it is common to send events to an external audit system with event listeners. Storing them in the DB becomes a load at high volume</li>
        </ul>
        </>,
        )}
      </Callout>
    </Page>
  );
}
