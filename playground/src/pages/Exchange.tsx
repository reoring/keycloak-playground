import { useEffect, useState, type ReactNode } from 'react';
import { ClaimDiff } from '../components/ClaimDiff';
import { HttpExchange } from '../components/HttpExchange';
import { QuickLogin } from '../components/QuickLogin';
import { TokenPicker, TokenSummary } from '../components/TokenPicker';
import { Badge, Button, Callout, Card, Chips, Expectation, Field, Page, Section, Select, Step } from '../components/ui';
import { config, endpoints } from '../lib/config';
import { clientAuthRows, type ClientAuthMethod, type RequestSpec, type Row } from '../lib/http';
import { t, tr, type Text } from '../lib/i18n';
import { audOf, decodeJwt, fmtDuration } from '../lib/jwt';
import { CLIENTS, GRANT, SCOPE_INFO, TOKEN_TYPE } from '../lib/realm';
import { Link } from '../lib/router';
import { saveTokenResponse, useWallet, wallet, type WalletToken } from '../lib/wallet';

const RETURN_TO = '/sts/exchange';
const REQUESTERS = ['orders-api', 'ai-agent', 'web-app', 'spa'];
const AUDIENCES = ['inventory-api', 'billing-api', 'orders-api', 'spa'];
const TYPE_OPTIONS = [
  { value: TOKEN_TYPE.access, label: 'access_token' },
  { value: TOKEN_TYPE.id, label: 'id_token' },
  { value: TOKEN_TYPE.refresh, label: 'refresh_token' },
];

type Need = 'spa-orders' | 'spa-plain' | 'spa-id';

type Preset = {
  id: string;
  title: Text;
  ok: boolean;
  explain: Text;
  need: Need;
  requester: string;
  scope: string[];
  audience: string[];
  requested: string;
  subjectType?: string;
};

