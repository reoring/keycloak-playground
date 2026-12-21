import { useEffect, useState, type ReactNode } from 'react';
import { HttpExchange } from '../components/HttpExchange';
import { QuickLogin } from '../components/QuickLogin';
import { SequenceDiagram } from '../components/SequenceDiagram';
import { TokenPicker, TokenSummary } from '../components/TokenPicker';
import { TraceDetail } from '../components/TracePanel';
import { Badge, Callout, Card, Expectation, Field, inputClass, Page, Section, Step } from '../components/ui';
import { config } from '../lib/config';
import { responseJson, type RequestSpec, type Row } from '../lib/http';
import { audOf, decodeJwt } from '../lib/jwt';
import { t, tr, type Text } from '../lib/i18n';
import { Link } from '../lib/router';
import { newRunId, useTrace, type TraceEntry } from '../lib/trace';
import { useWallet, wallet, type WalletToken } from '../lib/wallet';

const RETURN_TO = '/sts/chain';

type Strategy = 'exchange' | 'forward';
type Validation = 'local' | 'introspect';
type Check = { name: string; ok: boolean; detail: string };
type Prediction = { ok: boolean; text: ReactNode } | null;

const PRESETS: Array<{ id: string; title: Text; strategy: Strategy; scope: string; audience: string }> = [
  { id: 'exchange', title: { ja: '交換する (正しい設計)', en: 'Exchange (correct design)' }, strategy: 'exchange', scope: 'inventory', audience: 'inventory-api' },
  { id: 'forward', title: { ja: 'そのまま転送 (アンチパターン)', en: 'Forward as-is (anti-pattern)' }, strategy: 'forward', scope: 'inventory', audience: 'inventory-api' },
  { id: 'billing', title: { ja: 'audience=billing-api', en: 'audience=billing-api' }, strategy: 'exchange', scope: 'inventory', audience: 'billing-api' },
  { id: 'no-scope', title: { ja: 'scope 空 + audience=inventory-api', en: 'empty scope + audience=inventory-api' }, strategy: 'exchange', scope: '', audience: 'inventory-api' },
];

function latestSpaOrdersToken(tokens: WalletToken[]): WalletToken | undefined {
  return tokens
    .filter((t) => t.clientId === 'spa' && t.via !== 'DPoP')
    .reverse()
    .find((t) => t.kind === 'access_token' && audOf(decodeJwt(t.raw)?.payload).includes('orders-api'));
}

function rolesOf(payload: Record<string, unknown> | undefined, client: string): string[] {
  const ra = payload?.resource_access as Record<string, { roles?: string[] }> | undefined;
  return ra?.[client]?.roles ?? [];
}

/** 今の設定で何が起きるか (このレルムで確認済みの挙動だけを予想する) */
function predict(payload: Record<string, unknown> | undefined, strategy: Strategy, scope: string, audience: string): Prediction {
  if (!payload) return null;
  if (typeof payload.exp === 'number' && payload.exp * 1000 < Date.now()) {
    return { ok: false, text: t('401 (orders-api)。トークンの exp が過ぎている。spa でログインし直そう', '401 (orders-api). The token\'s exp has passed. Log in again with spa') };
  }
  const aud = audOf(payload);
  if (!aud.includes('orders-api')) {
    return {
      ok: false,
      text: t(
        `401 invalid_token (orders-api)。aud=[${aud.join(', ')}] に orders-api がない。spa で orders スコープを付けずにログインしたトークンは orders-api 宛てではない`,
        `401 invalid_token (orders-api). aud=[${aud.join(', ')}] does not include orders-api. A token from logging in with spa without the orders scope is not addressed to orders-api`,
      ),
    };
  }
  if (!rolesOf(payload, 'orders-api').includes('order.read')) {
    return { ok: false, text: t('403 insufficient_scope (orders-api)。resource_access.orders-api.roles に order.read がない', '403 insufficient_scope (orders-api). resource_access.orders-api.roles lacks order.read') };
  }
  if (strategy === 'forward') {
    return {
      ok: false,
      text: t(
        <>
          502 <code className="font-mono">downstream_failed</code>。orders-api 自身の検証は通るが、受け取ったトークン (aud=[orders-api]) をそのまま渡された inventory-api が
          「aud に inventory-api が含まれない」として 401 を返す (introspect ならイントロスペクションが active: false)
        </>,
        <>
          502 <code className="font-mono">downstream_failed</code>. orders-api's own validation passes, but inventory-api, handed the received token (aud=[orders-api]) as-is,
          returns 401 because "aud does not include inventory-api" (with introspect, introspection returns active: false)
        </>,
      ),
    };
  }
  const scopes = scope.split(/[\s,]+/).filter(Boolean);
  const auds = audience.split(/[\s,]+/).filter(Boolean);
  if (scopes.some((s) => s !== 'inventory')) return null;
  const unavailable = auds.filter((a) => !(a === 'inventory-api' && scopes.includes('inventory')));
  if (unavailable.length > 0 && unavailable.every((a) => a === 'billing-api' || a === 'inventory-api')) {
    return {
      ok: false,
      text: t(
        <>
          502 <code className="font-mono">token_exchange_failed</code>。Keycloak が 400 invalid_request「Requested audience not available: {unavailable.length === 1 ? unavailable[0] : unavailable.join(' または ')}」を返す。
          {unavailable.includes('billing-api') && ' orders-api には billing-api 向けのクライアントスコープがないので、aud に billing-api を入れられない。'}
          {unavailable.includes('inventory-api') && ' audience は aud を絞り込むだけ。inventory-api を aud に加えるのは scope=inventory の役目。'}
        </>,
        <>
          502 <code className="font-mono">token_exchange_failed</code>. Keycloak returns 400 invalid_request "Requested audience not available: {unavailable.length === 1 ? unavailable[0] : unavailable.join(' or ')}".
          {unavailable.includes('billing-api') && ' orders-api has no client scope for billing-api, so billing-api cannot be put in aud.'}
          {unavailable.includes('inventory-api') && ' audience only narrows aud. Adding inventory-api to aud is the job of scope=inventory.'}
        </>,
      ),
    };
  }
  if (unavailable.length > 0) return null;
  if (!scopes.includes('inventory')) {
    return {
      ok: false,
      text: t(
        <>
          502 <code className="font-mono">downstream_failed</code>。交換自体は成功するが、scope も audience もないので aud のないトークンが発行され、inventory-api が 401 を返す
        </>,
        <>
          502 <code className="font-mono">downstream_failed</code>. The exchange itself succeeds, but with neither scope nor audience a token without aud is issued, and inventory-api returns 401
        </>,
      ),
    };
  }
  return { ok: true, text: t('200。orders-api が inventory-api 宛て (aud=inventory-api, azp=orders-api) のトークンに交換し、注文一覧 + 在庫が返る', '200. orders-api exchanges it for a token addressed to inventory-api (aud=inventory-api, azp=orders-api), and the order list + inventory are returned') };
}

