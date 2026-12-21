import { useEffect, useRef, useState } from 'react';
import { HttpExchange } from '../components/HttpExchange';
import { TokenSummary } from '../components/TokenPicker';
import { Badge, Button, Callout, Chips, CopyButton, ExternalLink, Field, Page, StatusBadge, Step, useNow } from '../components/ui';
import { endpoints } from '../lib/config';
import { simulated, simulator } from '../lib/simulation';
import { clientAuthRows, responseJson, send, type RequestSpec } from '../lib/http';
import { fmtDuration } from '../lib/jwt';
import { t, tr, type Text } from '../lib/i18n';
import { CLIENTS, GRANT, SCOPE_INFO, USERS } from '../lib/realm';
import { Link } from '../lib/router';
import type { TraceEntry } from '../lib/trace';
import { saveTokenResponse, type WalletToken } from '../lib/wallet';

const CLIENT_ID = 'cli';

type DeviceAuth = {
  device_code: string;
  user_code: string;
  verification_uri: string;
  verification_uri_complete?: string;
  expires_in: number;
  interval?: number;
  startedAt: number;
};

type Attempt = {
  ts: number;
  status: number;
  error?: string;
  description?: string;
  manual: boolean;
};

type PollState = 'idle' | 'polling' | 'stopped' | 'done' | 'failed';

const POLL_ERRORS: Record<string, Text> = {
  authorization_pending: {
    ja: 'ユーザーがまだ承認していない。interval 秒待って再ポーリング',
    en: 'The user has not approved yet. Wait interval seconds and poll again',
  },
  slow_down: {
    ja: 'ポーリングが速すぎる。RFC 8628 に従い interval を 5 秒延ばして続ける',
    en: 'Polling too fast. Per RFC 8628, increase interval by 5 seconds and continue',
  },
  access_denied: {
    ja: 'ユーザーが同意画面で拒否した。ポーリングを終了',
    en: 'The user denied on the consent screen. Stop polling',
  },
  expired_token: {
    ja: 'device_code の有効期限 (expires_in) が切れた。最初からやり直し',
    en: 'The device_code expired (expires_in). Start over',
  },
  invalid_grant: {
    ja: 'device_code が無効 (別の値・使用済みなど)',
    en: 'The device_code is invalid (wrong value, already used, etc.)',
  },
};

const STOP_ERRORS = ['access_denied', 'expired_token', 'invalid_grant', 'invalid_client', 'unauthorized_client'];