const PRESETS: Preset[] = [
  {
    id: 'basic',
    title: { ja: '基本: inventory-api 向けに交換', en: 'Basic: exchange for inventory-api' },
    ok: true,
    need: 'spa-orders',
    requester: 'orders-api',
    scope: ['inventory'],
    audience: ['inventory-api'],
    requested: TOKEN_TYPE.access,
    explain: { ja: 'scope=inventory で aud に inventory-api が加わり、audience=inventory-api で aud とクライアントロールを inventory-api だけに絞る。azp は orders-api になる', en: 'scope=inventory adds inventory-api to aud, and audience=inventory-api narrows aud and client roles to inventory-api only. azp becomes orders-api' },
  },
  {
    id: 'scope-only',
    title: { ja: 'scope だけ指定', en: 'scope only' },
    ok: true,
    need: 'spa-orders',
    requester: 'orders-api',
    scope: ['inventory'],
    audience: [],
    requested: TOKEN_TYPE.access,
    explain: { ja: 'aud はスコープから決まる (inventory-api)。audience で絞らないので resource_access に orders-api 自身のロールも残る', en: 'aud is determined by the scope (inventory-api). Since audience does not narrow it, orders-api\'s own roles remain in resource_access' },
  },
  {
    id: 'audience-only',
    title: { ja: 'audience だけ指定', en: 'audience only' },
    ok: false,
    need: 'spa-orders',
    requester: 'orders-api',
    scope: [],
    audience: ['inventory-api'],
    requested: TOKEN_TYPE.access,
    explain: { ja: '「Requested audience not available: inventory-api」。audience は aud を絞り込むだけで、増やすのは scope の役目', en: '"Requested audience not available: inventory-api". audience only narrows aud; adding to it is the job of scope' },
  },
  {
    id: 'billing',
    title: { ja: '交換を許していない相手 (billing-api)', en: 'Target not allowed for exchange (billing-api)' },
    ok: false,
    need: 'spa-orders',
    requester: 'orders-api',
    scope: ['inventory'],
    audience: ['billing-api'],
    requested: TOKEN_TYPE.access,
    explain: { ja: 'orders-api には billing-api 向けのクライアントスコープがないので、aud に billing-api を入れられない', en: 'orders-api has no client scope for billing-api, so billing-api cannot be put into aud' },
  },
  {
    id: 'no-params',
    title: { ja: 'scope も audience もなし', en: 'Neither scope nor audience' },
    ok: true,
    need: 'spa-orders',
    requester: 'orders-api',
    scope: [],
    audience: [],
    requested: TOKEN_TYPE.access,
    explain: { ja: 'orders-api のデフォルトスコープだけで発行される。aud のないトークンになり、どの API にも使えない', en: 'Issued with only orders-api\'s default scopes. The token has no aud and cannot be used for any API' },
  },
  {
    id: 'id-token',
    title: { ja: 'ID トークンを要求', en: 'Request an ID token' },
    ok: true,
    need: 'spa-orders',
    requester: 'orders-api',
    scope: [],
    audience: [],
    requested: TOKEN_TYPE.id,
    explain: { ja: 'access_token フィールドに orders-api 宛ての ID トークン (typ: ID) が入り、token_type は N_A になる (RFC 8693 の仕様どおり)', en: 'The access_token field contains an ID token (typ: ID) addressed to orders-api, and token_type becomes N_A (per RFC 8693)' },
  },
  {
    id: 'refresh',
    title: { ja: 'リフレッシュトークンも要求', en: 'Also request a refresh token' },
    ok: true,
    need: 'spa-orders',
    requester: 'orders-api',
    scope: ['inventory'],
    audience: [],
    requested: TOKEN_TYPE.refresh,
    explain: { ja: 'orders-api は「Allow refresh token in Standard Token Exchange = Same session」。ユーザーセッションに orders-api のクライアントセッションが作られる (セッション画面で確認)', en: 'orders-api has "Allow refresh token in Standard Token Exchange = Same session". A client session for orders-api is created in the user session (check on the Sessions page)' },
  },
  {
    id: 'refresh-offline',
    title: { ja: 'オフライントークンを要求', en: 'Request an offline token' },
    ok: false,
    need: 'spa-orders',
    requester: 'orders-api',
    scope: ['offline_access'],
    audience: [],
    requested: TOKEN_TYPE.refresh,
    explain: { ja: '「Scope offline_access not allowed for token exchange」。交換でオフラインセッションは作れない', en: '"Scope offline_access not allowed for token exchange". Token exchange cannot create offline sessions' },
  },
  {
    id: 'not-in-aud',
    title: { ja: 'subject_token の aud に自分がいない', en: 'Requester not in subject_token aud' },
    ok: false,
    need: 'spa-plain',
    requester: 'orders-api',
    scope: ['inventory'],
    audience: [],
    requested: TOKEN_TYPE.access,
    explain: { ja: '403「Client is not within the token audience」。orders スコープなしで取った spa のトークンは orders-api 宛てではないので、orders-api は交換できない', en: '403 "Client is not within the token audience". A spa token obtained without the orders scope is not addressed to orders-api, so orders-api cannot exchange it' },
  },
  {
    id: 'web-app',
    title: { ja: '交換が有効でないクライアント (web-app)', en: 'Client without exchange enabled (web-app)' },
    ok: false,
    need: 'spa-orders',
    requester: 'web-app',
    scope: [],
    audience: [],
    requested: TOKEN_TYPE.access,
    explain: { ja: '「Standard token exchange is not enabled for the requested client」。交換する側のクライアントで Standard token exchange スイッチを ON にする必要がある', en: '"Standard token exchange is not enabled for the requested client". The Standard token exchange switch must be ON for the exchanging client' },
  },
  {
    id: 'public',
    title: { ja: 'public クライアント (spa) が交換', en: 'Public client (spa) exchanges' },
    ok: false,
    need: 'spa-orders',
    requester: 'spa',
    scope: [],
    audience: [],
    requested: TOKEN_TYPE.access,
    explain: { ja: 'public クライアントは標準トークン交換を使えない (スイッチ自体を有効にできない)。同じクライアントで絞り込みたいならリフレッシュ (scope 指定) を使う', en: 'Public clients cannot use standard token exchange (the switch cannot even be enabled). To narrow within the same client, use refresh (with scope)' },
  },
  {
    id: 'id-subject',
    title: { ja: 'ID トークンを subject_token にする', en: 'Use an ID token as subject_token' },
    ok: false,
    need: 'spa-id',
    requester: 'orders-api',
    scope: ['inventory'],
    audience: [],
    requested: TOKEN_TYPE.access,
    subjectType: TOKEN_TYPE.id,
    explain: { ja: '「Parameter \'subject_token\' supports access tokens only」。標準トークン交換 (V2) の subject_token はアクセストークンだけ', en: '"Parameter \'subject_token\' supports access tokens only". In standard token exchange (V2), subject_token must be an access token' },
  },
];