/** トレースのリクエストから、その区間で運ばれたトークンを取り出す */
function carriedToken(e: TraceEntry): { how: string; raw: string } | null {
  const auth = Object.entries(e.request?.headers ?? {}).find(([k]) => k.toLowerCase() === 'authorization')?.[1];
  const bearer = auth?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (bearer) return { how: 'Authorization: Bearer', raw: bearer.trim() };
  const body = e.request?.body;
  if (!body) return null;
  const p = new URLSearchParams(body);
  const subject = p.get('subject_token');
  if (subject) return { how: t('subject_token (交換元)', 'subject_token (exchange source)'), raw: subject };
  const token = p.get('token');
  if (token) return { how: t('token (問い合わせ対象)', 'token (introspected)'), raw: token };
  return null;
}

function HopResult({ entry }: { entry: TraceEntry }) {
  const json = responseJson(entry);
  if (!json) return <span className="text-slate-400">—</span>;
  const checks = Array.isArray(json.checks) ? (json.checks as Check[]) : [];
  return (
    <div className="space-y-1">
      {typeof json.access_token === 'string' && (
        <div>
          <div className="text-[11px] font-semibold text-emerald-700">{t('発行されたトークン:', 'Issued token:')}</div>
          <TokenSummary raw={json.access_token} />
        </div>
      )}
      {'active' in json && <Badge color={json.active === true ? 'green' : 'red'}>active: {String(json.active)}</Badge>}
      {typeof json.error === 'string' && (
        <div className="text-rose-700">
          <code className="font-mono">{json.error}</code> {String(json.error_description ?? json.message ?? '')}
        </div>
      )}
      {typeof json.error !== 'string' && typeof json.message === 'string' && <div className="text-emerald-700">{json.message}</div>}
      {checks.map((c, i) => (
        <div key={i} className={c.ok ? 'text-slate-600' : 'font-semibold text-rose-700'}>
          {c.ok ? '✅' : '❌'} {c.name}: {c.detail}
        </div>
      ))}
    </div>
  );
}

