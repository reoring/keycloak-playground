import { useEffect, useState } from 'react';
import { ClaimDiff } from '../components/ClaimDiff';
import { Badge, Callout, Chips, Field, Page, Section, Step } from '../components/ui';
import { adminApi } from '../lib/admin';
import { adminConsoleUrl } from '../lib/config';
import { t, tr } from '../lib/i18n';
import { CLIENTS, SCOPE_INFO, USERS } from '../lib/realm';
import { Link } from '../lib/router';

const EVAL_CLIENTS = ['spa', 'web-app', 'cli', 'agent-chat', 'orders-api', 'batch-service', 'ai-agent'];

/** クライアントを選んだときに最初から選んでおくオプションスコープ (差分が見えるもの) */
const INITIAL: Record<string, string[]> = {
  spa: ['orders'],
  'web-app': ['orders'],
  cli: ['orders'],
  'agent-chat': ['groups'],
  'orders-api': ['inventory'],
  'batch-service': [],
  'ai-agent': [],
};

/** 呼ぶたびに変わるクレーム (evaluate は毎回仮のセッションを作るので sid も変わる) */
const VOLATILE = ['exp', 'iat', 'jti', 'sid', 'auth_time', 'nonce', 'session_state'];

const FOCUS = ['aud', 'scope', 'realm_access', 'resource_access', 'groups', 'email', 'preferred_username', 'allowed-origins'];

type Payload = Record<string, unknown>;

type Evaluation = {
  client: {
    id: string;
    clientId: string;
    publicClient?: boolean;
    fullScopeAllowed?: boolean;
    consentRequired?: boolean;
  };
  scope: string;
  defaultScopes: string[];
  optionalScopes: string[];
  accessToken: Payload;
  idToken: Payload;
  userinfo: Payload;
  mappers:
    | Array<{
        mapperName: string;
        containerName: string;
        containerType: string;
        protocolMapper: string;
      }>
    | { error: string };
};

type ClientScope = {
  name: string;
  description?: string;
  attributes?: Record<string, string>;
  protocolMappers?: Array<{
    name: string;
    protocolMapper: string;
    config?: Record<string, string>;
  }>;
};

function strip(p: Payload | undefined): Payload {
  if (!p) return {};
  return Object.fromEntries(Object.entries(p).filter(([k]) => !VOLATILE.includes(k)));
}

function scopeClaim(p: Payload | undefined): string[] {
  return typeof p?.scope === 'string' ? p.scope.split(' ').filter(Boolean) : [];
}

function PayloadDiff({ title, before, after, note }: { title: string; before: Payload | undefined; after: Payload | undefined; note: string }) {
  const rawErr = after?.error ?? before?.error;
  const err = typeof rawErr === 'string' ? rawErr : undefined;
  return (
    <div className="space-y-1">
      <div className="flex items-baseline gap-2">
        <h4 className="text-sm font-semibold text-slate-800">{title}</h4>
        <span className="text-xs text-slate-500">{note}</span>
      </div>
      {err ? (
        <Callout kind="warn">{t(`生成できませんでした: ${err}`, `Could not generate: ${err}`)}</Callout>
      ) : (
        <ClaimDiff
          before={strip(before)}
          after={strip(after)}
          beforeLabel={t('ベースライン (openid + デフォルト)', 'Baseline (openid + defaults)')}
          afterLabel={t('選んだスコープ', 'Selected scopes')}
          focus={FOCUS}
        />
      )}
    </div>
  );
}