function findSubject(tokens: WalletToken[], need: Need): WalletToken | undefined {
  const fromSpa = tokens.filter((tok) => tok.clientId === 'spa' && tok.via !== 'DPoP').reverse();
  if (need === 'spa-id') return fromSpa.find((tok) => tok.kind === 'id_token');
  return fromSpa.find((tok) => {
    if (tok.kind !== 'access_token') return false;
    const hasOrders = audOf(decodeJwt(tok.raw)?.payload).includes('orders-api');
    return need === 'spa-orders' ? hasOrders : !hasOrders;
  });
}

const NEED_LOGIN: Record<Need, { flow: string; scope: string; label: Text }> = {
  'spa-orders': { flow: 'exchange-login-orders', scope: 'openid orders', label: { ja: 'spa でログイン (orders-api 宛てのトークン)', en: 'Log in with spa (token for orders-api)' } },
  'spa-plain': { flow: 'exchange-login-plain', scope: 'openid', label: { ja: 'spa でログイン (orders スコープなし)', en: 'Log in with spa (without orders scope)' } },
  'spa-id': { flow: 'exchange-login-orders', scope: 'openid orders', label: { ja: 'spa でログイン (ID トークンを取得)', en: 'Log in with spa (get an ID token)' } },
};

const PRESET_KEY = 'kc-playground.exchange.preset';