function ArchitectureDiagram({ strategy, validation }: { strategy: Strategy; validation: Validation }) {
  const exchange = strategy === 'exchange';
  const downColor = exchange ? '#059669' : '#e11d48';
  const box = (x: number, y: number, title: string, sub: string, fill: string, stroke: string) => (
    <g>
      <rect x={x} y={y} width={150} height={48} rx={8} fill={fill} stroke={stroke} />
      <text x={x + 75} y={y + 21} textAnchor="middle" fontSize={13} fontWeight={700} fill="#1e293b">
        {title}
      </text>
      <text x={x + 75} y={y + 38} textAnchor="middle" fontSize={10} fill="#475569">
        {sub}
      </text>
    </g>
  );
  return (
    <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white p-2">
      <svg viewBox="0 0 680 250" className="mx-auto h-auto w-full max-w-[680px] font-sans">
        <defs>
          <marker id="chain-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" fill="context-stroke" />
          </marker>
        </defs>
        {box(265, 10, 'Keycloak', t('IdP + STS (トークン交換)', 'IdP + STS (token exchange)'), '#eef2ff', '#a5b4fc')}
        {box(20, 180, 'spa', t('ブラウザ (alice / bob)', 'Browser (alice / bob)'), '#e0f2fe', '#7dd3fc')}
        {box(265, 180, 'orders-api', t('注文 API (交換する側)', 'Orders API (exchanger)'), '#fef3c7', '#fcd34d')}
        {box(510, 180, 'inventory-api', t('在庫 API', 'Inventory API'), '#ffedd5', '#fdba74')}
        {/* spa ↔ Keycloak: ログイン */}
        <line x1={110} y1={180} x2={265} y2={50} stroke="#64748b" strokeWidth={1.5} markerEnd="url(#chain-arrow)" />
        <text x={24} y={118} fontSize={10} fill="#475569">
          {t('① ログイン', '① Log in')}
        </text>
        <text x={24} y={132} fontSize={10} fill="#475569">
          (scope=openid orders)
        </text>
        {/* spa → orders-api */}
        <line x1={170} y1={204} x2={263} y2={204} stroke="#334155" strokeWidth={1.6} markerEnd="url(#chain-arrow)" />
        <text x={216} y={198} textAnchor="middle" fontSize={10} fill="#334155">
          ② Bearer
        </text>
        <text x={216} y={222} textAnchor="middle" fontSize={10} fill="#334155">
          aud=orders-api
        </text>
        {/* orders-api ↔ Keycloak: 交換 */}
        <line
          x1={330}
          y1={180}
          x2={330}
          y2={60}
          stroke={exchange ? '#4f46e5' : '#cbd5e1'}
          strokeWidth={1.6}
          strokeDasharray={exchange ? undefined : '4 4'}
          markerEnd="url(#chain-arrow)"
        />
        <line
          x1={360}
          y1={60}
          x2={360}
          y2={178}
          stroke={exchange ? '#4f46e5' : '#cbd5e1'}
          strokeWidth={1.6}
          strokeDasharray="5 4"
          markerEnd="url(#chain-arrow)"
        />
        <text x={372} y={115} fontSize={10} fill={exchange ? '#4338ca' : '#94a3b8'}>
          ③ token-exchange
        </text>
        <text x={372} y={130} fontSize={10} fill={exchange ? '#4338ca' : '#94a3b8'}>
          {exchange ? 'subject_token → aud=inventory-api' : t('(forward では呼ばない)', '(not called in forward)')}
        </text>
        {/* orders-api → inventory-api */}
        <line x1={415} y1={204} x2={508} y2={204} stroke={downColor} strokeWidth={1.8} markerEnd="url(#chain-arrow)" />
        <text x={462} y={198} textAnchor="middle" fontSize={10} fill={downColor}>
          ④ Bearer
        </text>
        <text x={462} y={222} textAnchor="middle" fontSize={10} fill={downColor}>
          {exchange ? 'aud=inventory-api' : t('aud=orders-api のまま', 'still aud=orders-api')}
        </text>
        {validation === 'introspect' && (
          <>
            <line x1={560} y1={180} x2={415} y2={45} stroke="#0284c7" strokeWidth={1.2} strokeDasharray="2 3" markerEnd="url(#chain-arrow)" />
            <text x={520} y={100} fontSize={10} fill="#0284c7">
              {t('イントロスペクション', 'Introspection')}
            </text>
            <text x={200} y={160} fontSize={10} fill="#0284c7">
              {t('各 API が Keycloak に active か問い合わせる', 'Each API asks Keycloak whether the token is active')}
            </text>
          </>
        )}
      </svg>
    </div>
  );
}

