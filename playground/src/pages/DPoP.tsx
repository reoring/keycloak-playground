import { useEffect, useState } from 'react';
import { HttpExchange, ResponseView } from '../components/HttpExchange';
import { JsonView } from '../components/JsonView';
import { openJwt } from '../components/JwtModal';
import { SequenceDiagram } from '../components/SequenceDiagram';
import { TokenSummary } from '../components/TokenPicker';
import { Badge, Button, Callout, Card, Expectation, ExternalLink, Page, Section, Step } from '../components/ui';
import { config, endpoints } from '../lib/config';
import { createSigningKey, signProof, type Experiment, type SigningKey } from '../lib/dpop';
import { responseJson, type RequestSpec } from '../lib/http';
import { t } from '../lib/i18n';
import { decodeJwt } from '../lib/jwt';
import { authorizeUrl, clearResult, codeTokenSpec, loadResult, prepareAuthorization, redirectToKeycloak } from '../lib/oauth';
import { Link } from '../lib/router';
import { newRunId, useTrace, type TraceEntry } from '../lib/trace';
import { saveTokenResponse } from '../lib/wallet';

const flow = 'dpop';
const ordersPath = '/mock/orders-api/dpop';

async function login() {
  const auth = await prepareAuthorization({ flow, returnTo: '/oauth/dpop', clientId: 'spa', scope: 'openid orders', prompt: 'login', loginHint: 'alice' });
  await redirectToKeycloak(auth.pending, authorizeUrl(auth.params), 'DPoP · PKCE');
}

function ProofPreview({ proof }: { proof: string }) {
  const { header, payload } = decodeJwt(proof)!;
  return (
    <div className="space-y-1 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <Badge color="indigo">dpop+jwt · ES256</Badge>
        <code className="break-all">
          {String(payload.htm)} {String(payload.htu)}
        </code>
        {!!payload.ath && <Badge color="sky">ath</Badge>}
        {!!payload.nonce && <Badge color="violet">nonce</Badge>}
      </div>
      <details>
        <summary className="cursor-pointer text-indigo-700">{t('署名したヘッダーとクレームを見る', 'Inspect signed header and claims')}</summary>
        <JsonView value={{ header, payload }} />
      </details>
      <p className="text-slate-500">
        {t(
          '作成から 10 秒経つと、未編集の証明は送信時に再署名します。実際の値はトレースで確認できます。',
          'An unedited proof older than 10 seconds is re-signed on send. See the trace for the actual values.',
        )}
      </p>
    </div>
  );
}

type RequestProps = {
  signer: SigningKey;
  spec: RequestSpec;
  runId: string;
  experiment?: Experiment;
  access?: string;
  nonce?: string;
  expected: number;
  sendLabel: string;
  onResult?: (entry: TraceEntry) => void;
  onReset?: () => void;
};