export function Exchange() {
  const tokens = useWallet();
  // ログインで Keycloak へ行って戻っても、選んでいた実験を続けられるようにする
  const [initial] = useState(() => PRESETS.find((p) => p.id === sessionStorage.getItem(PRESET_KEY)) ?? PRESETS[0]);
  const [preset, setPreset] = useState<Preset>(initial);
  const [requester, setRequester] = useState(initial.requester);
  const [authMethod, setAuthMethod] = useState<ClientAuthMethod>('client_secret_basic');
  const [subject, setSubject] = useState(() => findSubject(wallet.all(), initial.need)?.raw ?? '');
  const [subjectType, setSubjectType] = useState<string>(initial.subjectType ?? TOKEN_TYPE.access);
  const [requested, setRequested] = useState<string>(initial.requested);
  const [scope, setScope] = useState<string[]>(initial.scope);
  const [audience, setAudience] = useState<string[]>(initial.audience);
  const [issued, setIssued] = useState<WalletToken[]>([]);
  const [lastStatus, setLastStatus] = useState<number | null>(null);

  // ログインから戻ってウォレットにトークンが増えたとき、subject が空なら選び直す
  useEffect(() => {
    if (!subject) {
      const found = findSubject(tokens, preset.need);
      if (found) setSubject(found.raw);
    }
  }, [tokens, subject, preset]);

  function applyPreset(p: Preset) {
    sessionStorage.setItem(PRESET_KEY, p.id);
    setPreset(p);
    setRequester(p.requester);
    setScope(p.scope);
    setAudience(p.audience);
    setRequested(p.requested);
    setSubjectType(p.subjectType ?? TOKEN_TYPE.access);
    setSubject(findSubject(wallet.all(), p.need)?.raw ?? '');
    setIssued([]);
    setLastStatus(null);
  }

  const requesterInfo = CLIENTS[requester];
  const subjectPayload = decodeJwt(subject)?.payload;
  const subjectWallet = wallet.findByRaw(subject);
  const ca = clientAuthRows(requester, authMethod);
  const params: Row[] = [
    { key: 'grant_type', value: GRANT.tokenExchange, hint: t('RFC 8693 トークン交換', 'RFC 8693 token exchange') },
    { key: 'subject_token', value: subject, hint: t('誰の代わりにトークンが欲しいのか (ユーザーのアクセストークン)', 'On whose behalf the token is wanted (the user\'s access token)') },
    { key: 'subject_token_type', value: subjectType, hint: t('標準トークン交換ではアクセストークンのみ', 'Only access tokens in standard token exchange') },
    { key: 'requested_token_type', value: requested, hint: t('欲しいトークンの種類 (省略時 access_token)', 'Type of token wanted (default access_token)') },
    ...(scope.length ? [{ key: 'scope', value: scope.join(' '), hint: t('交換する側 (requester) のオプションスコープを追加する = aud やロールが増える', 'Adds optional scopes of the requester = more aud entries and roles') }] : []),
    ...audience.map((a) => ({ key: 'audience', value: a, hint: t('aud を絞り込む (複数指定可)。aud にないものは足せない', 'Narrows aud (multiple allowed). Cannot add what is not in aud') })),
    ...ca.params,
  ];
  const spec: RequestSpec = {
    from: requester,
    to: 'keycloak',
    label: t(`トークン交換 (requester=${requester})`, `Token exchange (requester=${requester})`),
    method: 'POST',
    url: endpoints().token,
    headers: ca.headers,
    params,
  };

  const need = preset.need;
  const issuedMain = issued.find((tok) => tok.kind === 'access_token' || tok.kind === 'id_token');
  const issuedPayload = decodeJwt(issuedMain?.raw)?.payload;

  const checks: Array<{ ok: boolean; text: ReactNode }> = [];
  if (requesterInfo.type === 'public') checks.push({ ok: false, text: t(`${requester} は public クライアント。標準トークン交換は confidential クライアントだけ`, `${requester} is a public client. Standard token exchange is for confidential clients only`) });
  else if (!requesterInfo.tokenExchange) checks.push({ ok: false, text: t(`${requester} は Standard token exchange スイッチが OFF`, `${requester} has the Standard token exchange switch OFF`) });
  else checks.push({ ok: true, text: t(`${requester} は confidential で、Standard token exchange が ON`, `${requester} is confidential and Standard token exchange is ON`) });
  if (!subject) checks.push({ ok: false, text: t('subject_token が空。このまま送ると 400 "Invalid token" になる → ステップ 1 でトークンを用意する', 'subject_token is empty. Sending as-is gives 400 "Invalid token" → prepare a token in step 1') });
  else if (typeof subjectPayload?.exp === 'number' && subjectPayload.exp * 1000 < Date.now()) {
    checks.push({ ok: false, text: t('subject_token の有効期限 (5 分) が切れている。Keycloak に拒否される → ステップ 1 でログインし直す', 'subject_token has expired (5 min). Keycloak will reject it → log in again in step 1') });
  }
  if (subjectPayload) {
    const aud = audOf(subjectPayload);
    const inAud = aud.includes(requester) || subjectPayload.azp === requester;
    checks.push({
      ok: inAud,
      text: inAud
        ? t(`subject_token の aud=[${aud.join(', ')}] に ${requester} が含まれる (または自分宛て)`, `subject_token aud=[${aud.join(', ')}] includes ${requester} (or is addressed to itself)`)
        : t(`subject_token の aud=[${aud.join(', ')}] に ${requester} がいない → 403 になる`, `subject_token aud=[${aud.join(', ')}] does not include ${requester} → 403`),
    });
    if (subjectPayload.may_act || subjectPayload.act) checks.push({ ok: false, text: t('may_act / act を含むトークンは標準交換では使えない (委任の交換を使う)', 'Tokens containing may_act / act cannot be used in standard exchange (use delegation exchange)') });
  }

  return (
    <Page
      title={t('標準トークン交換 (RFC 8693)', 'Standard Token Exchange (RFC 8693)')}
      lead={t(
        <>
          <p>
            <strong>STS (Security Token Service)</strong> は、手元のトークンを別の用途のトークンに取り替える仕組みです。Keycloak ではトークンエンドポイントに{' '}
            <code>grant_type=urn:ietf:params:oauth:grant-type:token-exchange</code> を送ります。
          </p>
          <p>
            典型例: SPA から受け取ったユーザーのトークン (aud=orders-api) を、orders-api が「inventory-api を呼ぶためのトークン」に交換する。元のトークンをそのまま下流へ転送すると、
            宛先 (aud) が違ううえ権限が広すぎるためです。
          </p>
        </>,
        <>
          <p>
            An <strong>STS (Security Token Service)</strong> swaps a token you hold for a token meant for another purpose. In Keycloak you send{' '}
            <code>grant_type=urn:ietf:params:oauth:grant-type:token-exchange</code> to the token endpoint.
          </p>
          <p>
            Typical example: orders-api exchanges the user's token received from the SPA (aud=orders-api) for "a token for calling inventory-api". Forwarding the original token downstream as-is
            would be wrong because the audience (aud) differs and the permissions are too broad.
          </p>
        </>,
      )}
    >
      <Card>
        <div className="grid gap-3 text-xs md:grid-cols-2">
          <div>
            <h3 className="mb-1 text-sm font-semibold text-slate-900">{t('Keycloak の標準交換 (V2) のルール', 'Rules of Keycloak standard exchange (V2)')}</h3>
            {t(
              <ul className="list-disc space-y-1 pl-4 text-slate-700">
                <li>交換する側 (requester) は confidential クライアントで、Standard token exchange を ON にする</li>
                <li>subject_token の aud に requester が含まれていなければ拒否 (自分宛てのトークンの交換は可)</li>
                <li>
                  <code className="font-mono">scope</code> は requester のオプションスコープを足す (= aud とロールが増える)
                </li>
                <li>
                  <code className="font-mono">audience</code> は aud とクライアントロールを絞り込むだけ。ないものを要求するとエラー
                </li>
                <li>発行されたトークンの exp は subject_token の exp を超えない</li>
                <li>新しいユーザーセッションは作らない (sid は元のまま)</li>
              </ul>,
              <ul className="list-disc space-y-1 pl-4 text-slate-700">
                <li>The exchanging client (requester) must be confidential with Standard token exchange ON</li>
                <li>Rejected if subject_token's aud does not include the requester (exchanging a token addressed to itself is allowed)</li>
                <li>
                  <code className="font-mono">scope</code> adds the requester's optional scopes (= more aud entries and roles)
                </li>
                <li>
                  <code className="font-mono">audience</code> only narrows aud and client roles. Requesting something absent is an error
                </li>
                <li>The issued token's exp never exceeds the subject_token's exp</li>
                <li>No new user session is created (sid stays the same)</li>
              </ul>,
            )}
          </div>
          <div>
            <h3 className="mb-1 text-sm font-semibold text-slate-900">{t('このレルムの設定', 'This realm\'s settings')}</h3>
            {t(
              <ul className="list-disc space-y-1 pl-4 text-slate-700">
                <li>
                  <code className="font-mono">orders-api</code>: 交換 ON、オプションスコープ inventory / profile / email / offline_access、リフレッシュトークン = Same session
                </li>
                <li>
                  <code className="font-mono">inventory</code> スコープ: aud に inventory-api を追加 + inventory-api のロールを含める
                </li>
                <li>
                  <code className="font-mono">billing-api</code>: orders-api 向けのスコープなし (交換できない相手)
                </li>
                <li>
                  <code className="font-mono">web-app</code>: confidential だが交換 OFF / <code className="font-mono">spa</code>: public
                </li>
              </ul>,
              <ul className="list-disc space-y-1 pl-4 text-slate-700">
                <li>
                  <code className="font-mono">orders-api</code>: exchange ON, optional scopes inventory / profile / email / offline_access, refresh token = Same session
                </li>
                <li>
                  <code className="font-mono">inventory</code> scope: adds inventory-api to aud + includes inventory-api roles
                </li>
                <li>
                  <code className="font-mono">billing-api</code>: no scope for orders-api (cannot be exchanged for)
                </li>
                <li>
                  <code className="font-mono">web-app</code>: confidential but exchange OFF / <code className="font-mono">spa</code>: public
                </li>
              </ul>,
            )}
          </div>
        </div>
      </Card>

      <Section title={t('実験を選ぶ', 'Choose an experiment')}>
        <div className="grid gap-2 md:grid-cols-3">
          {PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => applyPreset(p)}
              className={`rounded-lg border p-2.5 text-left text-xs transition-colors ${preset.id === p.id ? 'border-indigo-500 bg-indigo-50 ring-1 ring-indigo-500' : 'border-slate-200 bg-white hover:border-indigo-300'}`}
            >
              <div className="flex items-center gap-1.5">
                <span>{p.ok ? '✅' : '❌'}</span>
                <span className="font-semibold text-slate-800">{tr(p.title)}</span>
              </div>
            </button>
          ))}
        </div>
        <Expectation ok={preset.ok}>{tr(preset.explain)}</Expectation>
      </Section>

      <Step n={1} title={t('subject_token (交換元のトークン) を用意する', 'Prepare the subject_token (the token to exchange)')} done={!!subject}>
        <TokenPicker
          label="subject_token"
          value={subject}
          onChange={(raw) => setSubject(raw)}
          hint={t('ユーザーがログインしたときのアクセストークン。spa で orders スコープを付けてログインすると aud=orders-api のトークンになる', 'The access token from the user\'s login. Logging in with spa and the orders scope yields a token with aud=orders-api')}
        />
        {!findSubject(tokens, need) && (
          <Callout kind="info" title={t('この実験に合うトークンがウォレットにありません', 'No token in the wallet fits this experiment')}>
            <QuickLogin
              flow={NEED_LOGIN[need].flow}
              returnTo={RETURN_TO}
              clientId="spa"
              scope={NEED_LOGIN[need].scope}
              label={tr(NEED_LOGIN[need].label)}
              onTokens={(saved) => {
                const pick = saved.find((tok) => tok.kind === (need === 'spa-id' ? 'id_token' : 'access_token'));
                if (pick) setSubject(pick.raw);
              }}
            />
          </Callout>
        )}
      </Step>

      <Step n={2} title={t('交換リクエストを組み立てる', 'Build the exchange request')}>
        <div className="grid gap-3 md:grid-cols-3">
          <Field label={t('交換する側 (requester クライアント)', 'Exchanging side (requester client)')}>
            <Select value={requester} onChange={setRequester} options={REQUESTERS.map((c) => ({ value: c, label: `${c} — ${tr(CLIENTS[c].title)}` }))} />
          </Field>
          <Field label="subject_token_type">
            <Select value={subjectType} onChange={setSubjectType} options={TYPE_OPTIONS} />
          </Field>
          <Field label="requested_token_type">
            <Select value={requested} onChange={setRequested} options={TYPE_OPTIONS} />
          </Field>
        </div>
        {requesterInfo.type === 'confidential' && (
          <Field label={t('クライアント認証', 'Client authentication')}>
            <Select
              value={authMethod}
              onChange={(v) => setAuthMethod(v as ClientAuthMethod)}
              options={[
                { value: 'client_secret_basic', label: 'client_secret_basic' },
                { value: 'client_secret_post', label: 'client_secret_post' },
              ]}
            />
          </Field>
        )}
        <Field label={t('scope (requester のオプションスコープ)', 'scope (requester\'s optional scopes)')}>
          <Chips
            options={[...new Set([...requesterInfo.optionalScopes, 'inventory', 'offline_access', 'openid'])].map((s) => ({ value: s, title: SCOPE_INFO[s] && tr(SCOPE_INFO[s]) }))}
            selected={scope}
            onToggle={(s) => setScope(scope.includes(s) ? scope.filter((x) => x !== s) : [...scope, s])}
          />
        </Field>
        <Field label={t('audience (絞り込み先。複数可)', 'audience (narrowing target; multiple allowed)')}>
          <Chips options={AUDIENCES.map((a) => ({ value: a }))} selected={audience} onToggle={(a) => setAudience(audience.includes(a) ? audience.filter((x) => x !== a) : [...audience, a])} />
        </Field>
        <div className="space-y-1 rounded-md bg-slate-50 p-3 text-xs">
          <div className="font-semibold text-slate-600">{t('送信前の簡易チェック (playground の予想)', 'Quick pre-send check (playground\'s prediction)')}</div>
          {checks.map((c, i) => (
            <div key={i}>
              {c.ok ? '✅' : '❌'} {c.text}
            </div>
          ))}
        </div>
      </Step>

      <Step n={3} title={t(`${requester} がトークンエンドポイントに交換を要求する`, `${requester} requests an exchange at the token endpoint`)} done={issued.length > 0}>
        <HttpExchange
          spec={spec}
          sendLabel={t('交換する', 'Exchange')}
          onResponse={(entry, json) => {
            setLastStatus(entry.response?.status ?? 0);
            if (entry.response?.status !== 200) {
              setIssued([]);
              return;
            }
            setIssued(saveTokenResponse(json, { clientId: requester, via: 'token_exchange', parentId: subjectWallet?.id }));
          }}
        >
          {!subject && (
            <Callout kind="warn" title={t('subject_token が空です', 'subject_token is empty')}>
              {t(
                '先にステップ 1 で交換元のトークンを用意してください (「spa でログイン」を押して alice / alice でログイン)。',
                'First prepare the source token in step 1 (press "Log in with spa" and log in as alice / alice).',
              )}
            </Callout>
          )}
        </HttpExchange>
        {lastStatus !== null && (
          <div className="text-xs">
            {t('結果: ', 'Result: ')}
            {lastStatus === 200 ? t('✅ 成功', '✅ success') : `❌ ${lastStatus}`} / {t('予想: ', 'Expected: ')}
            {preset.ok ? t('✅ 成功', '✅ success') : t('❌ 拒否', '❌ rejected')}{' '}
            {(lastStatus === 200) === preset.ok ? <Badge color="green">{t('予想どおり', 'As expected')}</Badge> : <Badge color="amber">{t('予想と違う (条件を確認してみよう)', 'Unexpected (check the conditions)')}</Badge>}
          </div>
        )}
      </Step>

      {issuedMain && issuedPayload && subjectPayload && (
        <Step n={4} title={t('交換前後のトークンを比べる', 'Compare tokens before and after the exchange')} done>
          <TokenSummary raw={issuedMain.raw} />
          <ClaimDiff before={subjectPayload} after={issuedPayload} beforeLabel={t('subject_token (交換前)', 'subject_token (before)')} afterLabel={t('発行されたトークン (交換後)', 'Issued token (after)')} />
          {typeof issuedPayload.exp === 'number' && typeof subjectPayload.exp === 'number' && (
            <Callout kind={issuedPayload.exp <= subjectPayload.exp ? 'tip' : 'warn'}>
              {t(
                <>
                  exp: 交換後 {issuedPayload.exp <= subjectPayload.exp ? '≦' : '>'} 交換前 (差 {fmtDuration(subjectPayload.exp - issuedPayload.exp)})。
                  交換で有効期限を延ばせないよう、subject_token の exp で頭打ちになります。
                </>,
                <>
                  exp: after {issuedPayload.exp <= subjectPayload.exp ? '≤' : '>'} before (difference {fmtDuration(subjectPayload.exp - issuedPayload.exp)}).
                  It is capped at the subject_token's exp so that exchange cannot extend the lifetime.
                </>,
              )}
            </Callout>
          )}
          {issued.some((tok) => tok.kind === 'refresh_token') && (
            <Callout kind="keycloak">
              {t(
                <>
                  リフレッシュトークンも発行されました。<Link to="/inspect/sessions">セッション</Link> を開くと、同じユーザーセッション (sid は同じ) に orders-api のクライアントセッションが増えています。
                  元のアクセストークンを <Link to="/oidc/token-tools">失効 (revoke)</Link> すると、このリフレッシュトークンも連鎖して無効になります (orders-api のクライアントセッションが消え、リフレッシュは{' '}
                  <code>invalid_grant</code> "Session doesn't have required client")。
                </>,
                <>
                  A refresh token was issued too. Open <Link to="/inspect/sessions">Sessions</Link> to see an orders-api client session added to the same user session (same sid).
                  If you <Link to="/oidc/token-tools">revoke</Link> the original access token, this refresh token is invalidated as well (the orders-api client session disappears and refresh returns{' '}
                  <code>invalid_grant</code> "Session doesn't have required client").
                </>,
              )}
            </Callout>
          )}
          {issuedPayload.typ === 'Bearer' && (
            <div className="space-y-2">
              <div className="text-sm font-semibold text-slate-800">{t('交換したトークンで inventory-api を呼んでみる', 'Call inventory-api with the exchanged token')}</div>
              <HttpExchange
                spec={{
                  from: requester,
                  to: 'inventory-api',
                  label: t('交換したトークンで在庫 API を呼ぶ', 'Call the inventory API with the exchanged token'),
                  method: 'GET',
                  url: `${config.playgroundUrl}/mock/inventory-api/stock`,
                  headers: [{ key: 'Authorization', value: `Bearer ${issuedMain.raw}`, hint: t('交換で得たアクセストークン', 'Access token obtained by exchange') }],
                }}
                sendLabel="GET /stock"
              />
            </div>
          )}
          <Button variant="secondary" small onClick={() => setSubject(issuedMain.raw)}>
            {t('このトークンを subject_token にしてさらに交換する', 'Use this token as subject_token and exchange again')}
          </Button>
        </Step>
      )}

      <Callout kind="keycloak" title={t('管理コンソールで見るところ', 'Where to look in the admin console')}>
        {t(
          <ul>
            <li>Clients → orders-api → Settings → Capability config の「Standard token exchange」スイッチ</li>
            <li>Clients → orders-api → Advanced → OpenID Connect Compatibility Modes の「Allow refresh token in Standard Token Exchange」</li>
            <li>Clients → orders-api → Client scopes (inventory がオプションスコープ) / Client scopes → inventory → Mappers (audience)</li>
            <li>Clients → orders-api → Client scopes → Evaluate で、交換後のトークンの中身を事前に確認できる</li>
          </ul>,
          <ul>
            <li>The "Standard token exchange" switch in Clients → orders-api → Settings → Capability config</li>
            <li>"Allow refresh token in Standard Token Exchange" in Clients → orders-api → Advanced → OpenID Connect Compatibility Modes</li>
            <li>Clients → orders-api → Client scopes (inventory is an optional scope) / Client scopes → inventory → Mappers (audience)</li>
            <li>Clients → orders-api → Client scopes → Evaluate lets you preview the exchanged token's contents</li>
          </ul>,
        )}
      </Callout>
    </Page>
  );
}