export function Device() {
  const client = CLIENTS[CLIENT_ID];
  const [openid, setOpenid] = useState(true);
  const [scopes, setScopes] = useState<string[]>([]);
  const [dev, setDev] = useState<DeviceAuth | null>(null);
  const [attempts, setAttempts] = useState<Attempt[]>([]);
  const [pollState, setPollState] = useState<PollState>('idle');
  const [intervalSec, setIntervalSec] = useState(5);
  const [tokens, setTokens] = useState<WalletToken[]>([]);
  const now = useNow();

  // 自動ポーリングは setTimeout の連鎖。画面を離れたら止める
  const active = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const intervalRef = useRef(5);
  useEffect(
    () => () => {
      active.current = false;
      clearTimeout(timer.current);
    },
    [],
  );

  const scope = [openid ? 'openid' : '', ...scopes].filter(Boolean).join(' ');
  const ca = clientAuthRows(CLIENT_ID);

  const authSpec: RequestSpec = {
    from: CLIENT_ID,
    to: 'keycloak',
    label: t('デバイス認可リクエスト', 'Device authorization request'),
    method: 'POST',
    url: endpoints().device,
    params: [
      ...ca.params,
      {
        key: 'scope',
        value: scope,
        hint: t('欲しいスコープ。cli のデフォルトスコープは要求しなくても付く', "Scopes you want. cli's default scopes are added without asking"),
      },
    ],
  };

  function pollSpecFor(deviceCode: string): RequestSpec {
    return {
      from: CLIENT_ID,
      to: 'keycloak',
      label: t('デバイスフロー: トークンをポーリング', 'Device flow: poll for token'),
      method: 'POST',
      url: endpoints().token,
      params: [
        {
          key: 'grant_type',
          value: GRANT.deviceCode,
          hint: t('デバイス認可グラント (RFC 8628)', 'Device authorization grant (RFC 8628)'),
        },
        {
          key: 'device_code',
          value: deviceCode,
          hint: t('Step 1 で受け取った device_code。デバイスだけが知っている長いランダム値', 'The device_code received in Step 1. A long random value only the device knows'),
        },
        ...ca.params,
      ],
    };
  }
  const pollSpec = dev ? pollSpecFor(dev.device_code) : null;

  function stop(state: PollState) {
    active.current = false;
    clearTimeout(timer.current);
    setPollState(state);
  }

  function handlePoll(entry: TraceEntry, json: Record<string, unknown> | undefined, manual: boolean) {
    const status = entry.response?.status ?? 0;
    const error = typeof json?.error === 'string' ? json.error : undefined;
    setAttempts((a) => [
      ...a,
      {
        ts: entry.ts || Date.now(),
        status,
        error,
        description: typeof json?.error_description === 'string' ? json.error_description : undefined,
        manual,
      },
    ]);
    if (status === 200) {
      stop('done');
      setTokens(saveTokenResponse(json, { clientId: CLIENT_ID, via: 'device_code' }));
      return;
    }
    if (error === 'slow_down') {
      intervalRef.current += 5;
      setIntervalSec(intervalRef.current);
    }
    if (!error || STOP_ERRORS.includes(error)) stop('failed');
  }

  function schedule(spec: RequestSpec) {
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      if (!active.current) return;
      void send(spec)
        .then((entry) => {
          if (!active.current) return;
          handlePoll(entry, responseJson(entry), false);
          if (active.current) schedule(spec);
        })
        .catch(() => stop('failed'));
    }, intervalRef.current * 1000);
  }

  function startPolling(spec: RequestSpec) {
    active.current = true;
    setPollState('polling');
    schedule(spec);
  }

  function onDeviceAuth(json: Record<string, unknown> | undefined) {
    stop('idle');
    if (!json || typeof json.device_code !== 'string') {
      setDev(null);
      return;
    }
    const d = {
      ...(json as unknown as Omit<DeviceAuth, 'startedAt'>),
      startedAt: Date.now(),
    };
    intervalRef.current = typeof d.interval === 'number' ? d.interval : 5;
    setIntervalSec(intervalRef.current);
    setDev(d);
    setAttempts([]);
    setTokens([]);
    startPolling(pollSpecFor(d.device_code));
  }

  const remaining = dev ? dev.expires_in - (now - dev.startedAt) / 1000 : 0;
  const access = tokens.find((tok) => tok.kind === 'access_token');

  return (
    <Page
      title={t('デバイス認可グラント (RFC 8628)', 'Device Authorization Grant (RFC 8628)')}
      lead={t(
        <>
          <p>
            テレビ・CLI・IoT 機器のように、ブラウザがない (または文字入力がしにくい) デバイスでログインするためのフローです。デバイスは Keycloak から短い
            <strong>ユーザーコード</strong>をもらって画面に表示し、 ユーザーは
            <strong>別の端末</strong> (スマホや PC) のブラウザでそのコードを入力してログイン・承認します。その間、デバイスはトークンエンドポイントを
            <strong>ポーリング</strong>して承認を待ちます。
          </p>
          <p>デバイスはリダイレクトを受け取れないので、認可コードフローの「redirect_uri に戻ってくる」部分を「デバイスが聞きに行く」に置き換えたものと考えると分かりやすいです。</p>
        </>,
        <>
          <p>
            A flow for logging in on devices without a browser (or where typing is awkward), such as TVs, CLIs, and IoT devices. The device gets a short <strong>user code</strong> from Keycloak and
            shows it on screen; the user enters that code in a browser on <strong>another device</strong> (phone or PC) to log in and approve. Meanwhile the device <strong>polls</strong> the token
            endpoint waiting for approval.
          </p>
          <p>Since the device cannot receive redirects, think of it as the authorization code flow with "come back to redirect_uri" replaced by "the device goes and asks".</p>
        </>,
      )}
    >
      <Step n={1} title={t('デバイス (cli) が Keycloak にデバイス認可リクエストを送る', 'The device (cli) sends a device authorization request to Keycloak')} done={!!dev}>
        <Field
          label="scope"
          hint={t(
            `デフォルトスコープ (${client.defaultScopes.join(', ')}) は常に付きます。ここで選ぶのはオプションスコープです。`,
            `Default scopes (${client.defaultScopes.join(', ')}) are always included. Here you choose optional scopes.`,
          )}
        >
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-1 text-xs">
              <input type="checkbox" checked={openid} onChange={(e) => setOpenid(e.target.checked)} /> <code className="font-mono">openid</code>
            </label>
            <Chips
              options={client.optionalScopes.map((s) => ({
                value: s,
                title: SCOPE_INFO[s] && tr(SCOPE_INFO[s]),
              }))}
              selected={scopes}
              onToggle={(s) => setScopes(scopes.includes(s) ? scopes.filter((x) => x !== s) : [...scopes, s])}
            />
          </div>
        </Field>
        <HttpExchange spec={authSpec} sendLabel={t('デバイスコードを取得', 'Get device code')} onResponse={(entry, json) => onDeviceAuth(entry.response?.status === 200 ? json : undefined)} />
        <Callout kind="tip" title={t('試してみよう', 'Try it')}>
          <ul>
            <li>
              {t(
                <>
                  <code>client_id</code> を <code>spa</code> に変えて送る → <code>400 unauthorized_client</code> "Client is not allowed to initiate OAuth 2.0 Device Authorization Grant. The flow is
                  disabled for the client."
                </>,
                <>
                  Change <code>client_id</code> to <code>spa</code> and send → <code>400 unauthorized_client</code> "Client is not allowed to initiate OAuth 2.0 Device Authorization Grant. The flow is
                  disabled for the client."
                </>,
              )}
            </li>
          </ul>
        </Callout>
      </Step>

      {dev && (
        <Step n={2} title={t('ユーザーが別の端末でコードを入力して承認する', 'The user enters the code on another device and approves')} done={pollState === 'done'}>
          <div className="flex flex-wrap items-center gap-6">
            <div>
              <div className="text-xs font-semibold text-slate-500">{t('user_code (デバイスの画面に表示する)', 'user_code (shown on the device screen)')}</div>
              <div className="flex items-center gap-2">
                <span className="font-mono text-4xl font-bold tracking-widest text-slate-900">{dev.user_code}</span>
                <CopyButton text={dev.user_code} />
              </div>
            </div>
            <div className="space-y-1 text-xs text-slate-600">
              <div>
                verification_uri: <code className="font-mono">{dev.verification_uri}</code>
              </div>
              <div>
                {t('有効期限:', 'Expires:')}{' '}
                {remaining > 0 ? (
                  <Badge color={remaining < 60 ? 'amber' : 'green'}>{t(`あと ${fmtDuration(remaining)}`, `${fmtDuration(remaining)} left`)}</Badge>
                ) : (
                  <Badge color="red">{t('期限切れ', 'Expired')}</Badge>
                )}{' '}
                {t(`(expires_in = ${dev.expires_in} 秒)`, `(expires_in = ${dev.expires_in} s)`)}
              </div>
              <div>{t(`ポーリング間隔: ${intervalSec} 秒 (interval)`, `Polling interval: ${intervalSec} s (interval)`)}</div>
            </div>
          </div>
          {dev.verification_uri_complete && (
            <div className="text-sm">
              {simulated ? <div className="flex flex-wrap gap-2">
                <Button onClick={() => void simulator.interact(dev.verification_uri_complete!)}>{t('承認画面を開く（コード入力済み）', 'Open approval (code prefilled)')}</Button>
                <Button variant="secondary" onClick={() => void simulator.interact(dev.verification_uri)}>{t('コードを手入力', 'Enter code manually')}</Button>
              </div> :
              <ExternalLink href={dev.verification_uri_complete}>
                {t('別タブで verification_uri_complete を開く (コード入力済み)', 'Open verification_uri_complete in a new tab (code prefilled)')}
              </ExternalLink>
              }
            </div>
          )}
          {simulated ? <Callout kind="info">{t('このタブ内で別端末の承認画面を開きます。承認または拒否すると次のポーリングに反映されます。', 'This tab simulates the other device. Approve or deny the request and watch the next poll.')}</Callout> :
          <Callout kind="info" title={t('別タブでやること', 'What to do in the other tab')}>
            <ol className="list-decimal pl-5">
              <li>
                {t(
                  `開いたタブで Keycloak にログインする (例: ${USERS[0].username} / ${USERS[0].password})。すでにログイン済みならログイン画面は出ない`,
                  `Log in to Keycloak in the opened tab (e.g. ${USERS[0].username} / ${USERS[0].password}). If already logged in, no login screen appears`,
                )}
              </li>
              <li>
                {t(
                  'verification_uri だけを開いた場合は、上の user_code を入力する (verification_uri_complete ならコードは入力済み)',
                  'If you opened only verification_uri, enter the user_code above (verification_uri_complete has it prefilled)',
                )}
              </li>
              <li>
                {t(
                  '「CLI (device flow)へのアクセスを許可」という同意画面で「はい」を押す (デバイスフローでは SSO 済みでもこの確認が出る)',
                  'On the consent screen granting access to "CLI (device flow)", click Yes (the device flow shows this confirmation even with an existing SSO session)',
                )}
              </li>
              <li>{t('このタブに戻ると、次のポーリングでトークンが取れている', 'Come back to this tab: the next poll will have obtained the tokens')}</li>
            </ol>
            <p>
              {t(
                '実際のデバイスでは、verification_uri_complete を QR コードにして表示し、スマホで読み取ってもらうことが多いです。',
                'Real devices often show verification_uri_complete as a QR code for the user to scan with a phone.',
              )}
            </p>
          </Callout>}
        </Step>
      )}

      {dev && pollSpec && (
        <Step
          n={3}
          title={t('デバイスがトークンエンドポイントをポーリングする', 'The device polls the token endpoint')}
          done={pollState === 'done'}
          aside={
            pollState === 'polling' ? (
              <Button small variant="secondary" onClick={() => stop('stopped')}>
                {t('自動ポーリングを止める', 'Stop auto-polling')}
              </Button>
            ) : pollState === 'stopped' ? (
              <Button small variant="secondary" onClick={() => startPolling(pollSpec)}>
                {t('自動ポーリングを再開', 'Resume auto-polling')}
              </Button>
            ) : undefined
          }
        >
          <div className="flex items-center gap-2 text-xs">
            {t('状態:', 'State:')}
            {pollState === 'polling' && <Badge color="sky">{t(`自動ポーリング中 (${intervalSec} 秒ごと)`, `Auto-polling (every ${intervalSec} s)`)}</Badge>}
            {pollState === 'stopped' && <Badge>{t('停止中', 'Stopped')}</Badge>}
            {pollState === 'done' && <Badge color="green">{t('トークン取得', 'Token obtained')}</Badge>}
            {pollState === 'failed' && <Badge color="red">{t('終了 (エラー)', 'Ended (error)')}</Badge>}
            {pollState === 'idle' && <Badge>{t('待機', 'Idle')}</Badge>}
          </div>
          <p className="text-xs text-slate-600">
            {t(
              <>
                下の「今すぐポーリング」は自動ポーリングとは別に 1 回送ります。interval より短い間隔で送ると <code>slow_down</code> が返ります。
              </>,
              <>
                "Poll now" below sends one request separately from auto-polling. Sending faster than interval returns <code>slow_down</code>.
              </>,
            )}
          </p>
          <HttpExchange spec={pollSpec} sendLabel={t('今すぐポーリング', 'Poll now')} disabled={pollState === 'done'} onResponse={(entry, json) => handlePoll(entry, json, true)} />
          {attempts.length > 0 && (
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-left text-slate-500">
                  <th className="py-1 pr-2 font-medium">#</th>
                  <th className="py-1 pr-2 font-medium">{t('時刻', 'Time')}</th>
                  <th className="py-1 pr-2 font-medium">{t('送り方', 'Sent by')}</th>
                  <th className="py-1 pr-2 font-medium">{t('ステータス', 'Status')}</th>
                  <th className="py-1 pr-2 font-medium">error / error_description</th>
                  <th className="py-1 font-medium">{t('意味', 'Meaning')}</th>
                </tr>
              </thead>
              <tbody>
                {attempts
                  .map((a, i) => ({ a, i }))
                  .reverse()
                  .map(({ a, i }) => (
                    <tr key={i} className="border-b border-slate-100 align-top">
                      <td className="py-1 pr-2 text-slate-400">{i + 1}</td>
                      <td className="py-1 pr-2 font-mono">
                        {new Date(a.ts).toLocaleTimeString(t('ja-JP', 'en-US'), {
                          hour12: false,
                        })}
                      </td>
                      <td className="py-1 pr-2">{a.manual ? <Badge color="violet">{t('手動', 'Manual')}</Badge> : <Badge>{t('自動', 'Auto')}</Badge>}</td>
                      <td className="py-1 pr-2">
                        <StatusBadge status={a.status} />
                      </td>
                      <td className="py-1 pr-2 font-mono">{a.status === 200 ? t('トークン発行', 'Token issued') : `${a.error ?? ''}${a.description ? ` — ${a.description}` : ''}`}</td>
                      <td className="py-1 text-slate-500">
                        {a.status === 200 ? t('承認された。ポーリング終了', 'Approved. Polling ends') : a.error && POLL_ERRORS[a.error] ? tr(POLL_ERRORS[a.error]) : ''}
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          )}
          <Callout kind="keycloak" title={t('なぜ user_code ではなく device_code でポーリングするのか', 'Why poll with device_code rather than user_code?')}>
            <ul>
              <li>
                {t(
                  <>user_code は人が入力できるよう短く (例 "TOIQ-GFGM")、画面に表示されるので他人にも見える。推測や盗み見で使われないよう、トークンの受け取りには使わない</>,
                  <>
                    user_code is short so people can type it (e.g. "TOIQ-GFGM") and is shown on screen where others can see it. To prevent use via guessing or shoulder-surfing, it is not used to
                    receive tokens
                  </>,
                )}
              </li>
              <li>
                {t(
                  'device_code は長いランダム値で、デバイスの中にしかない。これを持っている = デバイス認可リクエストを送った本人、なのでトークンを渡してよい',
                  'device_code is a long random value that exists only on the device. Holding it means you sent the device authorization request, so tokens can be handed over',
                )}
              </li>
              <li>
                {t(
                  <>
                    Keycloak の応答: 承認前は <code>400 authorization_pending</code> "The authorization request is still pending"、速すぎると <code>400 slow_down</code> "Slow down"、 拒否されると{' '}
                    <code>400 access_denied</code> "The end user denied the authorization request"。トークンを受け取ったあとの同じ device_code や、でたらめな値は <code>400 invalid_grant</code> "Device
                    code not valid" (device_code は 1 回だけ使える)
                  </>,
                  <>
                    Keycloak responses: before approval <code>400 authorization_pending</code> "The authorization request is still pending"; too fast <code>400 slow_down</code> "Slow down"; denied{' '}
                    <code>400 access_denied</code> "The end user denied the authorization request". Reusing the device_code after receiving tokens, or a bogus value, gives{' '}
                    <code>400 invalid_grant</code> "Device code not valid" (device_code is single-use)
                  </>,
                )}
              </li>
            </ul>
          </Callout>
          <Callout kind="tip" title={t('試してみよう', 'Try it')}>
            <ul>
              <li>
                {t(
                  '承認する前に「今すぐポーリング」を連打する → slow_down。自動ポーリングの間隔が 5 秒延びる',
                  'Hammer "Poll now" before approving → slow_down. The auto-polling interval grows by 5 seconds',
                )}
              </li>
              <li>
                {t('同意画面で拒否する → 次のポーリングで access_denied になり終了', 'Deny consent → the next poll gets access_denied and ends')}
              </li>
              <li>{t('何もせず expires_in (600 秒) 待つ → expired_token', 'Do nothing and wait expires_in (600 s) → expired_token')}</li>
            </ul>
          </Callout>
        </Step>
      )}

      {access && (
        <Step n={4} title={t('トークンを受け取った', 'Tokens received')} done>
          <p className="text-xs text-slate-600">{t(`トークンを cli のものとしてウォレットに保存しました (${tokens.length} 個)。`, `Saved the tokens to the wallet as cli's (${tokens.length}).`)}</p>
          <TokenSummary raw={access.raw} />
          <p className="text-xs text-slate-600">
            {t(
              '中身は認可コードフローでログインしたときと同じ形のユーザーのトークンです (azp=cli、sid あり)。リフレッシュトークンもあるので、デバイスは以後ユーザー操作なしで更新できます。',
              'These are user tokens of the same shape as when logging in with the authorization code flow (azp=cli, with sid). There is also a refresh token, so the device can renew them later without user interaction.',
            )}
          </p>
          <div className="flex flex-wrap gap-3 text-sm">
            <Link className="text-indigo-600 underline" to="/oidc/refresh">
              {t('リフレッシュする →', 'Refresh →')}
            </Link>
            <Link className="text-indigo-600 underline" to="/oidc/token-tools">
              {t('UserInfo / イントロスペクション →', 'UserInfo / Introspection →')}
            </Link>
            <Link className="text-indigo-600 underline" to="/inspect/sessions">
              {t('セッションを見る →', 'View sessions →')}
            </Link>
          </div>
        </Step>
      )}

      <Callout kind="keycloak" title={t('管理コンソールで見るところ', 'Where to look in the admin console')}>
        <ul>
          <li>
            {t(
              'Clients → cli → Settings → Capability config: 「OAuth 2.0 Device Authorization Grant」が ON (cli 以外は OFF)',
              'Clients → cli → Settings → Capability config: "OAuth 2.0 Device Authorization Grant" is ON (OFF for all other clients)',
            )}
          </li>
          <li>
            {t(
              'Realm settings → Tokens: OAuth 2.0 Device Code Lifespan (expires_in) と Polling Interval (interval)',
              'Realm settings → Tokens: OAuth 2.0 Device Code Lifespan (expires_in) and Polling Interval (interval)',
            )}
          </li>
          <li>
            {t(
              <>
                <Link to="/inspect/events">イベント</Link>: OAUTH2_DEVICE_AUTH、OAUTH2_DEVICE_VERIFY_USER_CODE、OAUTH2_DEVICE_CODE_TO_TOKEN などが記録される
              </>,
              <>
                <Link to="/inspect/events">Events</Link>: OAUTH2_DEVICE_AUTH, OAUTH2_DEVICE_VERIFY_USER_CODE, OAUTH2_DEVICE_CODE_TO_TOKEN, etc. are recorded
              </>,
            )}
          </li>
        </ul>
      </Callout>
    </Page>
  );
}