export function Chain() {
  const tokens = useWallet();
  const trace = useTrace();
  const [subject, setSubject] = useState(() => latestSpaOrdersToken(wallet.all())?.raw ?? '');
  const [strategy, setStrategy] = useState<Strategy>('exchange');
  const [scope, setScope] = useState('inventory');
  const [audience, setAudience] = useState('inventory-api');
  const [validation, setValidation] = useState<Validation>('local');
  const [runId, setRunId] = useState(newRunId);
  const [lastRunId, setLastRunId] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<{ status: number; json: Record<string, unknown> | undefined; prediction: Prediction } | null>(null);
  const [selectedId, setSelectedId] = useState<string | undefined>();

  // ログインから戻ってウォレットにトークンが増えたとき、subject が空なら選び直す
  useEffect(() => {
    if (!subject) {
      const t = latestSpaOrdersToken(tokens);
      if (t) setSubject(t.raw);
    }
  }, [tokens, subject]);

  const payload = decodeJwt(subject)?.payload;
  const prediction = predict(payload, strategy, scope, audience);
  const base = `${config.playgroundUrl}/mock/orders-api/orders`;

  const params: Row[] = [
    { key: 'strategy', value: strategy, hint: t('orders-api が inventory-api を呼ぶときのやり方。exchange = Keycloak でトークン交換 / forward = 受け取ったトークンをそのまま転送', 'How orders-api calls inventory-api. exchange = token exchange at Keycloak / forward = pass the received token as-is') },
    ...(strategy === 'exchange'
      ? [
          { key: 'scope', value: scope, hint: t('交換リクエストの scope。orders-api のオプションスコープ inventory を足すと aud に inventory-api が加わる (空文字 = scope を送らない)', 'scope of the exchange request. Adding orders-api\'s optional scope inventory adds inventory-api to aud (empty = scope not sent)') },
          { key: 'audience', value: audience, hint: t('交換リクエストの audience (カンマ区切りで複数)。aud を絞り込むだけで、増やすことはできない (空 = 送らない)', 'audience of the exchange request (comma-separated for multiple). It only narrows aud and cannot add to it (empty = not sent)') },
        ]
      : []),
    { key: 'validation', value: validation, hint: t('local = JWKS で署名 + iss/exp/typ/aud を自分で検証 / introspect = Keycloak に active か問い合わせる。下流の inventory-api にも同じ方式が伝わる', 'local = verify signature via JWKS + check iss/exp/typ/aud yourself / introspect = ask Keycloak whether active. The same mode is passed on to downstream inventory-api') },
  ];
  const spec: RequestSpec = {
    from: 'spa',
    to: 'orders-api',
    label: t(`注文一覧を取得 (strategy=${strategy}, validation=${validation})`, `Get order list (strategy=${strategy}, validation=${validation})`),
    method: 'GET',
    url: base,
    headers: [{ key: 'Authorization', value: `Bearer ${subject}`, hint: t('spa がログインで得たアクセストークン (aud=orders-api)', 'Access token spa got at login (aud=orders-api)') }],
    params,
  };

  const writeRoles = rolesOf(payload, 'orders-api');
  const createSpec: RequestSpec = {
    from: 'spa',
    to: 'orders-api',
    label: t(`注文を作成 (order.write が必要, validation=${validation})`, `Create order (requires order.write, validation=${validation})`),
    method: 'POST',
    url: `${base}?validation=${validation}`,
    headers: [{ key: 'Authorization', value: `Bearer ${subject}`, hint: t('今選んでいる spa のアクセストークン。alice / bob どちらのものかで結果が変わる', 'The currently selected spa access token. The result depends on whether it is alice\'s or bob\'s') }],
  };

  const runEntries = lastRunId ? trace.filter((e) => e.runId === lastRunId) : [];
  const selected = runEntries.find((e) => e.id === selectedId);
  const exchangeInfo = lastResult?.json?.exchange as Record<string, unknown> | undefined;

  function applyPreset(p: (typeof PRESETS)[number]) {
    setStrategy(p.strategy);
    setScope(p.scope);
    setAudience(p.audience);
  }

  return (
    <Page
      title={t('マイクロサービス連鎖', 'Microservice chain')}
      lead={t(
        <>
          <p>
            spa → <strong>orders-api</strong> → <strong>inventory-api</strong> と API が API を呼ぶとき、orders-api は受け取ったユーザーのトークンを下流へどう渡すべきか。
            これがトークン交換 (RFC 8693) が存在する理由です。Keycloak は IdP であると同時に <strong>STS</strong> として、orders-api の求めに応じて「inventory-api 宛てのトークン」を発行します。
          </p>
          <p>
            受け取ったトークン (aud=orders-api) をそのまま転送すると、inventory-api は「自分宛てではない」と拒否すべきです。仮に aud を見ない API だったとしても、
            orders-api 宛ての権限を持ったトークンがあちこちに流れ、漏れたときの被害が広がります。交換すれば、下流ごとに宛先と権限を絞ったトークンになります。
          </p>
        </>,
        <>
          <p>
            When APIs call APIs, as in spa → <strong>orders-api</strong> → <strong>inventory-api</strong>, how should orders-api pass the user's token it received downstream?
            This is why token exchange (RFC 8693) exists. Keycloak acts not only as an IdP but also as an <strong>STS</strong>, issuing "a token addressed to inventory-api" at orders-api's request.
          </p>
          <p>
            If the received token (aud=orders-api) is forwarded as-is, inventory-api should reject it as "not addressed to me". Even if the API ignored aud,
            tokens carrying orders-api permissions would spread everywhere, widening the damage if one leaks. With exchange, each downstream gets a token with a narrowed audience and permissions.
          </p>
        </>,
      )}
    >
      <ArchitectureDiagram strategy={strategy} validation={validation} />

      <Step n={1} title={t('subject token: spa のアクセストークン (aud=orders-api) を用意する', 'subject token: prepare a spa access token (aud=orders-api)')} done={!!payload && audOf(payload).includes('orders-api')}>
        <TokenPicker
          label={t('spa → orders-api に送るトークン', 'Token sent from spa → orders-api')}
          value={subject}
          onChange={(raw) => setSubject(raw)}
          kinds={['access_token']}
          hint={t('spa で orders スコープを付けてログインしたアクセストークン。orders スコープのオーディエンスマッパーで aud=orders-api になる', 'An access token from logging in with spa and the orders scope. The orders scope\'s audience mapper makes it aud=orders-api')}
        />
        {!latestSpaOrdersToken(tokens) && (
          <Callout kind="info" title={t('orders-api 宛ての spa トークンがウォレットにありません', 'No spa token addressed to orders-api in the wallet')}>
            {t(<>下のボタンで spa としてログインすると、aud=orders-api のアクセストークンが自動で選ばれます。</>, <>Log in as spa with the button below and an aud=orders-api access token is selected automatically.</>)}
          </Callout>
        )}
        <div className="space-y-2">
          <QuickLogin
            flow="chain-login"
            returnTo={RETURN_TO}
            clientId="spa"
            scope="openid orders"
            label={t('spa でログイン (orders-api 宛てのトークン)', 'Log in with spa (token for orders-api)')}
            onTokens={(saved) => {
              const t = saved.find((x) => x.kind === 'access_token');
              if (t) setSubject(t.raw);
            }}
          />
          <QuickLogin
            flow="chain-login-plain"
            returnTo={RETURN_TO}
            clientId="spa"
            scope="openid"
            label={t('orders スコープなしでログイン (401 の実験用)', 'Log in without the orders scope (for the 401 experiment)')}
            onTokens={(saved) => {
              const t = saved.find((x) => x.kind === 'access_token');
              if (t) setSubject(t.raw);
            }}
          />
        </div>
      </Step>

      <Step n={2} title={t('orders-api の振る舞いを選ぶ', 'Choose orders-api\'s behavior')}>
        <div className="grid gap-2 md:grid-cols-4">
          {PRESETS.map((p) => {
            const active = p.strategy === strategy && (p.strategy === 'forward' || (p.scope === scope && p.audience === audience));
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => applyPreset(p)}
                className={`rounded-lg border p-2.5 text-left text-xs transition-colors ${active ? 'border-indigo-500 bg-indigo-50 ring-1 ring-indigo-500' : 'border-slate-200 bg-white hover:border-indigo-300'}`}
              >
                <span className="font-semibold text-slate-800">{tr(p.title)}</span>
              </button>
            );
          })}
        </div>
        <div className="grid gap-3 md:grid-cols-2">
          <Field label={t('orders-api の戦略 (strategy)', 'orders-api strategy')}>
            <div className="space-y-1 text-xs">
              <label className="flex items-start gap-1.5">
                <input type="radio" checked={strategy === 'exchange'} onChange={() => setStrategy('exchange')} />
                <span>
                  {t(
                    <><strong>exchange</strong> — トークン交換する。orders-api が Keycloak に subject_token を渡し、inventory-api 宛てのトークンをもらう</>,
                    <><strong>exchange</strong> — exchange the token. orders-api hands the subject_token to Keycloak and gets a token addressed to inventory-api</>,
                  )}
                </span>
              </label>
              <label className="flex items-start gap-1.5">
                <input type="radio" checked={strategy === 'forward'} onChange={() => setStrategy('forward')} />
                <span>
                  {t(
                    <><strong>forward</strong> — 受け取ったトークンをそのまま転送 <Badge color="red">アンチパターン</Badge></>,
                    <><strong>forward</strong> — pass the received token through as-is <Badge color="red">anti-pattern</Badge></>,
                  )}
                </span>
              </label>
            </div>
          </Field>
          <Field label={t('トークンの検証方式 (validation)', 'Token validation method')}>
            <div className="space-y-1 text-xs">
              <label className="flex items-start gap-1.5">
                <input type="radio" checked={validation === 'local'} onChange={() => setValidation('local')} />
                <span>
                  {t(
                    <><strong>local</strong> — JWKS の公開鍵で署名を検証し、iss / exp / typ / aud を自分で確認。Keycloak に問い合わせないので速いが、失効やログアウトには気付けない</>,
                    <><strong>local</strong> — verify the signature with the JWKS public key and check iss / exp / typ / aud yourself. Fast since Keycloak is not queried, but revocation and logout go unnoticed</>,
                  )}
                </span>
              </label>
              <label className="flex items-start gap-1.5">
                <input type="radio" checked={validation === 'introspect'} onChange={() => setValidation('introspect')} />
                <span>
                  {t(
                    <><strong>introspect</strong> — リクエストごとに Keycloak のイントロスペクションで active か問い合わせる。ログアウト・失効を即座に反映できるが、毎回 Keycloak を呼ぶ</>,
                    <><strong>introspect</strong> — ask Keycloak's introspection whether the token is active on every request. Reflects logout/revocation immediately, but calls Keycloak every time</>,
                  )}
                </span>
              </label>
            </div>
          </Field>
        </div>
        {strategy === 'exchange' && (
          <div className="grid gap-3 md:grid-cols-2">
            <Field label={t('交換の scope', 'Exchange scope')} hint={t('既定 inventory。空にすると scope を送らない', 'Default inventory. Leave empty to not send scope')}>
              <input className={inputClass} value={scope} onChange={(e) => setScope(e.target.value)} />
            </Field>
            <Field label={t('交換の audience', 'Exchange audience')} hint={t('既定 inventory-api。カンマ区切りで複数、空なら送らない', 'Default inventory-api. Comma-separated for multiple; empty = not sent')}>
              <input className={inputClass} value={audience} onChange={(e) => setAudience(e.target.value)} />
            </Field>
          </div>
        )}
        {prediction ? (
          <Expectation ok={prediction.ok}>{prediction.text}</Expectation>
        ) : payload ? (
          <Callout kind="info">{t('この組み合わせは playground では予想していません。送って確かめてみよう。', 'The playground has no prediction for this combination. Send it and see.')}</Callout>
        ) : null}
        {validation === 'introspect' && (
          <Callout kind="keycloak">
            {t(<>
            Keycloak のイントロスペクションは、問い合わせたクライアントが<strong>トークンの aud に含まれるときだけ</strong> <code>active: true</code> を返します。
            orders-api は aud=orders-api のトークンを、inventory-api は交換後の aud=inventory-api のトークンを問い合わせるので両方 active になります。
            forward だと inventory-api が aud=orders-api のトークンを問い合わせることになり <code>active: false</code> です。
            </>, <>
            Keycloak introspection returns <code>active: true</code> <strong>only when the querying client is in the token's aud</strong>.
            orders-api queries its aud=orders-api token and inventory-api queries the exchanged aud=inventory-api token, so both are active.
            With forward, inventory-api ends up querying an aud=orders-api token, giving <code>active: false</code>.
            </>)}
          </Callout>
        )}
      </Step>

      <Step n={3} title={t('spa が orders-api を呼ぶ', 'spa calls orders-api')} done={lastResult?.status === 200}>
        <HttpExchange
          spec={spec}
          runId={runId}
          disabled={!subject}
          sendLabel="GET /orders"
          onResponse={(entry, json) => {
            setLastRunId(runId);
            setRunId(newRunId());
            setSelectedId(undefined);
            setLastResult({ status: entry.response?.status ?? 0, json, prediction });
          }}
        >
          <p className="text-xs text-slate-500">
            {t(<>
            ヘッダー <code className="font-mono">X-Playground-Run: {runId.slice(0, 8)}…</code> を付けて送るので、orders-api の内部で起きた通信 (交換・転送・イントロスペクション)
            も同じ実行としてトレースにまとまります。送るたびに新しい ID になります。
            </>, <>
            The request carries the header <code className="font-mono">X-Playground-Run: {runId.slice(0, 8)}…</code>, so calls made inside orders-api (exchange, forwarding, introspection)
            are grouped in the trace as the same run. Each send gets a new ID.
            </>)}
          </p>
        </HttpExchange>
        {lastResult && (
          <div className="space-y-1 text-xs">
            <div>
              {t('結果', 'Result')}: {lastResult.status === 200 ? '✅ 200' : `❌ ${lastResult.status} ${String(lastResult.json?.error ?? '')}`}
              {lastResult.prediction && (
                <>
                  {' '}
                  / {t('予想', 'Prediction')}: {lastResult.prediction.ok ? t('✅ 成功', '✅ success') : t('❌ 拒否', '❌ rejected')}{' '}
                  {(lastResult.status === 200) === lastResult.prediction.ok ? <Badge color="green">{t('予想どおり', 'As predicted')}</Badge> : <Badge color="amber">{t('予想と違う (条件を確認してみよう)', 'Differs from prediction (check the conditions)')}</Badge>}
                </>
              )}
            </div>
            {typeof exchangeInfo?.error_description === 'string' && (
              <div className="text-rose-700">
                {t(
                  <>Keycloak の交換エラー: {String(exchangeInfo.status)} <code className="font-mono">{String(exchangeInfo.error)}</code> 「{exchangeInfo.error_description}」</>,
                  <>Keycloak exchange error: {String(exchangeInfo.status)} <code className="font-mono">{String(exchangeInfo.error)}</code> "{exchangeInfo.error_description}"</>,
                )}
              </div>
            )}
          </div>
        )}
      </Step>

      {runEntries.length > 0 && (
        <Step n={4} title={t('何が起きたか: シーケンス図と各区間のトークン', 'What happened: sequence diagram and tokens per hop')} done>
          <p className="text-xs text-slate-600">{t('矢印をクリックすると、その通信の中身 (リクエスト / レスポンス) を表示します。', 'Click an arrow to show that call\'s contents (request / response).')}</p>
          <SequenceDiagram entries={runEntries} selectedId={selectedId} onSelect={(e) => setSelectedId(e.id === selectedId ? undefined : e.id)} />
          {selected && (
            <Card>
              <div className="mb-2 text-sm font-semibold text-slate-800">
                {selected.from} → {selected.to}: {selected.label}
              </div>
              <TraceDetail entry={selected} />
            </Card>
          )}
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-left text-slate-500">
                <th className="w-40 py-1">{t('区間', 'Hop')}</th>
                <th className="py-1">{t('運んだトークン', 'Token carried')}</th>
                <th className="py-1">{t('結果 / 受け手の検証 (checks)', 'Result / receiver checks')}</th>
              </tr>
            </thead>
            <tbody>
              {runEntries.map((e) => {
                const carried = carriedToken(e);
                return (
                  <tr key={e.id} className={`border-b border-slate-100 align-top ${selectedId === e.id ? 'bg-amber-50' : ''}`} onClick={() => setSelectedId(e.id)}>
                    <td className="py-1.5 pr-2">
                      <div className="font-mono font-semibold">
                        {e.from} → {e.to}
                      </div>
                      <div className="text-slate-500">{e.label}</div>
                      <div className="mt-0.5">{e.response ? <Badge color={e.response.status < 300 ? 'green' : e.response.status < 500 ? 'amber' : 'red'}>{e.response.status}</Badge> : <Badge color="red">{t('応答なし', 'No response')}</Badge>}</div>
                    </td>
                    <td className="py-1.5 pr-2">
                      {carried ? (
                        <>
                          <div className="text-[11px] text-slate-500">{carried.how}</div>
                          <TokenSummary raw={carried.raw} />
                        </>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                    <td className="py-1.5">
                      <HopResult entry={e} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <Callout kind="tip" title={t('見比べるところ', 'What to compare')}>
            {t(<><ul>
              <li>exchange: spa → orders-api のトークンは azp=spa / aud=orders-api、orders-api → inventory-api のトークンは azp=orders-api / aud=inventory-api。sub (alice) は同じ</li>
              <li>交換後のトークンの scope は <code>inventory</code> だけ。orders-api 宛ての権限 (order.read) は下流に流れない</li>
              <li>forward: inventory-api の checks で aud が ❌ (aud=[orders-api] に inventory-api が含まれない)</li>
              <li>introspect にすると、orders-api と inventory-api がそれぞれ Keycloak に問い合わせる矢印が増える</li>
            </ul></>, <><ul>
              <li>exchange: the spa → orders-api token has azp=spa / aud=orders-api; the orders-api → inventory-api token has azp=orders-api / aud=inventory-api. sub (alice) is the same</li>
              <li>The exchanged token's scope is only <code>inventory</code>. Permissions for orders-api (order.read) do not flow downstream</li>
              <li>forward: aud is ❌ in inventory-api's checks (aud=[orders-api] does not include inventory-api)</li>
              <li>With introspect, arrows appear for orders-api and inventory-api each querying Keycloak</li>
            </ul></>)}
          </Callout>
        </Step>
      )}

      <Callout kind="tip" title={t('試してみよう', 'Try it')}>
        {t(<><ul>
          <li>
            「交換する」で送る → 200。注文一覧と在庫 (inventory) が返る
          </li>
          <li>
            「そのまま転送」→ 502 <code>downstream_failed</code>。inventory-api の checks: aud=[orders-api] に inventory-api が含まれない
          </li>
          <li>
            audience を <code>billing-api</code> にする → 502 <code>token_exchange_failed</code>、Keycloak は「Requested audience not available: billing-api」
          </li>
          <li>
            scope を空、audience=inventory-api にする → 502、「Requested audience not available: inventory-api」(audience は絞り込むだけ)
          </li>
          <li>
            「orders スコープなしでログイン」したトークンで送る → orders-api 自身が 401 (aud に orders-api がない)
          </li>
        </ul></>, <><ul>
          <li>Send with "Exchange" → 200. The order list and inventory are returned</li>
          <li>
            "Forward as-is" → 502 <code>downstream_failed</code>. inventory-api's checks: aud=[orders-api] does not include inventory-api
          </li>
          <li>
            Set audience to <code>billing-api</code> → 502 <code>token_exchange_failed</code>; Keycloak says "Requested audience not available: billing-api"
          </li>
          <li>
            Empty scope, audience=inventory-api → 502, "Requested audience not available: inventory-api" (audience only narrows)
          </li>
          <li>
            Send with a token from "Log in without the orders scope" → orders-api itself returns 401 (orders-api not in aud)
          </li>
        </ul></>)}
      </Callout>

      <Section title={t('ログアウト後の違い: ローカル検証 vs イントロスペクション', 'After logout: local validation vs introspection')}>
        <p className="text-sm text-slate-600">
          {t(<>アクセストークンは自己完結した JWT なので、署名と exp を見るだけのローカル検証では、ユーザーがログアウトしても<strong>exp まで (既定 300 秒) は受け入れ続けます</strong>。
          イントロスペクションは Keycloak にセッションの状態を問い合わせるので、ログアウト済みのトークンには <code className="font-mono">active: false</code> が返ります。</>, <>Access tokens are self-contained JWTs, so local validation that only checks the signature and exp <strong>keeps accepting them until exp (300 seconds by default)</strong> even after the user logs out.
          Introspection asks Keycloak for the session state, so a logged-out token gets <code className="font-mono">active: false</code>.</>)}
        </p>
        <ol className="list-decimal space-y-1 pl-5 text-sm text-slate-700">
          {t(<><li>Step 2 で validation=local / exchange にして送る → 200</li>
          <li>
            <Link className="text-indigo-600 underline" to="/oidc/logout">
              ログアウト
            </Link>{' '}
            で spa のセッションを終了する (ウォレットのアクセストークンは手元に残る)。戻ってきたら Step 1 で同じトークンを選ぶ
          </li>
          <li>
            validation=local のまま同じトークンで送る → orders-api の checks は<strong>全部 ✅</strong> (受け入れてしまう)。ただし続くトークン交換で Keycloak が 400 invalid_request「Invalid token」を返し、502{' '}
            <code className="font-mono">token_exchange_failed</code> になる。STS を経由する構成なら、交換の時点でログアウト済みに気付ける
          </li>
          <li>
            validation=introspect にして送る → orders-api が 401 <code className="font-mono">invalid_token</code>「Token is not active」(イントロスペクションが active: false)
          </li>
          <li>下流を呼ばない API (下の POST /orders、bob のトークン) で比べると、local は 201 のまま、introspect は 401 になる</li></>, <><li>In Step 2, set validation=local / exchange and send → 200</li>
          <li>
            End the spa session via{' '}
            <Link className="text-indigo-600 underline" to="/oidc/logout">
              Logout
            </Link>{' '}
            (the wallet keeps the access token). When you come back, pick the same token in Step 1
          </li>
          <li>
            Send the same token with validation=local → orders-api's checks are <strong>all ✅</strong> (it accepts it). But the following token exchange gets 400 invalid_request "Invalid token" from Keycloak, resulting in 502{' '}
            <code className="font-mono">token_exchange_failed</code>. In a setup that goes through the STS, the logout is noticed at exchange time
          </li>
          <li>
            Switch to validation=introspect and send → orders-api returns 401 <code className="font-mono">invalid_token</code> "Token is not active" (introspection says active: false)
          </li>
          <li>Comparing with an API that doesn't call downstream (POST /orders below, bob's token): local stays 201, introspect becomes 401</li></>)}
        </ol>
        <div className="grid gap-2 md:grid-cols-2">
          <Expectation ok={true}>{t('ログアウト後でも local 検証は署名・iss・exp・typ・aud がすべて正しいので通す (exp まで)', 'Even after logout, local validation passes it since signature, iss, exp, typ and aud are all valid (until exp)')}</Expectation>
          <Expectation ok={false}>{t('ログアウト後に introspect → 401 invalid_token (active: false)', 'introspect after logout → 401 invalid_token (active: false)')}</Expectation>
        </div>
        <Callout kind="keycloak">
          {t(<>ローカル検証の「ログアウトに気付けない時間」を短くするのが Access Token Lifespan (このレルムは 300 秒) です。即時性が必要な API だけイントロスペクションを使う、
          という使い分けが一般的です。セッションの状態は{' '}
          <Link className="text-indigo-600 underline" to="/inspect/sessions">
            セッション
          </Link>{' '}
          画面で確認できます。</>, <>Access Token Lifespan (300 seconds in this realm) is what shortens local validation's "window where logout goes unnoticed". A common approach is to use introspection
          only for APIs that need immediacy. You can check session state on the{' '}
          <Link className="text-indigo-600 underline" to="/inspect/sessions">
            Sessions
          </Link>{' '}
          page.</>)}
        </Callout>
      </Section>

      <Section title={t('ユーザーによる違い: alice は注文を作れない、bob は作れる', 'Per-user difference: alice cannot create orders, bob can')}>
        <p className="text-sm text-slate-600">
          {t(<>POST /orders は orders-api のクライアントロール <code className="font-mono">order.write</code> を要求します。alice は order.read だけ、bob は order.read と order.write を持っています。
          aud が正しくても、必要なロールがなければ 403 <code className="font-mono">insufficient_scope</code> です (401 は「トークンが無効」、403 は「有効だが権限が足りない」)。</>, <>POST /orders requires orders-api's client role <code className="font-mono">order.write</code>. alice has only order.read; bob has order.read and order.write.
          Even with a correct aud, missing the required role gives 403 <code className="font-mono">insufficient_scope</code> (401 means "token invalid", 403 means "valid but insufficient permission").</>)}
        </p>
        <div className="text-xs">
          {t('今のトークン', 'Current token')}: <Badge color="sky">{String(payload?.preferred_username ?? t('(未選択)', '(none selected)'))}</Badge> resource_access.orders-api.roles = [{writeRoles.join(', ')}]
        </div>
        {payload && (
          <Expectation ok={writeRoles.includes('order.write')}>
            {writeRoles.includes('order.write') ? t('201。order.write があるので注文を作成できる', '201. Has order.write, so the order can be created') : t('403 insufficient_scope。resource_access.orders-api.roles に order.write がない', '403 insufficient_scope. resource_access.orders-api.roles lacks order.write')}
          </Expectation>
        )}
        <HttpExchange spec={createSpec} disabled={!subject} sendLabel="POST /orders" />
        <QuickLogin
          flow="chain-login-switch"
          returnTo={RETURN_TO}
          clientId="spa"
          scope="openid orders"
          prompt="login"
          label={t('別のユーザーでログインし直す (prompt=login)', 'Log in again as another user (prompt=login)')}
          onTokens={(saved) => {
            const t = saved.find((x) => x.kind === 'access_token');
            if (t) setSubject(t.raw);
          }}
        />
        <p className="text-xs text-slate-500">
          {t(<>prompt=login を付けると、Keycloak に SSO セッションがあってもログイン画面が出るので bob / bob に切り替えられます。</>, <>With prompt=login, the login screen appears even if Keycloak has an SSO session, so you can switch to bob / bob.</>)}
        </p>
      </Section>

      <Callout kind="keycloak" title={t('管理コンソールで見るところ', 'Where to look in the admin console')}>
        {t(<><ul>
          <li>Clients → orders-api → Settings → Capability config の「Standard token exchange」(交換する側で ON にする)</li>
          <li>Clients → orders-api → Client scopes: inventory がオプションスコープ (交換で scope=inventory を要求できる理由)</li>
          <li>Client scopes → inventory → Mappers (aud に inventory-api を入れる audience マッパー) / Scope (inventory-api のロール)</li>
          <li>Realm settings → Tokens → Access Token Lifespan (ローカル検証がログアウトに気付けない最大時間)</li>
        </ul></>, <><ul>
          <li>Clients → orders-api → Settings → Capability config → "Standard token exchange" (turn ON on the exchanging side)</li>
          <li>Clients → orders-api → Client scopes: inventory is an optional scope (why scope=inventory can be requested in an exchange)</li>
          <li>Client scopes → inventory → Mappers (audience mapper that puts inventory-api in aud) / Scope (inventory-api roles)</li>
          <li>Realm settings → Tokens → Access Token Lifespan (the maximum time local validation cannot notice logout)</li>
        </ul></>)}
      </Callout>

      <div className="flex flex-wrap gap-3 text-sm">
        <Link className="text-indigo-600 underline" to="/sts/exchange">
          {t('交換リクエストを 1 つずつ組み立てる →', 'Build exchange requests one by one →')}
        </Link>
        <Link className="text-indigo-600 underline" to="/sts/delegation">
          {t('委任 (act / may_act) →', 'Delegation (act / may_act) →')}
        </Link>
        <Link className="text-indigo-600 underline" to="/oidc/token-tools">
          {t('イントロスペクションを直接試す →', 'Try introspection directly →')}
        </Link>
        <Link className="text-indigo-600 underline" to="/inspect/events">
          {t('TOKEN_EXCHANGE イベントを見る →', 'View TOKEN_EXCHANGE events →')}
        </Link>
      </div>
    </Page>
  );
}
