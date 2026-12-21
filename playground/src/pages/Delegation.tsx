import { useEffect, useState, type ReactNode } from 'react';
import { ClaimDiff } from '../components/ClaimDiff';
import { HttpExchange } from '../components/HttpExchange';
import { JsonView } from '../components/JsonView';
import { QuickLogin } from '../components/QuickLogin';
import { SequenceDiagram } from '../components/SequenceDiagram';
import { TokenPicker, TokenSummary } from '../components/TokenPicker';
import { TraceDetail } from '../components/TracePanel';
import { Badge, Button, Callout, Card, Expectation, Page, Section, Step } from '../components/ui';
import { adminApi } from '../lib/admin';
import { config, endpoints } from '../lib/config';
import { clientAuthRows, type RequestSpec, type Row } from '../lib/http';
import { audOf, decodeJwt } from '../lib/jwt';
import { loadResult } from '../lib/oauth';
import { GRANT, TOKEN_TYPE } from '../lib/realm';
import { t, tr, type Text } from '../lib/i18n';
import { Link } from '../lib/router';
import { useTrace } from '../lib/trace';
import { saveTokenResponse, useWallet, wallet, type WalletToken } from '../lib/wallet';

const RETURN_TO = '/sts/delegation';
const LOGIN_FLOW = 'delegation-login';
const SPA_FLOW = 'delegation-spa-login';
const PRESET_KEY = 'kc-playground.delegation.preset';
const SINCE_KEY = 'kc-playground.delegation.since';
const DIAGRAM_LANES: Record<string, true> = { browser: true, 'agent-chat': true, 'ai-agent': true, 'batch-service': true, spa: true, 'inventory-api': true, keycloak: true };

type DelegationState = {
  adminPermissionsEnabled: boolean;
  adminPermissionsClientId: string | null;
  policy: { id: string; name: string } | null;
  permission: { id: string; name: string } | null;
};

type PresetId = 'normal' | 'no-actor' | 'batch-actor' | 'spa-subject';

const PRESETS: Array<{ id: PresetId; title: Text; ok: boolean; explain: { ja: ReactNode; en: ReactNode } }> = [
  {
    id: 'normal',
    title: { ja: '委任の交換 (subject + actor)', en: 'Delegated exchange (subject + actor)' },
    ok: true,
    explain: {
      ja: '200。sub は alice のまま、azp=ai-agent、aud=inventory-api、act={sub: ai-agent のサービスアカウント, client_id: ai-agent} のトークンが発行される',
      en: '200. A token is issued with sub still alice, azp=ai-agent, aud=inventory-api, act={sub: ai-agent\'s service account, client_id: ai-agent}',
    },
  },
  {
    id: 'no-actor',
    title: { ja: 'actor_token を送らない', en: 'Omit actor_token' },
    ok: false,
    explain: {
      ja: (
      <>
        400 invalid_request「Subject token with a delegation claim is not allowed for standard token exchange」。may_act 付きのトークンを actor_token なしの標準交換に使うと、
        ai-agent が act なしの (= alice 本人に見える) トークンを得られてしまうので拒否される
      </>
      ),
      en: (
        <>
          400 invalid_request "Subject token with a delegation claim is not allowed for standard token exchange". Using a token with may_act in a standard exchange without actor_token
          would let ai-agent obtain a token without act (= looking like alice herself), so it is rejected
        </>
      ),
    },
  },
  {
    id: 'batch-actor',
    title: { ja: 'batch-service のトークンを actor にする', en: 'Use batch-service\'s token as actor' },
    ok: false,
    explain: {
      ja: '403 access_denied「Client is not within the token audience」。actor_token は batch-service が取ったトークン (azp=batch-service, aud=inventory-api) で、交換を要求している ai-agent のものではない',
      en: '403 access_denied "Client is not within the token audience". The actor_token was obtained by batch-service (azp=batch-service, aud=inventory-api), not by ai-agent, which is requesting the exchange',
    },
  },
  {
    id: 'spa-subject',
    title: { ja: 'spa のトークンを subject にする', en: 'Use spa\'s token as subject' },
    ok: false,
    explain: {
      ja: '400「Invalid may_act claim in the subject_token」。spa でログインしたトークンには may_act がない = alice は ai-agent への委任に同意していない',
      en: '400 "Invalid may_act claim in the subject_token". A token from logging in with spa has no may_act = alice has not consented to delegation to ai-agent',
    },
  },
];

/** ウォレットから条件に合う最新のアクセストークン */
function latestAccess(tokens: WalletToken[], clientId: string, pred?: (t: WalletToken) => boolean): WalletToken | undefined {
  return tokens
    .filter((t) => t.clientId === clientId && t.kind === 'access_token' && t.via !== 'DPoP' && (!pred || pred(t)))
    .reverse()[0];
}

function latestSubject(tokens: WalletToken[]): WalletToken | undefined {
  return latestAccess(tokens, 'agent-chat', (t) => decodeJwt(t.raw)?.payload.may_act !== undefined) ?? latestAccess(tokens, 'agent-chat');
}