/** One editable proof per attempt. Keep the actual request in the trace, not the next preview. */
function SignedRequest({ signer, spec, runId, experiment = 'normal', access, nonce, expected, sendLabel, onResult, onReset }: RequestProps) {
  const [proof, setProof] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState('');
  const [entry, setEntry] = useState<TraceEntry>();
  const { method, url } = spec;
  useEffect(() => {
    if (experiment === 'missing') return;
    let active = true;
    void signProof(signer, method, url, experiment, access, nonce).then(
      (jwt) => {
        if (active) setProof(jwt);
      },
      (err) => {
        if (active) setError(String(err));
      },
    );
    return () => {
      active = false;
    };
  }, [signer, method, url, experiment, access, nonce, attempt]);

  async function prepare(current: RequestSpec) {
    const row = current.headers?.find((h) => h.key === 'DPoP' && h.enabled !== false && h.value === proof);
    if (!row || experiment === 'expired' || Date.now() / 1000 - Number(decodeJwt(proof)?.payload.iat) < 10) return current;
    const fresh = await signProof(signer, method, url, experiment, access, nonce);
    return { ...current, headers: current.headers?.map((h) => (h === row ? { ...h, value: fresh } : h)) };
  }

  function reset() {
    onReset?.();
    setEntry(undefined);
    setProof('');
    setError('');
    setAttempt(attempt + 1);
  }

  if (error) return <Callout kind="danger">{error}</Callout>;
  if (!proof && experiment !== 'missing') return <p>{t('署名中…', 'Signing…')}</p>;
  if (entry) {
    const json = responseJson(entry);
    const actual = entry.response?.status;
    const matches = actual === expected && (expected !== 401 || url !== config.playgroundUrl + ordersPath || json?.error === 'use_dpop_nonce');
    const sent = entry.request?.headers.DPoP;
    return (
      <Card className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <Badge color={matches ? 'green' : 'amber'}>
            {matches ? t('予想どおり', 'As expected') : t('予想と違う', 'Unexpected')} · {actual ?? '—'}
          </Badge>
          {!!json?.error && <code>{String(json.error)}</code>}
          {sent && (
            <Button small variant="ghost" onClick={() => openJwt(sent)}>
              {t('送った証明', 'Sent proof')}
            </Button>
          )}
          {!nonce && (
            <Button small variant="secondary" onClick={reset}>
              {t('もう一度準備', 'Prepare again')}
            </Button>
          )}
        </div>
        {entry.error && <Callout kind="danger">{entry.error}</Callout>}
        {!!json?.error_description && <p className="text-sm">{String(json.error_description)}</p>}
        <details open={method === 'GET' && actual === 200}>
          <summary className="cursor-pointer text-xs text-indigo-700">{t('レスポンスとヘッダー', 'Response and headers')}</summary>
          <ResponseView entry={entry} />
        </details>
      </Card>
    );
  }
  const headers = [...(spec.headers ?? [])];
  if (access)
    headers.push({ key: 'Authorization', value: `DPoP ${access}`, hint: t('Bearer ではなく DPoP スキームで送信', 'Use the DPoP scheme, not Bearer') });
  if (proof) headers.push({ key: 'DPoP', value: proof, hint: t('このリクエストだけに使う署名済み JWT', 'Signed JWT for this request only') });
  return (
    <HttpExchange
      spec={{ ...spec, headers }}
      runId={runId}
      prepare={prepare}
      sendLabel={sendLabel}
      onResponse={(e) => {
        setEntry(e);
        onResult?.(e);
      }}
    >
      {proof && (
        <div className="flex flex-wrap items-start justify-between gap-2">
          <ProofPreview proof={proof} />
          <Button small variant="secondary" onClick={reset}>
            {t('証明を作り直す', 'New proof')}
          </Button>
        </div>
      )}
    </HttpExchange>
  );
}

function UserInfo({ signer, access, runId }: { signer: SigningKey; access: string; runId: string }) {
  const [mode, setMode] = useState<Experiment>('normal');
  const cases: Record<Experiment, [string, string]> = {
    normal: [
      t('正しい証明', 'Valid proof'),
      t('発行時の鍵で署名し、ath でこのトークンを指定します。', 'The original key signs the proof and ath identifies this access token.'),
    ],
    missing: [t('証明なし', 'No proof'), t('トークンだけでは鍵の所持を示せません。', 'The token alone cannot demonstrate possession of the key.')],
    method: ['htm', t('GET に対して POST と署名します。', 'Sign for POST but send GET.')],
    uri: ['htu', t('署名したパスが送信先と異なります。', 'The signed path differs from the destination.')],
    hash: ['ath', t('別の文字列のハッシュはトークンと一致しません。', 'A hash of another string will not match the token.')],
    key: [
      t('別の鍵', 'Different key'),
      t('署名自体は正しくても公開鍵の指紋が cnf.jkt と異なります。', 'The signature is valid, but the public key thumbprint differs from cnf.jkt.'),
    ],
    expired: ['iat', t('10 分前の時刻で署名します。', 'Set the proof time to ten minutes ago.')],
  };
  return (
    <Step n={3} title={t('Keycloak の UserInfo で証明を試す', 'Test proofs at Keycloak UserInfo')}>
      <div className="flex flex-wrap gap-2">
        {(Object.keys(cases) as Experiment[]).map((id) => (
          <Button key={id} small variant={mode === id ? 'primary' : 'secondary'} onClick={() => setMode(id)}>
            {cases[id][0]}
          </Button>
        ))}
      </div>
      <Expectation ok={mode === 'normal'}>{cases[mode][1]}</Expectation>
      <SignedRequest
        key={mode}
        signer={signer}
        runId={runId}
        access={access}
        experiment={mode}
        expected={mode === 'normal' ? 200 : 401}
        spec={{ from: 'spa', method: 'GET', url: endpoints().userinfo, label: `UserInfo · ${cases[mode][0]}` }}
        sendLabel={t('UserInfo を呼ぶ', 'Call UserInfo')}
      />
    </Step>
  );
}