export function Scopes() {
  const [clientId, setClientId] = useState('spa');
  const [username, setUsername] = useState('alice');
  const [openid, setOpenid] = useState(true);
  const [selected, setSelected] = useState<string[]>(INITIAL.spa);
  const [baseline, setBaseline] = useState<Evaluation | null>(null);
  const [result, setResult] = useState<Evaluation | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [scopes, setScopes] = useState<ClientScope[]>([]);

  useEffect(() => {
    void adminApi<ClientScope[]>('client-scopes')
      .then(setScopes)
      .catch(() => setScopes([]));
  }, []);

  const optional = (baseline?.optionalScopes ?? []).filter((s) => s !== 'delegation:client');
  const requested = selected.filter((s) => optional.includes(s));
  const scope = [openid ? 'openid' : '', ...requested].filter(Boolean).join(' ');

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    void adminApi<Evaluation>(`evaluate?${new URLSearchParams({ clientId, username, scope: 'openid' })}`)
      .then((b) => {
        if (!cancelled) setBaseline(b);
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [clientId, username]);

  useEffect(() => {
    if (!baseline || baseline.client.clientId !== clientId) return;
    let cancelled = false;
    setLoading(true);
    void adminApi<Evaluation>(`evaluate?${new URLSearchParams({ clientId, username, scope })}`)
      .then((r) => {
        if (cancelled) return;
        setResult(r);
        setError(null);
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [baseline, clientId, username, scope]);

  function selectClient(id: string) {
    setClientId(id);
    setSelected(INITIAL[id] ?? []);
    setResult(null);
  }

  const scopeByName = new Map(scopes.map((s) => [s.name, s]));
  const defaults = baseline?.defaultScopes ?? [];
  const granted = scopeClaim(result?.accessToken);
  // include.in.token.scope は未設定なら true 扱い (offline_access など)
  const excluded = [...defaults, ...requested].filter((s) => scopeByName.has(s) && scopeByName.get(s)?.attributes?.['include.in.token.scope'] !== 'false' && !granted.includes(s));
  const baseMappers = Array.isArray(baseline?.mappers) ? baseline.mappers : [];
  const mappers = result && Array.isArray(result.mappers) ? result.mappers : [];
  const mapperError = result && !Array.isArray(result.mappers) ? result.mappers.error : null;

  return (
    <Page
      title={t('スコープとクレーム', 'Scopes and Claims')}
      lead={t(
        <>
          <p>
            トークンにどのクレームが入るかは、
            <strong>クライアントスコープ</strong>
            で決まります。クライアントスコープはプロトコルマッパー (クレームを作る部品) とロールスコープマッピングの束で、 クライアントに<strong>デフォルト</strong> (要求しなくても常に付く) か
            <strong>オプション</strong> (scope パラメータで要求したときだけ付く) として割り当てます。
          </p>
          <p>
            このページは管理コンソールの <em>Clients → クライアント → Client scopes → Evaluate</em> と同じ Admin REST API (<code>/api/admin/evaluate</code>) を使い、
            <strong>ログインせずに</strong>
            「このユーザーがこのスコープを要求したら、どんなトークンになるか」を生成します (署名済みトークンではなくペイロードの見本)。本物のトークンは
            <Link to="/oidc/auth-code">認可コードフロー</Link>で取得できます。
          </p>
        </>,
        <>
          <p>
            Which claims go into a token is decided by <strong>client scopes</strong>. A client scope is a bundle of protocol mappers (components that produce claims) and role scope mappings, assigned
            to a client as <strong>default</strong> (always included without asking) or <strong>optional</strong> (included only when requested in the scope parameter).
          </p>
          <p>
            This page uses the same Admin REST API (<code>/api/admin/evaluate</code>) as the admin console's <em>Clients → client → Client scopes → Evaluate</em> to generate,{' '}
            <strong>without logging in</strong>, what the token would look like if this user requested these scopes (a sample payload, not a signed token). Get real tokens with the{' '}
            <Link to="/oidc/auth-code">authorization code flow</Link>.
          </p>
        </>,
      )}
    >
      <Step n={1} title={t('クライアント・ユーザー・スコープを選ぶ', 'Choose client, user, and scopes')}>
        <Field label={t('クライアント', 'Client')}>
          <div className="flex flex-wrap gap-1.5">
            {EVAL_CLIENTS.map((id) => (
              <button
                key={id}
                type="button"
                onClick={() => selectClient(id)}
                title={CLIENTS[id] && tr(CLIENTS[id].description)}
                className={`rounded-md border px-2.5 py-1 font-mono text-xs ${clientId === id ? 'border-indigo-500 bg-indigo-50 font-semibold ring-1 ring-indigo-500' : 'border-slate-200 hover:border-indigo-300'}`}
              >
                {id}
              </button>
            ))}
          </div>
        </Field>
        <Field label={t('ユーザー', 'User')}>
          <div className="flex flex-wrap gap-1.5">
            {USERS.map((u) => (
              <button
                key={u.username}
                type="button"
                onClick={() => setUsername(u.username)}
                className={`rounded-md border px-2.5 py-1 text-left text-xs ${username === u.username ? 'border-indigo-500 bg-indigo-50 ring-1 ring-indigo-500' : 'border-slate-200 hover:border-indigo-300'}`}
              >
                <span className="font-mono font-semibold">{u.username}</span> <span className="text-slate-500">{tr(u.summary)}</span>
              </button>
            ))}
          </div>
        </Field>
        {baseline && (
          <Field
            label="scope"
            hint={t(
              '薄い色 (選択不可) はデフォルトスコープ: 要求しなくても常に評価される。クリックで切り替えられるのはオプションスコープ。',
              'Faded (not selectable) are default scopes: always evaluated without asking. The ones you can toggle by clicking are optional scopes.',
            )}
          >
            <Chips
              options={['openid', ...defaults, ...optional].map((s) => ({
                value: s,
                title: SCOPE_INFO[s] && tr(SCOPE_INFO[s]),
              }))}
              selected={[...(openid ? ['openid'] : []), ...requested]}
              locked={defaults}
              onToggle={(s) => {
                if (s === 'openid') setOpenid(!openid);
                else setSelected(selected.includes(s) ? selected.filter((x) => x !== s) : [...selected, s]);
              }}
            />
          </Field>
        )}
        {baseline?.optionalScopes.includes('delegation:client') && (
          <p className="text-xs text-slate-500">
            {t(
              <>
                agent-chat のオプションスコープ <code className="font-mono">delegation:client</code> はパラメータ付きスコープ (<code className="font-mono">delegation:client:ai-agent</code>)
                で、委任の権限設定に依存するため、ここでは扱いません →{' '}
                <Link className="text-indigo-600 underline" to="/sts/delegation">
                  委任
                </Link>
              </>,
              <>
                agent-chat's optional scope <code className="font-mono">delegation:client</code> is a parameterized scope (<code className="font-mono">delegation:client:ai-agent</code>) that depends
                on the delegation permission settings, so it is not covered here →{' '}
                <Link className="text-indigo-600 underline" to="/sts/delegation">
                  Delegation
                </Link>
              </>,
            )}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-slate-500">{t('評価する scope:', 'Scope to evaluate:')}</span>
          <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono">{scope || t('(空)', '(empty)')}</code>
          {baseline && (
            <Badge
              color={baseline.client.fullScopeAllowed ? 'amber' : 'green'}
              title={t('false = ロールスコープマッピングで許可したロールだけがトークンに入る', 'false = only roles allowed by role scope mappings go into the token')}
            >
              fullScopeAllowed: {String(baseline.client.fullScopeAllowed)}
            </Badge>
          )}
          {loading && <span className="text-slate-400">{t('評価中…', 'Evaluating…')}</span>}
        </div>
        {error && <Callout kind="danger">{t(`評価に失敗しました: ${error}`, `Evaluation failed: ${error}`)}</Callout>}
      </Step>

      {result && baseline && (
        <Step n={2} title={t('ベースラインとの差分', 'Diff against baseline')} done>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-slate-500">{t('アクセストークンの scope クレーム:', 'Access token scope claim:')}</span>
            {granted.map((s) => (
              <Badge key={s} color={requested.includes(s) ? 'green' : 'slate'}>
                {s}
              </Badge>
            ))}
          </div>
          {excluded.length > 0 && (
            <Callout
              kind="warn"
              title={t(`要求・割り当てされているのにトークンに入らなかったスコープ: ${excluded.join(', ')}`, `Scopes requested or assigned but not included in the token: ${excluded.join(', ')}`)}
            >
              <p>
                {t(
                  <>
                    Keycloak は、クライアントスコープにロールスコープマッピングがあるとき、ユーザーがそのロールを
                    <strong>1 つも持っていなければ</strong>
                    スコープごと除外します (aud も付かない)。 このレルムでは orders / inventory スコープが orders-api / inventory-api のロールをスコープマッピングに持つので、{username}{' '}
                    がそのロールを持たないと除外されます。 なお下の「効いているプロトコルマッパー」はユーザーを考慮せずに求めるため、除外されたスコープのマッパー (例 audience マッパー)
                    も一覧には出ます。
                  </>,
                  <>
                    When a client scope has role scope mappings and the user has <strong>none</strong> of those roles, Keycloak excludes the whole scope (no aud either). In this realm the orders /
                    inventory scopes have orders-api / inventory-api roles in their scope mappings, so they are excluded if {username} lacks those roles. Note that "Effective protocol mappers" below
                    is computed without considering the user, so mappers of excluded scopes (e.g. the audience mapper) still appear in the list.
                  </>,
                )}
              </p>
            </Callout>
          )}
          <p className="text-xs text-slate-500">
            {t(
              `緑 = 選んだスコープで追加されたクレーム、黄 = 値が変わったクレーム。毎回変わる ${VOLATILE.join(' / ')} は比較から除いています (evaluate は呼ぶたびに仮のセッションを作るため sid も変わる)。`,
              `Green = claims added by the selected scopes; yellow = claims whose value changed. ${VOLATILE.join(' / ')}, which change every time, are excluded from the comparison (evaluate creates a temporary session on each call, so sid changes too).`,
            )}
          </p>
          <PayloadDiff
            title={t('アクセストークン', 'Access token')}
            note={t('API に送る。aud / scope / ロール', 'Sent to APIs. aud / scope / roles')}
            before={baseline.accessToken}
            after={result.accessToken}
          />
          <PayloadDiff
            title={t('ID トークン', 'ID token')}
            note={t('クライアント自身が読む。aud = クライアント', 'Read by the client itself. aud = the client')}
            before={baseline.idToken}
            after={result.idToken}
          />
          <PayloadDiff title="UserInfo" note={t('アクセストークンで取得するユーザー情報', 'User info fetched with the access token')} before={baseline.userinfo} after={result.userinfo} />
        </Step>
      )}

      {result && (
        <Step n={3} title={t('効いているプロトコルマッパー', 'Effective protocol mappers')} done>
          {mapperError ? (
            <Callout kind="warn">{mapperError}</Callout>
          ) : (
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-left text-slate-500">
                  <th className="py-1 pr-2">mapperName</th>
                  <th className="py-1 pr-2">containerName</th>
                  <th className="py-1">protocolMapper</th>
                </tr>
              </thead>
              <tbody>
                {mappers.map((m) => {
                  const added = !baseMappers.some((b) => b.mapperName === m.mapperName && b.containerName === m.containerName);
                  return (
                    <tr key={`${m.containerName}/${m.mapperName}`} className={`border-b border-slate-100 ${added ? 'bg-emerald-50' : ''}`}>
                      <td className="py-1 pr-2 font-mono">{m.mapperName}</td>
                      <td className="py-1 pr-2">
                        <Badge color={m.containerType === 'client-scope' ? 'sky' : 'amber'}>{m.containerName}</Badge>
                      </td>
                      <td className="py-1 font-mono text-slate-600">
                        {m.protocolMapper}
                        {added && <span className="ml-2 font-sans font-semibold text-emerald-700">{t('追加', 'Added')}</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          <p className="text-xs text-slate-500">
            {t(
              <>
                <code className="font-mono">oidc-audience-mapper</code> は指定したクライアントを aud に直接足す (orders / inventory スコープ)。
                <code className="font-mono">oidc-audience-resolve-mapper</code> (roles スコープの audience resolve) は、トークンに入ったクライアントロールの持ち主を aud に足す。
                ロールスコープマッピングで絞られて resource_access に入らなかったクライアントは aud にも入らない。トークンを要求したクライアント自身のロールは aud を作らない (orders-api
                自身のトークンで aud に orders-api が付かないのはこのため)。
              </>,
              <>
                <code className="font-mono">oidc-audience-mapper</code> adds the specified client directly to aud (orders / inventory scopes).{' '}
                <code className="font-mono">oidc-audience-resolve-mapper</code> (audience resolve in the roles scope) adds the owners of client roles present in the token to aud. Clients filtered out
                by role scope mappings and absent from resource_access are not in aud either. The requesting client's own roles do not produce aud (which is why orders-api's own token has no
                orders-api in aud).
              </>,
            )}
          </p>
        </Step>
      )}

      {result && scopes.length > 0 && (
        <Section title={t('スコープの定義 (GET /api/admin/client-scopes)', 'Scope definitions (GET /api/admin/client-scopes)')}>
          <div className="grid gap-3 md:grid-cols-2">
            {[...requested, ...defaults].map((name) => {
              const s = scopeByName.get(name);
              if (!s) return null;
              const inScope = s.attributes?.['include.in.token.scope'] !== 'false';
              return (
                <div key={name} className={`space-y-1.5 rounded-lg border p-3 text-xs ${requested.includes(name) ? 'border-emerald-300 bg-emerald-50/40' : 'border-slate-200 bg-white'}`}>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm font-semibold">{name}</span>
                    <Badge color={requested.includes(name) ? 'green' : 'slate'}>{requested.includes(name) ? t('オプション (要求した)', 'Optional (requested)') : t('デフォルト', 'Default')}</Badge>
                    <Badge color={inScope ? 'indigo' : 'slate'} title="include.in.token.scope">
                      {inScope ? t('scope クレームに出る', 'Shown in scope claim') : t('scope クレームに出ない', 'Not in scope claim')}
                    </Badge>
                  </div>
                  {SCOPE_INFO[name] ? <p className="text-slate-600">{tr(SCOPE_INFO[name])}</p> : s.description && <p className="text-slate-600">{s.description}</p>}
                  <ul className="space-y-0.5">
                    {(s.protocolMappers ?? []).map((m) => {
                      const c = m.config ?? {};
                      const target = c['included.client.audience'] || c['included.custom.audience'] || c['claim.name'];
                      return (
                        <li key={m.name} className="flex flex-wrap items-center gap-1">
                          <span className="font-mono">{m.name}</span>
                          <span className="text-slate-400">({m.protocolMapper})</span>
                          {target && <code className="font-mono text-indigo-700">→ {target}</code>}
                          {(
                            [
                              ['access.token.claim', 'AT'],
                              ['id.token.claim', 'ID'],
                              ['userinfo.token.claim', 'UI'],
                            ] as const
                          ).map(([k, label]) =>
                            c[k] === 'true' ? (
                              <Badge key={k} color="sky" title={k}>
                                {label}
                              </Badge>
                            ) : null,
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              );
            })}
          </div>
          <p className="text-xs text-slate-500">
            {t(
              'AT / ID / UI = そのマッパーのクレームがアクセストークン / ID トークン / UserInfo に入る設定。',
              "AT / ID / UI = the mapper's claim is configured to go into the access token / ID token / UserInfo.",
            )}
          </p>
        </Section>
      )}

      <Callout kind="info" title={t('Keycloak がクレームを決める仕組み', 'How Keycloak decides claims')}>
        <ul>
          <li>
            {t(
              <>
                <strong>デフォルト vs オプション</strong> — クライアントの Client scopes タブで割り当てる。デフォルトは scope
                パラメータに関係なく常に適用、オプションは要求したときだけ。割り当てていないスコープを要求しても無視される
              </>,
              <>
                <strong>Default vs optional</strong> — assigned in the client's Client scopes tab. Default always applies regardless of the scope parameter; optional only when requested. Requesting an
                unassigned scope is ignored
              </>,
            )}
          </li>
          <li>
            {t(
              <>
                <strong>include.in.token.scope</strong> — スコープ名をトークンの <code>scope</code> クレームに出すか。basic / acr / roles / web-origins は false なので、適用されていても scope
                クレームには出ない
              </>,
              <>
                <strong>include.in.token.scope</strong> — whether the scope name appears in the token's <code>scope</code> claim. basic / acr / roles / web-origins are false, so they don't appear in
                the scope claim even when applied
              </>,
            )}
          </li>
          <li>
            {t(
              <>
                <strong>audience mapper と audience resolve</strong> — orders / inventory スコープは audience マッパーで aud を明示的に足す。roles スコープの audience resolve
                は、トークンに入ったクライアントロールから aud を決める
              </>,
              <>
                <strong>Audience mapper and audience resolve</strong> — the orders / inventory scopes explicitly add aud with an audience mapper. Audience resolve in the roles scope derives aud from
                the client roles in the token
              </>,
            )}
          </li>
          <li>
            {t(
              <>
                <strong>ロールスコープマッピングと fullScopeAllowed</strong> — このレルムの全クライアントは <code>fullScopeAllowed: false</code> で、クライアント (と各クライアントスコープ) の Scope
                タブで許可したロールだけがトークンに入る。Keycloak 26.8 では「Full scope allowed」は非推奨扱いで、起動時に警告が出る
              </>,
              <>
                <strong>Role scope mappings and fullScopeAllowed</strong> — every client in this realm has <code>fullScopeAllowed: false</code>, so only roles allowed in the Scope tab of the client
                (and of each client scope) go into the token. In Keycloak 26.8 "Full scope allowed" is deprecated and logs a warning at startup
              </>,
            )}
          </li>
          <li>
            {t(
              <>
                <strong>ロールのないスコープは除外</strong> — クライアントスコープにロールスコープマッピングがある場合、ユーザーがそのロールを 1 つも持っていなければスコープごとトークンから外れる
                (scope クレームにも aud にも出ない)
              </>,
              <>
                <strong>Scopes without roles are excluded</strong> — if a client scope has role scope mappings and the user has none of those roles, the whole scope is dropped from the token (neither
                in the scope claim nor in aud)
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
                spa + alice で <code>orders</code> を選ぶ → aud に orders-api、resource_access に orders-api の order.read が追加される。ID トークンと UserInfo は変わらない (audience
                マッパーはアクセストークン用)
              </>,
              <>
                Select <code>orders</code> with spa + alice → orders-api is added to aud and orders-api's order.read to resource_access. The ID token and UserInfo don't change (the audience mapper is
                for the access token)
              </>,
            )}
          </li>
          <li>
            {t(
              <>
                spa + carol で <code>orders</code> → carol は orders-api のロールを持たないので orders スコープが除外され、aud も scope も増えない
              </>,
              <>
                <code>orders</code> with spa + carol → carol has no orders-api roles, so the orders scope is excluded and neither aud nor scope grows
              </>,
            )}
          </li>
          <li>
            {t(
              <>
                orders-api + alice で <code>inventory</code> → aud inventory-api、resource_access に inventory-api の stock.read。同じく carol に切り替えると inventory が除外されて aud inventory-api
                が付かない (トークン交換で orders-api が inventory-api 向けトークンを作れない理由)
              </>,
              <>
                <code>inventory</code> with orders-api + alice → aud inventory-api, and inventory-api's stock.read in resource_access. Switch to carol and inventory is excluded, so no aud
                inventory-api (why orders-api cannot mint an inventory-api token via token exchange for her)
              </>,
            )}
          </li>
          <li>
            {t(
              <>
                spa + alice で <code>groups</code> → groups クレーム (sales) がアクセストークン・ID トークン・UserInfo すべてに追加される
              </>,
              <>
                <code>groups</code> with spa + alice → the groups claim (sales) is added to the access token, ID token, and UserInfo
              </>,
            )}
          </li>
          <li>
            {t(
              <>
                <code>openid</code> を外す → UserInfo は openid スコープがないと実際には 403 (insufficient_scope "Missing openid scope") になる。確認は
                <Link to="/oidc/token-tools">UserInfo</Link>で
              </>,
              <>
                Remove <code>openid</code> → without the openid scope, UserInfo actually returns 403 (insufficient_scope "Missing openid scope"). Check it on{' '}
                <Link to="/oidc/token-tools">UserInfo</Link>
              </>,
            )}
          </li>
          <li>
            {t(
              <>batch-service はデフォルトに inventory を持つ → alice / bob では aud inventory-api が付くが、carol では inventory が除外される</>,
              <>batch-service has inventory as a default → alice / bob get aud inventory-api, but for carol inventory is excluded</>,
            )}
          </li>
        </ul>
      </Callout>

      <Callout kind="keycloak" title={t('管理コンソールで見るところ', 'Where to look in the admin console')}>
        <ul>
          <li>
            <a href={adminConsoleUrl('/client-scopes')} target="_blank" rel="noreferrer">
              Client scopes
            </a>{' '}
            {t('— スコープごとの Settings (Include in token scope)、Mappers、Scope (ロールスコープマッピング)', '— per-scope Settings (Include in token scope), Mappers, Scope (role scope mappings)')}
          </li>
          <li>
            {t(
              'Clients → クライアント → Client scopes タブ — デフォルト / オプションの割り当て。そのタブの Evaluate サブタブがこのページと同じ機能 (Generated access token / ID token / user info、Effective protocol mappers、Effective role scope mappings)',
              'Clients → client → Client scopes tab — default / optional assignments. Its Evaluate sub-tab does the same as this page (Generated access token / ID token / user info, Effective protocol mappers, Effective role scope mappings)',
            )}
          </li>
          <li>
            {t(
              <>
                Clients → クライアント → Client scopes → 「<em>クライアント名</em>-dedicated」 → Scope タブ — クライアント自身のロールスコープマッピングと Full scope allowed スイッチ
              </>,
              <>
                Clients → client → Client scopes → "<em>client-name</em>
                -dedicated" → Scope tab — the client's own role scope mappings and the Full scope allowed switch
              </>,
            )}
          </li>
        </ul>
      </Callout>
    </Page>
  );
}