export function Delegation() {
  const tokens = useWallet();
  const trace = useTrace();
  const ep = endpoints();

  const [admin, setAdmin] = useState<DelegationState | null>(null);
  const [adminBusy, setAdminBusy] = useState(false);
  const [adminError, setAdminError] = useState<string | null>(null);

  const [preset, setPreset] = useState<PresetId>(() => PRESETS.find((p) => p.id === sessionStorage.getItem(PRESET_KEY))?.id ?? 'normal');
  const [subject, setSubject] = useState(() => latestSubject(wallet.all())?.raw ?? '');
  const [actor, setActor] = useState(() => latestAccess(wallet.all(), 'ai-agent', (t) => t.via === 'client_credentials')?.raw ?? '');
  const [batchActor, setBatchActor] = useState(() => latestAccess(wallet.all(), 'batch-service')?.raw ?? '');
  const [spaSubject, setSpaSubject] = useState(() => latestAccess(wallet.all(), 'spa')?.raw ?? '');
  const [lastStatus, setLastStatus] = useState<number | null>(null);
  const [delegated, setDelegated] = useState<{ raw: string; subject: string; json: Record<string, unknown> } | null>(null);
  const [selectedId, setSelectedId] = useState<string | undefined>();
  // ログインで Keycloak へ行って戻ってきたときは、行く前からの通信を図に残す
  const [since, setSince] = useState(() => {
    const stored = Number(sessionStorage.getItem(SINCE_KEY));
    if (stored && (loadResult(LOGIN_FLOW) || loadResult(SPA_FLOW))) return stored;
    const now = Date.now();
    sessionStorage.setItem(SINCE_KEY, String(now));
    return now;
  });

  useEffect(() => {
    void adminApi<DelegationState>('delegation')
      .then(setAdmin)
      .catch((e: unknown) => setAdminError(e instanceof Error ? e.message : String(e)));
  }, []);

  // ログインやトークン取得でウォレットが増えたとき、空の欄を埋める
  useEffect(() => {
    if (!subject) {
      const t = latestSubject(tokens);
      if (t) setSubject(t.raw);
    }
    if (!actor) {
      const t = latestAccess(tokens, 'ai-agent', (x) => x.via === 'client_credentials');
      if (t) setActor(t.raw);
    }
    if (!spaSubject) {
      const t = latestAccess(tokens, 'spa');
      if (t) setSpaSubject(t.raw);
    }
  }, [tokens, subject, actor, spaSubject]);

  async function changeAdmin(method: 'GET' | 'POST' | 'DELETE') {
    setAdminBusy(true);
    setAdminError(null);
    try {
      setAdmin(await adminApi<DelegationState>('delegation', method));
    } catch (e) {
      setAdminError(e instanceof Error ? e.message : String(e));
    } finally {
      setAdminBusy(false);
    }
  }

  function choosePreset(id: PresetId) {
    sessionStorage.setItem(PRESET_KEY, id);
    setPreset(id);
    setLastStatus(null);
  }

  const granted = !!admin?.adminPermissionsEnabled && !!admin.policy && !!admin.permission;
  const subjectPayload = decodeJwt(subject)?.payload;
  const mayAct = subjectPayload?.may_act as { sub?: string; client_id?: string } | undefined;
  const actorPayload = decodeJwt(actor)?.payload;
  const presetInfo = PRESETS.find((p) => p.id === preset) ?? PRESETS[0];

  const aiAuth = clientAuthRows('ai-agent');
  const actorSpec: RequestSpec = {
    from: 'ai-agent',
    to: 'keycloak',
    label: t('アクタートークンを取得 (ai-agent の client_credentials)', 'Get actor token (ai-agent client_credentials)'),
    method: 'POST',
    url: ep.token,
    headers: aiAuth.headers,
    params: [{ key: 'grant_type', value: GRANT.clientCredentials, hint: t('ai-agent が自分 (サービスアカウント) としてトークンを取る。ユーザーは関与しない', 'ai-agent gets a token as itself (service account). No user is involved') }, ...aiAuth.params],
  };
  const batchAuth = clientAuthRows('batch-service');
  const batchSpec: RequestSpec = {
    from: 'batch-service',
    to: 'keycloak',
    label: t('batch-service のトークンを取得 (client_credentials)', 'Get batch-service token (client_credentials)'),
    method: 'POST',
    url: ep.token,
    headers: batchAuth.headers,
    params: [{ key: 'grant_type', value: GRANT.clientCredentials, hint: t('batch-service のサービスアカウントのトークン (aud=inventory-api)', 'Token of the batch-service service account (aud=inventory-api)') }, ...batchAuth.params],
  };

  const subjectRaw = preset === 'spa-subject' ? spaSubject : subject;
  const actorRaw = preset === 'batch-actor' ? batchActor : actor;
  const withActor = preset !== 'no-actor';
  const params: Row[] = [
    { key: 'grant_type', value: GRANT.tokenExchange, hint: t('RFC 8693 トークン交換。委任も同じ grant_type で、actor_token の有無で標準交換と区別される', 'RFC 8693 token exchange. Delegation uses the same grant_type and is distinguished from standard exchange by the presence of actor_token') },
    { key: 'subject_token', value: subjectRaw, hint: t('「誰の代わりに」: alice が agent-chat でログインして得たトークン (may_act に ai-agent が入っている)', '"On whose behalf": the token alice got by logging in to agent-chat (may_act contains ai-agent)') },
    { key: 'subject_token_type', value: TOKEN_TYPE.access, hint: t('subject_token はアクセストークン', 'subject_token is an access token') },
    { key: 'actor_token', value: actorRaw, enabled: withActor, hint: t('「誰が行動するのか」: ai-agent 自身のアクセストークン。may_act の sub / client_id と照合される', '"Who is acting": ai-agent\'s own access token. Matched against may_act\'s sub / client_id') },
    { key: 'actor_token_type', value: TOKEN_TYPE.access, enabled: withActor, hint: t('actor_token の種類 (actor_token を送るときは必須)', 'Type of actor_token (required when sending actor_token)') },
    { key: 'requested_token_type', value: TOKEN_TYPE.access, hint: t('欲しいトークンの種類 (省略可。既定 access_token)', 'Desired token type (optional; default access_token)') },
    ...aiAuth.params,
  ];
  const exchangeSpec: RequestSpec = {
    from: 'ai-agent',
    to: 'keycloak',
    label: withActor ? t('委任のトークン交換 (subject=alice, actor=ai-agent)', 'Delegated token exchange (subject=alice, actor=ai-agent)') : t('トークン交換 (actor_token なし)', 'Token exchange (no actor_token)'),
    method: 'POST',
    url: ep.token,
    headers: aiAuth.headers,
    params,
  };

  const delegatedPayload = decodeJwt(delegated?.raw)?.payload;
  const delegatedSubjectPayload = decodeJwt(delegated?.subject)?.payload;
  const diagramEntries = trace.filter((e) => e.ts >= since && DIAGRAM_LANES[e.from] && DIAGRAM_LANES[e.to]);
  const selected = diagramEntries.find((e) => e.id === selectedId);

  return (
    <Page
      title={t('委任 (act / may_act)', 'Delegation (act / may_act)')}
      lead={t(
        <>
          <p>
            AI エージェントがユーザー (alice) の代わりに在庫 API を呼ぶ場面を考えます。いちばん簡単なのは alice のトークンをエージェントにそのまま渡すことですが、これは
            RFC 8693 §1.1 でいう <strong>なりすまし (impersonation)</strong> です。API からは alice 本人のリクエストと区別できず、監査ログに「エージェントがやった」ことが残らないうえ、
            alice の権限をまるごと持たせることになります。
          </p>
          <p>
            <strong>委任 (delegation)</strong> では、発行されるトークン自体が「ai-agent が alice の代理で行動している」ことを表します。sub は alice、<code>act</code> クレームに行動している主体
            (ai-agent) が入ります。ユーザーは事前に「ai-agent に代理を許す」ことに同意し、その印が subject_token の <code>may_act</code> クレームです。
          </p>
          <p>
            Keycloak 26.8 ではプレビュー機能で、<code>--features=token-exchange-delegation,parameterized-scopes</code> で有効化します (この playground の docker-compose.yml で有効化済み)。
          </p>
        </>,
        <>
          <p>
            Consider an AI agent calling the inventory API on behalf of a user (alice). The simplest approach is to hand alice's token to the agent as-is, but that is
            what RFC 8693 §1.1 calls <strong>impersonation</strong>. The API cannot distinguish it from alice's own requests, the audit log does not record that "the agent did it",
            and the agent gets all of alice's permissions.
          </p>
          <p>
            With <strong>delegation</strong>, the issued token itself says "ai-agent is acting on behalf of alice". sub is alice, and the <code>act</code> claim holds the acting party
            (ai-agent). The user consents in advance to "allow ai-agent to act on my behalf", and the mark of that is the <code>may_act</code> claim in the subject_token.
          </p>
          <p>
            In Keycloak 26.8 this is a preview feature enabled with <code>--features=token-exchange-delegation,parameterized-scopes</code> (already enabled in this playground's docker-compose.yml).
          </p>
        </>,
      )}
    >
      <Card>
        <div className="grid gap-3 text-xs md:grid-cols-3">
          <div>
            <h3 className="mb-1 text-sm font-semibold text-slate-900">{t('登場人物', 'Cast')}</h3>
            <ul className="list-disc space-y-1 pl-4 text-slate-700">
              <li>
                <code className="font-mono">agent-chat</code>: {t('alice がエージェントに頼む画面 (public、同意必須)', 'the screen where alice asks the agent (public, consent required)')}
              </li>
              <li>
                <code className="font-mono">ai-agent</code>: {t('代理で動くエージェント (confidential、サービスアカウント、標準交換 ON)', 'the agent acting on her behalf (confidential, service account, standard exchange ON)')}
              </li>
              <li>
                <code className="font-mono">inventory-api</code>: {t('呼ばれる API', 'the API being called')}
              </li>
            </ul>
          </div>
          <div>
            <h3 className="mb-1 text-sm font-semibold text-slate-900">{t('流れ', 'Flow')}</h3>
            <ol className="list-decimal space-y-1 pl-4 text-slate-700">
              <li>{t('管理者が「ai-agent は代理になれる」権限を与える', 'An admin grants ai-agent the permission to act on behalf of users')}</li>
              <li>{t('alice が scope=delegation:client:ai-agent に同意 → may_act 付きトークン', 'alice consents to scope=delegation:client:ai-agent → token with may_act')}</li>
              <li>{t('ai-agent が自分のトークン (actor) を取る', 'ai-agent gets its own token (actor)')}</li>
              <li>{t('subject + actor を交換 → act 付きトークン', 'Exchange subject + actor → token with act')}</li>
            </ol>
          </div>
          <div>
            <h3 className="mb-1 text-sm font-semibold text-slate-900">{t('クレーム', 'Claims')}</h3>
            <ul className="list-disc space-y-1 pl-4 text-slate-700">
              <li>
                <code className="font-mono">may_act</code>: {t('「この主体は私の代理になってよい」(交換前のトークン)', '"this party may act on my behalf" (token before exchange)')}
              </li>
              <li>
                <code className="font-mono">act</code>: {t('「いまこの主体が代理で行動している」(交換後のトークン)', '"this party is now acting on my behalf" (token after exchange)')}
              </li>
            </ul>
          </div>
        </div>
      </Card>

      <Step n={0} title={t('管理者: ai-agent に「ユーザーの代理になる」権限を与える (FGAP v2)', 'Admin: grant ai-agent permission to act on behalf of users (FGAP v2)')} done={granted} aside={<Button small variant="ghost" disabled={adminBusy} onClick={() => void changeAdmin('GET')}>{t('再読込', 'Reload')}</Button>}>
        <p className="text-xs text-slate-600">
          {t(<>どのクライアントが誰の代理になれるかは、Fine-Grained Admin Permissions (FGAP v2) の <code className="font-mono">Users</code> リソースタイプの <code className="font-mono">delegate</code>{' '}
          スコープで管理します。これがないと、alice が同意しても may_act は付きません。</>, <>Which clients may act on behalf of whom is managed by the <code className="font-mono">delegate</code>{' '}
          scope of the <code className="font-mono">Users</code> resource type in Fine-Grained Admin Permissions (FGAP v2). Without it, may_act is not added even if alice consents.</>)}
        </p>
        {admin && (
          <div className="flex flex-wrap gap-2 text-xs">
            <Badge color={admin.adminPermissionsEnabled ? 'green' : 'slate'}>Admin Permissions: {admin.adminPermissionsEnabled ? 'ON' : 'OFF'}</Badge>
            <Badge color={admin.policy ? 'green' : 'slate'}>{t('ポリシー', 'Policy')}: {admin.policy?.name ?? t('なし', 'none')}</Badge>
            <Badge color={admin.permission ? 'green' : 'slate'}>{t('権限', 'Permission')}: {admin.permission?.name ?? t('なし', 'none')}</Badge>
          </div>
        )}
        {adminError && <Callout kind="danger">{adminError}</Callout>}
        <div className="flex gap-2">
          <Button disabled={adminBusy || granted} onClick={() => void changeAdmin('POST')}>
            {t('付与 (POST /api/admin/delegation)', 'Grant (POST /api/admin/delegation)')}
          </Button>
          <Button variant="danger" disabled={adminBusy || (!admin?.policy && !admin?.permission)} onClick={() => void changeAdmin('DELETE')}>
            {t('削除 (DELETE)', 'Remove (DELETE)')}
          </Button>
        </div>
        <p className="text-xs text-slate-500">
          {t(<>付与 / 削除のときに playground のバックエンドが呼ぶ Admin REST API は、右の HTTP トレースに「playground (管理API)」から Keycloak への矢印として出ます。</>, <>The Admin REST API calls the playground backend makes on grant / remove appear in the HTTP trace on the right as arrows from "playground (admin API)" to Keycloak.</>)}
        </p>
        <Callout kind="keycloak" title={t('付与で作られるもの', 'What granting creates')}>
          {t(<><ul>
            <li>レルムの Admin Permissions を ON (OFF なら)。Keycloak が管理用クライアント <code>admin-permissions</code> を作り、権限はそのクライアントの認可設定に入る</li>
            <li>クライアントポリシー「{'actor: ai-agent (playground)'}」: 対象クライアント = ai-agent (のサービスアカウント)</li>
            <li>
              スコープ権限「{'ai-agent may delegate for all users (playground)'}」: リソースタイプ Users、スコープ <code>delegate</code>、対象 = すべてのユーザー、ポリシー = 上記
            </li>
          </ul></>, <><ul>
            <li>Turns the realm's Admin Permissions ON (if OFF). Keycloak creates the management client <code>admin-permissions</code>, and permissions go into that client's authorization settings</li>
            <li>Client policy "{'actor: ai-agent (playground)'}": target client = ai-agent (its service account)</li>
            <li>
              Scope permission "{'ai-agent may delegate for all users (playground)'}": resource type Users, scope <code>delegate</code>, target = all users, policy = the above
            </li>
          </ul></>)}
          <p>
            {t(<>管理コンソールで手でやる場合: Realm settings → General → Admin permissions を ON → 左メニュー Permissions → Create permission → Users → スコープ <code>delegate</code>、
            Enforce access to = All users → ポリシーを新規作成 (Client、ai-agent)。削除は権限とポリシーを消すだけで、Admin permissions は ON のまま残ります。</>, <>To do it by hand in the admin console: Realm settings → General → Admin permissions ON → left menu Permissions → Create permission → Users → scope <code>delegate</code>,
            Enforce access to = All users → create a new policy (Client, ai-agent). Removing only deletes the permission and policy; Admin permissions stays ON.</>)}
          </p>
        </Callout>
      </Step>

      <Step n={1} title={t('alice が agent-chat でログインし、ai-agent への委任に同意する', 'alice logs in to agent-chat and consents to delegation to ai-agent')} done={!!mayAct}>
        <p className="text-xs text-slate-600">
          {t(<>scope に <code className="font-mono">delegation:client:ai-agent</code> を付けて認可リクエストを送ります (パラメータ化スコープ: <code className="font-mono">delegation:client:&lt;アクターの client_id&gt;</code>)。
          同意画面が出るので alice / alice でログインして「はい」を押してください。委任の同意は保存されないので、<strong>ログインのたびに同意画面が出ます</strong>。</>, <>Send an authorization request with <code className="font-mono">delegation:client:ai-agent</code> in scope (parameterized scope: <code className="font-mono">delegation:client:&lt;actor client_id&gt;</code>).
          A consent screen appears; log in as alice / alice and click "Yes". Delegation consent is not saved, so <strong>the consent screen appears on every login</strong>.</>)}
        </p>
        <QuickLogin
          flow={LOGIN_FLOW}
          returnTo={RETURN_TO}
          clientId="agent-chat"
          scope="openid delegation:client:ai-agent"
          prompt="login"
          label={t('agent-chat でログイン (委任に同意)', 'Log in with agent-chat (consent to delegation)')}
          onTokens={(saved) => {
            const t = saved.find((x) => x.kind === 'access_token');
            if (t) setSubject(t.raw);
          }}
        />
        <TokenPicker
          label={t('subject_token (alice の agent-chat トークン)', 'subject_token (alice\'s agent-chat token)')}
          value={subject}
          onChange={(raw) => setSubject(raw)}
          kinds={['access_token']}
          filter={(t) => t.clientId === 'agent-chat'}
          hint={t('交換で「誰の代わりに」を表すトークン', 'The token representing "on whose behalf" in the exchange')}
        />
        {subjectPayload && (
          <div className="flex flex-wrap gap-2 text-xs">
            <Badge color={mayAct ? 'green' : 'red'}>{mayAct ? t('✓ may_act あり', '✓ has may_act') : t('✗ may_act なし', '✗ no may_act')}</Badge>
            <Badge color={audOf(subjectPayload).includes('ai-agent') ? 'green' : 'red'}>
              {audOf(subjectPayload).includes('ai-agent') ? t('✓ aud に ai-agent', '✓ ai-agent in aud') : t(`✗ aud=[${audOf(subjectPayload).join(', ')}] に ai-agent がない`, `✗ aud=[${audOf(subjectPayload).join(', ')}] lacks ai-agent`)}
            </Badge>
            <Badge>scope: {String(subjectPayload.scope ?? '')}</Badge>
          </div>
        )}
        {mayAct && (
          <div className="space-y-1">
            <div className="text-xs font-semibold text-slate-600">{t('may_act クレーム', 'may_act claim')}</div>
            <JsonView value={mayAct} />
            <p className="text-xs text-slate-500">
              {t(<>sub は ai-agent のサービスアカウントのユーザー ID、client_id は ai-agent。aud にも ai-agent が入るので、ai-agent はこのトークンを交換に使えます。</>, <>sub is the user ID of ai-agent's service account, and client_id is ai-agent. aud also includes ai-agent, so ai-agent can use this token in an exchange.</>)}
            </p>
          </div>
        )}
        {subjectPayload && !mayAct && (
          <Callout kind="warn" title={t('may_act がありません (委任スコープが黙って捨てられた)', 'No may_act (the delegation scope was silently dropped)')}>
            <p>
              {t(<>ログイン自体は成功し同意画面も出ますが、ai-agent に delegate 権限がないと Keycloak は <code>delegation:client:ai-agent</code> をエラーにせず黙って落とします
              (トークンの scope は「openid profile」になり、may_act も aud=ai-agent も付かない)。Keycloak のサーバーログにだけ次の警告が出ます:</>, <>Login succeeds and the consent screen appears, but if ai-agent lacks the delegate permission, Keycloak silently drops <code>delegation:client:ai-agent</code> instead of erroring
              (the token's scope becomes "openid profile", with neither may_act nor aud=ai-agent). Only the Keycloak server log shows this warning:</>)}
            </p>
            <pre className="overflow-x-auto rounded bg-white/70 p-2 font-mono text-[11px] whitespace-pre-wrap">
              WARN … Invalid scope parameter for 'delegation:client': Client 'ai-agent' is not allowed to delegate as user 'alice' in realm 'playground'
            </pre>
            <p>{t('Step 0 で権限を付与してから、もう一度ログインしてください。', 'Grant the permission in Step 0, then log in again.')}</p>
          </Callout>
        )}
      </Step>

      <Step n={2} title={t('ai-agent が自分のトークン (actor_token) を取る', 'ai-agent gets its own token (actor_token)')} done={!!actorPayload}>
        <HttpExchange
          spec={actorSpec}
          sendLabel={t('トークンを取得', 'Get token')}
          onResponse={(entry, json) => {
            if (entry.response?.status !== 200) return;
            const t = saveTokenResponse(json, { clientId: 'ai-agent', via: 'client_credentials' }).find((x) => x.kind === 'access_token');
            if (t) setActor(t.raw);
          }}
        />
        <TokenPicker
          label={t('actor_token (ai-agent のトークン)', 'actor_token (ai-agent\'s token)')}
          value={actor}
          onChange={(raw) => setActor(raw)}
          kinds={['access_token']}
          filter={(t) => t.clientId === 'ai-agent' && t.via === 'client_credentials'}
          hint={t('azp=ai-agent、sub=ai-agent のサービスアカウント、preferred_username=service-account-ai-agent', 'azp=ai-agent, sub=ai-agent\'s service account, preferred_username=service-account-ai-agent')}
        />
        {actorPayload && mayAct && (
          <div className="text-xs">
            {actorPayload.sub === mayAct.sub ? (
              <Badge color="green">{t('✓ actor の sub = subject の may_act.sub', '✓ actor sub = subject may_act.sub')}</Badge>
            ) : (
              <Badge color="red">{t('✗ actor の sub ≠ may_act.sub', '✗ actor sub ≠ may_act.sub')}</Badge>
            )}
          </div>
        )}
        <Callout kind="info">
          {t(<>ai-agent 自身のトークンの scope は <code>profile</code> だけで aud もありません。デフォルトスコープに inventory があっても、サービスアカウントが inventory-api のロールを持たないので
          Keycloak はそのスコープを外します。ai-agent 単独では在庫 API を呼べない、ということです。</>, <>ai-agent's own token has only the <code>profile</code> scope and no aud. Even though inventory is a default scope, the service account has no inventory-api roles, so
          Keycloak removes that scope. In other words, ai-agent alone cannot call the inventory API.</>)}
        </Callout>
      </Step>

      <Step n={3} title={t('ai-agent が委任のトークン交換を要求する', 'ai-agent requests the delegated token exchange')} done={lastStatus === 200 && preset === 'normal'}>
        <div className="grid gap-2 md:grid-cols-4">
          {PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => choosePreset(p.id)}
              className={`rounded-lg border p-2.5 text-left text-xs transition-colors ${preset === p.id ? 'border-indigo-500 bg-indigo-50 ring-1 ring-indigo-500' : 'border-slate-200 bg-white hover:border-indigo-300'}`}
            >
              <div className="flex items-center gap-1.5">
                <span>{p.ok ? '✅' : '❌'}</span>
                <span className="font-semibold text-slate-800">{tr(p.title)}</span>
              </div>
            </button>
          ))}
        </div>
        <Expectation ok={presetInfo.ok && (preset !== 'normal' || !subjectPayload || !!mayAct)}>
          {preset === 'normal' && subjectPayload && !mayAct ? t('subject_token に may_act がないので、委任の交換は通らない (Step 0 → Step 1 をやり直そう)', 'subject_token has no may_act, so the delegated exchange will fail (redo Step 0 → Step 1)') : t(presetInfo.explain.ja, presetInfo.explain.en)}
        </Expectation>
        {preset === 'batch-actor' && (
          <Card>
            <div className="mb-2 text-sm font-semibold text-slate-800">{t('batch-service のトークンを用意する', 'Prepare a batch-service token')}</div>
            <HttpExchange
              spec={batchSpec}
              sendLabel={t('トークンを取得', 'Get token')}
              onResponse={(entry, json) => {
                if (entry.response?.status !== 200) return;
                const t = saveTokenResponse(json, { clientId: 'batch-service', via: 'client_credentials' }).find((x) => x.kind === 'access_token');
                if (t) setBatchActor(t.raw);
              }}
            />
            {batchActor && (
              <div className="mt-2 text-xs">
                {t('actor_token に使うトークン', 'Token used as actor_token')}: <TokenSummary raw={batchActor} />
              </div>
            )}
          </Card>
        )}
        {preset === 'spa-subject' && (
          <Card>
            <div className="mb-2 text-sm font-semibold text-slate-800">{t('spa のトークンを用意する', 'Prepare a spa token')}</div>
            <QuickLogin
              flow={SPA_FLOW}
              returnTo={RETURN_TO}
              clientId="spa"
              scope="openid"
              label={t('spa でログイン', 'Log in with spa')}
              onTokens={(saved) => {
                const t = saved.find((x) => x.kind === 'access_token');
                if (t) setSpaSubject(t.raw);
              }}
            />
            {spaSubject && (
              <div className="mt-2 text-xs">
                {t('subject_token に使うトークン', 'Token used as subject_token')}: <TokenSummary raw={spaSubject} />
              </div>
            )}
          </Card>
        )}
        <HttpExchange
          spec={exchangeSpec}
          sendLabel={t('交換する', 'Exchange')}
          disabled={!subjectRaw}
          onResponse={(entry, json) => {
            const status = entry.response?.status ?? 0;
            setLastStatus(status);
            if (status !== 200 || !json) return;
            const t = saveTokenResponse(json, { clientId: 'ai-agent', via: 'delegation', parentId: wallet.findByRaw(subjectRaw)?.id }).find((x) => x.kind === 'access_token');
            if (t) setDelegated({ raw: t.raw, subject: subjectRaw, json });
          }}
        />
        {lastStatus !== null && (
          <div className="text-xs">
            {t('結果', 'Result')}: {lastStatus === 200 ? t('✅ 成功', '✅ success') : `❌ ${lastStatus}`} / {t('予想', 'Prediction')}: {presetInfo.ok ? t('✅ 成功', '✅ success') : t('❌ 拒否', '❌ rejected')}{' '}
            {(lastStatus === 200) === presetInfo.ok ? <Badge color="green">{t('予想どおり', 'As predicted')}</Badge> : <Badge color="amber">{t('予想と違う (条件を確認してみよう)', 'Differs from prediction (check the conditions)')}</Badge>}
          </div>
        )}
      </Step>

      {delegated && delegatedPayload && (
        <Step n={4} title={t('委任されたトークンを確かめて、inventory-api を呼ぶ', 'Inspect the delegated token and call inventory-api')} done>
          <TokenSummary raw={delegated.raw} />
          {delegatedSubjectPayload && (
            <ClaimDiff
              before={delegatedSubjectPayload}
              after={delegatedPayload}
              beforeLabel="subject_token (agent-chat)"
              afterLabel={t('委任されたトークン', 'Delegated token')}
              focus={['typ', 'sub', 'preferred_username', 'azp', 'aud', 'scope', 'may_act', 'act', 'sid', 'resource_access', 'exp']}
            />
          )}
          <Callout kind="keycloak" title={t('読み取るところ', 'What to read')}>
            {t(<><ul>
              <li>
                <code>sub</code> / preferred_username は alice のまま。<code>azp</code> は agent-chat → ai-agent
              </li>
              <li>
                <code>may_act</code> が消えて <code>act</code> ({'{sub: ai-agent のサービスアカウント, client_id: "ai-agent"}'}) が入る。API はこれを見て「代理アクセス」と判断・記録できる
              </li>
              <li>
                <code>aud</code> は ai-agent → inventory-api、scope は「profile inventory」。aud とスコープは交換を要求したクライアント (ai-agent) の設定 (デフォルトスコープ inventory) から決まり、ロールは
                alice のもの (inventory-api の stock.read)
              </li>
              <li>
                <code>sid</code> がない: 委任のトークンは一時的な (transient) セッションで発行され、alice のログインセッションには紐づかない
              </li>
              <li>
                レスポンスに refresh_token はない (refresh_expires_in: {String(delegated.json.refresh_expires_in ?? '—')})。期限が切れたら ai-agent はもう一度交換する
              </li>
            </ul></>, <><ul>
              <li>
                <code>sub</code> / preferred_username stay alice. <code>azp</code> changes agent-chat → ai-agent
              </li>
              <li>
                <code>may_act</code> disappears and <code>act</code> ({'{sub: ai-agent service account, client_id: "ai-agent"}'}) appears. The API can use it to recognize and record "delegated access"
              </li>
              <li>
                <code>aud</code> changes ai-agent → inventory-api, scope is "profile inventory". aud and scope come from the requesting client's (ai-agent's) settings (default scope inventory); the roles are
                alice's (inventory-api stock.read)
              </li>
              <li>
                No <code>sid</code>: the delegated token is issued in a transient session and is not tied to alice's login session
              </li>
              <li>
                The response has no refresh_token (refresh_expires_in: {String(delegated.json.refresh_expires_in ?? '—')}). When it expires, ai-agent exchanges again
              </li>
            </ul></>)}
          </Callout>
          <HttpExchange
            spec={{
              from: 'ai-agent',
              to: 'inventory-api',
              label: t('委任されたトークンで在庫 API を呼ぶ', 'Call the inventory API with the delegated token'),
              method: 'GET',
              url: `${config.playgroundUrl}/mock/inventory-api/stock`,
              headers: [{ key: 'Authorization', value: `Bearer ${delegated.raw}`, hint: t('委任の交換で得たトークン (sub=alice, act=ai-agent)', 'Token from the delegated exchange (sub=alice, act=ai-agent)') }],
            }}
            sendLabel="GET /stock"
          />
          <Expectation ok={true}>{t('200。inventory-api のメッセージ「ai-agent が alice の代理でアクセスしています (act クレームあり = 委任)」', '200. inventory-api\'s message says ai-agent is accessing on behalf of alice (act claim present = delegation)')}</Expectation>
        </Step>
      )}

      <Callout kind="tip" title={t('試してみよう', 'Try it')}>
        {t(<><ul>
          <li>Step 0 で権限を削除してから Step 1 でログインし直す → ログインは成功するが may_act のないトークンになる</li>
          <li>
            Step 3 で「actor_token を送らない」→ 400「Subject token with a delegation claim is not allowed for standard token exchange」
          </li>
          <li>「batch-service のトークンを actor にする」→ 403「Client is not within the token audience」</li>
          <li>「spa のトークンを subject にする」→ 400「Invalid may_act claim in the subject_token」</li>
          <li>
            <Link to="/inspect/events">Keycloak イベント</Link> で TOKEN_EXCHANGE / TOKEN_EXCHANGE_ERROR を開く → details に actor、actor_type (client)、actor_id、subject_token_client_id、audience、scope、reason
            が残る。これが委任の監査証跡になる
          </li>
        </ul></>, <><ul>
          <li>Remove the permission in Step 0, then log in again in Step 1 → login succeeds but the token has no may_act</li>
          <li>
            In Step 3, "Omit actor_token" → 400 "Subject token with a delegation claim is not allowed for standard token exchange"
          </li>
          <li>"Use batch-service's token as actor" → 403 "Client is not within the token audience"</li>
          <li>"Use spa's token as subject" → 400 "Invalid may_act claim in the subject_token"</li>
          <li>
            Open TOKEN_EXCHANGE / TOKEN_EXCHANGE_ERROR in <Link to="/inspect/events">Keycloak events</Link> → details record actor, actor_type (client), actor_id, subject_token_client_id, audience, scope, reason.
            This is the audit trail for delegation
          </li>
        </ul></>)}
      </Callout>

      <Section
        title={t('委任の全体像 (シーケンス図)', 'Delegation overview (sequence diagram)')}
        aside={
          <Button
            small
            variant="secondary"
            onClick={() => {
              const now = Date.now();
              sessionStorage.setItem(SINCE_KEY, String(now));
              setSince(now);
              setSelectedId(undefined);
            }}
          >
            {t('ここから記録し直す', 'Restart recording from here')}
          </Button>
        }
      >
        <p className="text-xs text-slate-600">
          {t(<>この画面を開いてからの agent-chat / ai-agent / batch-service / spa / inventory-api / Keycloak の通信です (管理 API の呼び出しは除く)。矢印をクリックすると中身を表示します。</>, <>Calls among agent-chat / ai-agent / batch-service / spa / inventory-api / Keycloak since this page was opened (admin API calls excluded). Click an arrow to show its contents.</>)}
        </p>
        {diagramEntries.length ? (
          <SequenceDiagram entries={diagramEntries} selectedId={selectedId} onSelect={(e) => setSelectedId(e.id === selectedId ? undefined : e.id)} />
        ) : (
          <p className="text-xs text-slate-400">{t('まだ通信がありません。', 'No calls yet.')}</p>
        )}
        {selected && (
          <Card>
            <div className="mb-2 text-sm font-semibold text-slate-800">
              {selected.from} → {selected.to}: {selected.label}
            </div>
            <TraceDetail entry={selected} />
          </Card>
        )}
      </Section>

      <Callout kind="keycloak" title={t('管理コンソールで見るところ', 'Where to look in the admin console')}>
        {t(<><ul>
          <li>Realm settings → General → Admin permissions、左メニュー Permissions (Users の delegate 権限)</li>
          <li>Clients → agent-chat → Client scopes: delegation:client がオプションスコープ / Settings → Consent required</li>
          <li>Clients → ai-agent → Settings → Capability config の「Standard token exchange」と Service accounts roles</li>
          <li>Clients → ai-agent → Client scopes: デフォルトスコープ inventory (委任されたトークンの aud とロールの出どころ)</li>
        </ul></>, <><ul>
          <li>Realm settings → General → Admin permissions; left menu Permissions (Users delegate permission)</li>
          <li>Clients → agent-chat → Client scopes: delegation:client is an optional scope / Settings → Consent required</li>
          <li>Clients → ai-agent → Settings → Capability config → "Standard token exchange" and Service accounts roles</li>
          <li>Clients → ai-agent → Client scopes: default scope inventory (source of the delegated token's aud and roles)</li>
        </ul></>)}
      </Callout>

      <div className="flex flex-wrap gap-3 text-sm">
        <Link className="text-indigo-600 underline" to="/sts/exchange">
          {t('標準トークン交換 →', 'Standard token exchange →')}
        </Link>
        <Link className="text-indigo-600 underline" to="/sts/chain">
          {t('マイクロサービス連鎖 →', 'Microservice chain →')}
        </Link>
        <Link className="text-indigo-600 underline" to="/oauth/client-credentials">
          {t('クライアントクレデンシャル →', 'Client credentials →')}
        </Link>
        <Link className="text-indigo-600 underline" to="/inspect/events">
          {t('TOKEN_EXCHANGE イベントを見る →', 'View TOKEN_EXCHANGE events →')}
        </Link>
      </div>
    </Page>
  );
}