function Orders({ signer, access, runId }: { signer: SigningKey; access: string; runId: string }) {
  const [nonce, setNonce] = useState('');
  const [done, setDone] = useState(false);
  const spec: RequestSpec = { from: 'spa', method: 'GET', url: config.playgroundUrl + ordersPath, label: 'orders-api · DPoP' };
  return (
    <Step n={4} title={t('注文 API の nonce に応答する', 'Respond to the orders API nonce')} done={done}>
      <p className="text-sm">
        {t(
          'ここからは playground の orders-api が検証します。Keycloak とは別のサーバーです。',
          'Here the playground’s orders-api verifies the proof independently of Keycloak.',
        )}
      </p>
      <Expectation ok={false}>
        {t(
          '初回は 401 use_dpop_nonce。レスポンスの DPoP-Nonce を確認します。',
          'Expect 401 use_dpop_nonce on the first call. Look for DPoP-Nonce in the response.',
        )}
      </Expectation>
      <SignedRequest
        signer={signer}
        spec={spec}
        runId={runId}
        access={access}
        expected={401}
        sendLabel={t('注文を取得', 'Get orders')}
        onReset={() => {
          setNonce('');
          setDone(false);
        }}
        onResult={(e) => {
          setNonce(e.response?.status === 401 && responseJson(e)?.error === 'use_dpop_nonce' ? (e.response.headers['dpop-nonce'] ?? '') : '');
        }}
      />
      {nonce && (
        <>
          <div className="break-all font-mono text-xs">DPoP-Nonce: {nonce}</div>
          <Expectation ok>
            {t(
              '60 秒以内に新しい jti とこの nonce で 1 回だけ再送します。order.read が必要です。期限切れなら初回のリクエストからやり直してください。',
              'Retry once within 60 seconds with a fresh jti and this nonce. Requires order.read. If it expires, start with the first request again.',
            )}
          </Expectation>
          <SignedRequest
            key={nonce}
            signer={signer}
            spec={{ ...spec, label: 'orders-api · nonce' }}
            runId={runId}
            access={access}
            nonce={nonce}
            expected={200}
            sendLabel={t('nonce 付きで再送', 'Retry with nonce')}
            onResult={(e) => setDone(e.response?.status === 200)}
          />
        </>
      )}
    </Step>
  );
}

type Tokens = { access: string; refresh?: string; jkt: string };

