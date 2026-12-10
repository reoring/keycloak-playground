import { useState } from 'react';
import { HttpExchange } from '../components/HttpExchange';
import { JwtView } from '../components/JwtView';
import { Badge, Callout, Card, Expectation, Field, Page, Section, Select, Step } from '../components/ui';
import { config, endpoints } from '../lib/config';
import { clientAuthRows, type ClientAuthMethod, type RequestSpec } from '../lib/http';
import { audOf, decodeJwt } from '../lib/jwt';
import { t, tr } from '../lib/i18n';
import { CLIENTS, GRANT } from '../lib/realm';
import { Link } from '../lib/router';
import { saveTokenResponse, type WalletToken } from '../lib/wallet';

const CLIENT_ID = 'batch-service';

export function ClientCredentials() {
  const [authMethod, setAuthMethod] = useState<ClientAuthMethod>('client_secret_basic');
  const [token, setToken] = useState<WalletToken | null>(null);
  const client = CLIENTS[CLIENT_ID];
  const ca = clientAuthRows(CLIENT_ID, authMethod);
  const spec: RequestSpec = {
    from: CLIENT_ID,
    to: 'keycloak',
    label: t('クライアントクレデンシャルでトークンを取得', 'Get a token with client credentials'),
    method: 'POST',
    url: endpoints().token,
    headers: ca.headers,
    params: [
      {
        key: 'grant_type',
        value: GRANT.clientCredentials,
        hint: t('ユーザーなし。クライアント自身の資格情報だけでトークンをもらう', 'No user. The client gets a token using only its own credentials'),
      },
      {
        key: 'scope',
        value: 'inventory',
        enabled: false,
        hint: t(
          '任意。batch-service のデフォルトスコープ (inventory など) は指定しなくても付く。openid を足すと Keycloak は ID トークンも返す (リフレッシュトークンは返らない)',
          "Optional. batch-service's default scopes (inventory, etc.) are added without asking. Add openid and Keycloak also returns an ID token (no refresh token is returned)",
        ),
      },
      ...ca.params,
    ],
  };
  const payload = decodeJwt(token?.raw)?.payload;
  const bearer = token
    ? [
        {
          key: 'Authorization',
          value: `Bearer ${token.raw}`,
          hint: t('batch-service のサービスアカウントのアクセストークン', "Access token of batch-service's service account"),
        },
      ]
    : [];

  return (
    <Page
      title={t('クライアントクレデンシャル', 'Client Credentials')}
      lead={t(
        <>
          <p>
            ユーザーが介在しないバッチやサーバー間通信のためのグラントです。クライアントが自分の <code>client_id</code> / <code>client_secret</code> だけでトークンエンドポイントに要求し、
            <strong>クライアント自身</strong>
            の権限のトークンを受け取ります。ブラウザもリダイレクトも登場しません。
          </p>
          <p>
            Keycloak では、クライアントの「Service accounts roles」を ON にすると、そのクライアント専用の
            <strong>サービスアカウントユーザー</strong> (<code>service-account-{CLIENT_ID}</code>) が作られ、トークンの <code>sub</code>{' '}
            はこのユーザーになります。権限はこのユーザーに割り当てたロールで決まります。
          </p>
        </>,
        <>
          <p>
            A grant for batch jobs and server-to-server communication with no user involved. The client calls the token endpoint with only its own <code>client_id</code> / <code>client_secret</code>{' '}
            and receives a token carrying the permissions of <strong>the client itself</strong>. No browser or redirect is involved.
          </p>
          <p>
            In Keycloak, turning on the client's "Service accounts roles" creates a dedicated <strong>service account user</strong> for that client (<code>service-account-{CLIENT_ID}</code>), and the
            token's <code>sub</code> is this user. Its permissions are determined by the roles assigned to this user.
          </p>
        </>,
      )}
    >
      <Step n={1} title={t(`${CLIENT_ID} がトークンを要求する`, `${CLIENT_ID} requests a token`)} done={!!token}>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <code className="font-mono text-sm font-semibold">{CLIENT_ID}</code>
          <Badge color="amber">{client.type}</Badge>
          <Badge color="violet">{t('サービスアカウント', 'Service account')}</Badge>
          <span className="text-slate-600">{tr(client.description)}</span>
        </div>
        <Field label={t('クライアント認証', 'Client authentication')}>
          <Select
            value={authMethod}
            onChange={(v) => setAuthMethod(v as ClientAuthMethod)}
            options={[
              {
                value: 'client_secret_basic',
                label: t('client_secret_basic (Authorization ヘッダー)', 'client_secret_basic (Authorization header)'),
              },
              {
                value: 'client_secret_post',
                label: t('client_secret_post (ボディに client_secret)', 'client_secret_post (client_secret in body)'),
              },
            ]}
          />
        </Field>
        <HttpExchange
          spec={spec}
          sendLabel={t('トークンを取得', 'Get token')}
          onResponse={(entry, json) => {
            if (entry.response?.status !== 200) {
              setToken(null);
              return;
            }
            setToken(
              saveTokenResponse(json, {
                clientId: CLIENT_ID,
                via: 'client_credentials',
              }).find((tok) => tok.kind === 'access_token') ?? null,
            );
          }}
        />
        <Callout kind="tip" title={t('試してみよう', 'Try it')}>
          <ul>
            <li>
              {t(
                <>
                  client_secret (Basic ヘッダーなら Base64 の中身、post ならボディの <code>client_secret</code>) を 1 文字変えて送る → <code>401 unauthorized_client</code> "Invalid client or Invalid
                  client credentials"
                </>,
                <>
                  Change one character of client_secret (inside the Base64 for the Basic header, or <code>client_secret</code> in the body for post) and send → <code>401 unauthorized_client</code>{' '}
                  "Invalid client or Invalid client credentials"
                </>,
              )}
            </li>
            <li>
              {t(
                <>
                  <code>scope</code> 行を有効にして値を <code>openid</code> にする → Keycloak は ID トークン (sub = サービスアカウント) も返すが、リフレッシュトークンは返らない。scope に openid
                  が入るので UserInfo も呼べるようになる
                </>,
                <>
                  Enable the <code>scope</code> row and set it to <code>openid</code> → Keycloak also returns an ID token (sub = the service account), but no refresh token. With openid in scope,
                  UserInfo can be called too
                </>,
              )}
            </li>
          </ul>
        </Callout>
      </Step>

      {token && payload && (
        <Step n={2} title={t('サービスアカウントのトークンを見る', 'Inspect the service account token')} done>
          <div className="flex flex-wrap gap-2 text-xs">
            <Badge color="sky">preferred_username: {String(payload.preferred_username)}</Badge>
            <Badge>client_id: {String(payload.client_id)}</Badge>
            <Badge color="amber">aud: {audOf(payload).join(', ') || t('(なし)', '(none)')}</Badge>
            <Badge>scope: {String(payload.scope)}</Badge>
          </div>
          <Card>
            <ul className="list-disc space-y-1 pl-5 text-xs text-slate-700">
              <li>
                {t(
                  <>
                    <code>sub</code> はサービスアカウントユーザーの ID、
                    <code>preferred_username</code> は <code>service-account-batch-service</code>
                  </>,
                  <>
                    <code>sub</code> is the service account user's ID; <code>preferred_username</code> is <code>service-account-batch-service</code>
                  </>,
                )}
              </li>
              <li>
                {t(
                  <>
                    <code>client_id: "batch-service"</code> クレームは <code>service_account</code> スコープが入れる (ユーザーのトークンにはない)
                  </>,
                  <>
                    The <code>client_id: "batch-service"</code> claim is added by the <code>service_account</code> scope (user tokens don't have it)
                  </>,
                )}
              </li>
              <li>
                {t(
                  <>
                    レスポンスに <code>refresh_token</code> はない (<code>refresh_expires_in</code> は 0)。<code>id_token</code> も scope に openid
                    を要求しない限り返らない。期限が切れたらもう一度クライアントクレデンシャルで取り直せばよい
                  </>,
                  <>
                    The response has no <code>refresh_token</code> (<code>refresh_expires_in</code> is 0). No <code>id_token</code> either unless openid is requested in scope. When it expires, just
                    get a new one with client credentials again
                  </>,
                )}
              </li>
              <li>
                {t(
                  <>
                    <code>aud: inventory-api</code> と <code>resource_access.inventory-api.roles: [stock.read]</code> は、デフォルトスコープ <code>inventory</code> (audience マッパー)
                    と、サービスアカウントに割り当てた inventory-api の stock.read ロールから来る
                  </>,
                  <>
                    <code>aud: inventory-api</code> and <code>resource_access.inventory-api.roles: [stock.read]</code> come from the default scope <code>inventory</code> (audience mapper) and the
                    inventory-api stock.read role assigned to the service account
                  </>,
                )}
              </li>
            </ul>
          </Card>
          <JwtView raw={token.raw} />
        </Step>
      )}

      {token && (
        <Step n={3} title={t('このトークンで API を呼ぶ', 'Call APIs with this token')}>
          <Section title={t('inventory-api (aud に含まれる)', 'inventory-api (in aud)')}>
            <Expectation ok>
              {t(
                'aud に inventory-api があり、stock.read ロールもある。message にサービスアカウントからのアクセスであることが出る',
                'aud contains inventory-api and the stock.read role is present. The message shows the access comes from a service account',
              )}
            </Expectation>
            <HttpExchange
              spec={{
                from: CLIENT_ID,
                to: 'inventory-api',
                label: t('サービスアカウントで在庫 API を呼ぶ', 'Call the inventory API as the service account'),
                method: 'GET',
                url: `${config.playgroundUrl}/mock/inventory-api/stock`,
                headers: bearer,
              }}
              sendLabel="GET /stock"
            />
          </Section>
          <Section title={t('orders-api (aud に含まれない)', 'orders-api (not in aud)')}>
            <Expectation ok={false}>
              {t('aud に orders-api がないので、orders-api はトークンを拒否する (401、checks の aud が ✗)', 'aud lacks orders-api, so orders-api rejects the token (401, aud check ✗)')}
            </Expectation>
            <HttpExchange
              spec={{
                from: CLIENT_ID,
                to: 'orders-api',
                label: t('サービスアカウントで注文 API を呼ぶ', 'Call the orders API as the service account'),
                method: 'GET',
                url: `${config.playgroundUrl}/mock/orders-api/orders`,
                headers: bearer,
              }}
              sendLabel="GET /orders"
            />
          </Section>
          <Callout kind="info">
            {t(
              'aud (audience) は「このトークンを受け取ってよい相手」です。署名が正しくても、自分宛てでないトークンを受け付けるとトークンの使い回し (別 API への転用) を許してしまいます。',
              'aud (audience) means "who may accept this token". Even with a valid signature, accepting a token not addressed to you allows token reuse (replaying it against another API).',
            )}
          </Callout>
        </Step>
      )}

      <Callout kind="keycloak" title={t('管理コンソールで見るところ', 'Where to look in the admin console')}>
        <ul>
          <li>
            {t(
              'Clients → batch-service → Settings → Capability config: Client authentication ON + Service accounts roles ON (= クライアントクレデンシャルを許可)',
              'Clients → batch-service → Settings → Capability config: Client authentication ON + Service accounts roles ON (= client credentials allowed)',
            )}
          </li>
          <li>
            {t(
              'Clients → batch-service → Service accounts roles: inventory-api の stock.read が割り当てられている',
              "Clients → batch-service → Service accounts roles: inventory-api's stock.read is assigned",
            )}
          </li>
          <li>
            {t('Clients → batch-service → Client scopes: inventory / service_account がデフォルトスコープ', 'Clients → batch-service → Client scopes: inventory / service_account are default scopes')}
          </li>
          <li>
            {t(
              <>
                Keycloak は、ユーザー (ここではサービスアカウント) がロールスコープ設定のロールを 1 つも持たないクライアントスコープをトークンから外す。 そのため ai-agent
                自身のクライアントクレデンシャルのトークンには inventory スコープが付かない (scope は "profile" だけ、aud なし)。ai-agent のサービスアカウントには inventory-api のロールがないため
              </>,
              <>
                Keycloak drops from the token any client scope for which the user (here, the service account) has none of the roles in its role scope mappings. That is why ai-agent's own client
                credentials token gets no inventory scope (scope is just "profile", no aud): ai-agent's service account has no inventory-api roles
              </>,
            )}
          </li>
        </ul>
      </Callout>

      <Callout kind="info" title={t('関連ページ', 'Related pages')}>
        <ul>
          <li>
            {t(
              <>
                <Link to="/oidc/token-tools">UserInfo</Link> にこのトークンを送る → (scope に openid を足していなければ) 403 insufficient_scope
              </>,
              <>
                Send this token to <Link to="/oidc/token-tools">UserInfo</Link> → 403 insufficient_scope (unless you added openid to scope)
              </>,
            )}
          </li>
          <li>
            {t(
              <>
                <Link to="/oidc/token-tools">イントロスペクション</Link>: inventory-api で問い合わせると active: true、batch-service 自身では active: false (aud にいないため)
              </>,
              <>
                <Link to="/oidc/token-tools">Introspection</Link>: queried as inventory-api it is active: true; as batch-service itself, active: false (not in aud)
              </>,
            )}
          </li>
          <li>
            {t(
              <>
                <Link to="/sts/delegation">委任</Link>: ai-agent はクライアントクレデンシャルのトークンを actor_token にしてユーザーの代理になる
              </>,
              <>
                <Link to="/sts/delegation">Delegation</Link>: ai-agent uses its client credentials token as the actor_token to act on behalf of a user
              </>,
            )}
          </li>
        </ul>
      </Callout>
    </Page>
  );
}