export function DPoP() {
  const [result] = useState(() => loadResult(flow));
  const [signer, setSigner] = useState<SigningKey>();
  const [tokens, setTokens] = useState<Tokens>();
  const [issuance, setIssuance] = useState<TraceEntry>();
  const [problem, setProblem] = useState('');
  const [runId] = useState(newRunId);
  const [refreshMode, setRefreshMode] = useState<Experiment>('normal');
  const entries = useTrace().filter((e) => e.runId === runId);
  useEffect(() => {
    if (!result?.params.code) return;
    clearResult(flow);
    void createSigningKey().then(setSigner, (err) => setProblem(String(err)));
  }, [result]);

  function accept(entry: TraceEntry) {
    setProblem('');
    if (entry.response?.status !== 200 || !signer) return;
    const json = responseJson(entry);
    const access = json?.access_token;
    const cnf = typeof access === 'string' ? (decodeJwt(access)?.payload.cnf as { jkt?: string } | undefined) : undefined;
    if (typeof access !== 'string' || json?.token_type !== 'DPoP' || cnf?.jkt !== signer.jkt) {
      setProblem(t('この鍵に結び付いた DPoP トークンではありません。もう一度ログインしてください。', 'Not a DPoP token bound to this key. Log in again.'));
      return;
    }
    if (!tokens) setIssuance(entry);
    saveTokenResponse(json, { clientId: 'spa', via: 'DPoP' });
    setTokens({ access, refresh: typeof json.refresh_token === 'string' ? json.refresh_token : tokens?.refresh, jkt: cnf.jkt });
  }

  return (
    <Page
      title="DPoP · RFC 9449"
      lead={t(
        'PKCE が守るのは認可コードです。発行後のトークンを使うときにも、同じ秘密鍵を持っていることを証明してみましょう。',
        'PKCE protects the authorization code. With DPoP, prove you still hold the same private key each time you use the token.',
      )}
    >
      <Step n={1} title={t('spa でログインする', 'Log in as spa')} done={!!signer}>
        <div className="flex flex-wrap items-center gap-3">
          <Button variant={signer ? 'secondary' : 'primary'} onClick={() => void login().catch((err) => setProblem(String(err)))}>
            {signer ? t('最初からやり直す', 'Start over') : t('Keycloak でログイン', 'Log in with Keycloak')}
          </Button>
          <code className="text-xs">alice / alice · PKCE S256 · openid orders</code>
        </div>
        <p className="text-xs text-slate-600">
          {t(
            'ログイン後、ブラウザで P-256 鍵を生成します。ウォレットにはトークンだけを保存します。このページを離れると秘密鍵は失われます。',
            'After login the browser generates a P-256 key. Only tokens go to the wallet. Leaving this page discards the private key.',
          )}
        </p>
        {result?.params.error && (
          <Callout kind="danger">
            {result.params.error}: {result.params.error_description}
          </Callout>
        )}
        {problem && <Callout kind="warn">{problem}</Callout>}
      </Step>
      <Step n={2} title={t('公開鍵の指紋と cnf.jkt を比べる', 'Compare the public key thumbprint with cnf.jkt')} done={!!tokens}>
        {signer && result ? (
          <>
            <Card className="space-y-2 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <Badge color="indigo">ES256 · P-256</Badge>
                {tokens && <Badge color="green">token_type = DPoP · {t('一致', 'Match')}</Badge>}
              </div>
              <div className="break-all font-mono">JWK SHA-256: {signer.jkt}</div>
              {tokens && (
                <>
                  <div className="break-all font-mono">AT cnf.jkt: {tokens.jkt}</div>
                  <TokenSummary raw={tokens.access} />
                </>
              )}
              {issuance && (
                <details>
                  <summary className="cursor-pointer text-indigo-700">{t('最初の証明とトークン応答', 'Initial proof and token response')}</summary>
                  {issuance.request?.headers.DPoP && <JsonView value={decodeJwt(issuance.request.headers.DPoP)?.payload} />}
                  <ResponseView entry={issuance} />
                </details>
              )}
            </Card>
            {!tokens && (
              <>
                <Expectation ok>
                  {t(
                    '認可コードを交換するときに DPoP ヘッダーを付けます。証明の jwk は公開鍵だけで、まだ ath はありません。',
                    'Exchange the code with a DPoP header. The proof contains only the public JWK and no ath yet.',
                  )}
                </Expectation>
                <SignedRequest
                  signer={signer}
                  runId={runId}
                  spec={{ ...codeTokenSpec(result), label: 'DPoP · authorization_code' }}
                  expected={200}
                  sendLabel={t('トークンを取得', 'Get tokens')}
                  onResult={accept}
                />
              </>
            )}
          </>
        ) : (
          <p className="text-sm">{t('ログインすると、証明付きのトークン要求を編集できます。', 'Log in to edit a token request with a signed proof.')}</p>
        )}
      </Step>
      {signer && tokens && (
        <>
          <UserInfo key={tokens.access} signer={signer} access={tokens.access} runId={runId} />
          <Orders key={'orders-' + tokens.access} signer={signer} access={tokens.access} runId={runId} />
          {tokens.refresh && (
            <Step n={5} title={t('同じ鍵でトークンを更新する', 'Refresh with the same key')}>
              <div className="flex flex-wrap gap-2">
                <Button small variant={refreshMode === 'normal' ? 'primary' : 'secondary'} onClick={() => setRefreshMode('normal')}>
                  {t('同じ鍵', 'Same key')}
                </Button>
                <Button small variant={refreshMode === 'key' ? 'primary' : 'secondary'} onClick={() => setRefreshMode('key')}>
                  {t('別の鍵', 'Different key')}
                </Button>
              </div>
              <Expectation ok={refreshMode === 'normal'}>
                {t(
                  '公開クライアントの更新には発行時の鍵が必要です。成功すると上のトークンと API 用の証明も切り替わります。',
                  'A public client must use the original key. Success replaces the token and API proofs above.',
                )}
              </Expectation>
              <SignedRequest
                key={refreshMode}
                signer={signer}
                runId={runId}
                experiment={refreshMode}
                expected={refreshMode === 'normal' ? 200 : 400}
                sendLabel={t('更新する', 'Refresh tokens')}
                onResult={accept}
                spec={{
                  from: 'spa',
                  method: 'POST',
                  url: endpoints().token,
                  label: 'DPoP · refresh_token',
                  params: [
                    { key: 'grant_type', value: 'refresh_token', hint: t('再ログインせずに更新する', 'Refresh without logging in again') },
                    { key: 'client_id', value: 'spa', hint: t('発行を受けた公開クライアント', 'Public client that obtained the token') },
                    { key: 'refresh_token', value: tokens.refresh, hint: t('直近の応答で受け取った値', 'From the latest token response') },
                  ],
                }}
              />
            </Step>
          )}
        </>
      )}
      {entries.length > 0 && (
        <Section title={t('今回の通信', 'This run')}>
          <SequenceDiagram entries={entries} />
        </Section>
      )}
      <Section title={t('証明の読み方', 'Reading the proof')}>
        <Card className="space-y-2 text-sm">
          <p>
            {t(
              'jti は毎回新しい ID、iat は作成時刻です。htm はメソッド、htu はクエリとフラグメントを除いた URI。Compose の Keycloak は中継後の keycloak:8080 を照合します。',
              'jti is a fresh ID and iat is the issue time. htm is the method; htu excludes query and fragment. In Compose, Keycloak checks the forwarded destination at keycloak:8080.',
            )}
          </p>
          <p>
            {t(
              'API にだけ付ける ath はアクセストークンの SHA-256。cnf.jkt は公開鍵の指紋です。注文 API は署名、これらの値、時刻、jti の重複と nonce を照合します。',
              'ath hashes the access token with SHA-256 for API requests only. cnf.jkt identifies the public key. The orders API checks the signature, these values, proof age, jti uniqueness and nonce.',
            )}
          </p>
          <p>
            {t(
              'mTLS は TLS 層で証明書を使います。DPoP は HTTP 層の仕組みで、クライアント認証や権限チェックの代わりにはなりません。秘密鍵が取り出せなくても XSS で署名操作を呼ばれる可能性があります。',
              'mTLS uses certificates at the TLS layer. DPoP works at the HTTP layer and replaces neither client authentication nor authorization. Even a non-exportable key can be used to sign by code running through XSS.',
            )}
          </p>
          <div className="flex flex-wrap gap-3">
            <ExternalLink href="https://www.issoh.co.jp/tech/details/21131/">
              {t('参考：一創「DPoPとは？」', 'Source: ISSOH’s DPoP guide (Japanese)')}
            </ExternalLink>
            <ExternalLink href="https://www.rfc-editor.org/rfc/rfc9449.html">RFC 9449</ExternalLink>
            <Link to="/inspect/discovery" className="text-indigo-700">
              Discovery · dpop_signing_alg_values_supported
            </Link>
          </div>
        </Card>
      </Section>
    </Page>
  );
}
