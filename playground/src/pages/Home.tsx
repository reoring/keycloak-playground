import { Badge, Callout, Card, CopyButton, ExternalLink, Page, Section } from '../components/ui';
import { SimulatorIntro } from '../components/SimulatorIntro';
import { simulated } from '../lib/simulation';
import { config, endpoints } from '../lib/config';
import { t, tr, type Text } from '../lib/i18n';
import { CLIENTS, USERS } from '../lib/realm';
import { Link } from '../lib/router';

const TOURS: Array<{ to: string; title: Text; body: Text }> = [
  {
    to: '/oidc/auth-code',
    title: { ja: '1. ログインしてトークンを取る', en: '1. Log in and get tokens' },
    body: {
      ja: 'spa で認可コードフロー + PKCE。state / nonce / code_verifier が何を守っているかを 1 ステップずつ確認する',
      en: 'Authorization code flow + PKCE with spa. See step by step what state / nonce / code_verifier protect against',
    },
  },
  {
    to: '/inspect/tokens',
    title: { ja: '2. トークンの中身を読む', en: '2. Read what is inside a token' },
    body: {
      ja: 'ID トークンとアクセストークンの aud / azp / scope / ロールの違い。署名検証も試せる',
      en: 'How aud / azp / scope / roles differ between ID tokens and access tokens. Try signature verification too',
    },
  },
  {
    to: '/sts/chain',
    title: { ja: '3. API から API を呼ぶ', en: '3. Call an API from an API' },
    body: {
      ja: 'orders-api が inventory-api を呼ぶとき、トークンを転送するとなぜ失敗し、交換するとなぜ通るのか',
      en: 'When orders-api calls inventory-api: why forwarding the token fails and exchanging it works',
    },
  },
  {
    to: '/sts/exchange',
    title: { ja: '4. トークン交換のルール', en: '4. The rules of token exchange' },
    body: {
      ja: 'scope は足す、audience は絞る。成功するケースと拒否されるケースを 12 通り試す',
      en: 'scope adds, audience narrows. Try 12 cases that succeed or get rejected',
    },
  },
  {
    to: '/sts/delegation',
    title: { ja: '5. 委任 (AI エージェント)', en: '5. Delegation (AI agent)' },
    body: {
      ja: 'ユーザーが同意した範囲で、エージェントが「代理であること」を明示したトークン (act クレーム) を得る',
      en: 'Within what the user consented to, an agent gets a token that states it acts on the user’s behalf (act claim)',
    },
  },
  {
    to: '/inspect/events',
    title: { ja: '6. Keycloak 側の記録を見る', en: '6. Look at Keycloak’s records' },
    body: {
      ja: 'LOGIN / CODE_TO_TOKEN / TOKEN_EXCHANGE などのイベントとセッションの変化',
      en: 'Events such as LOGIN / CODE_TO_TOKEN / TOKEN_EXCHANGE and how sessions change',
    },
  },
];

function UrlCell({ href }: { href: string }) {
  return (
    <span className="flex items-center gap-2">
      <a className="font-mono break-all text-indigo-700 hover:underline" href={href} target="_blank" rel="noreferrer">
        {href}
      </a>
      <CopyButton text={href} />
    </span>
  );
}

/** ログイン先の URL とアカウント。最初に必要になる情報なのでページの先頭に置く */
function ConnectionInfo() {
  const ep = endpoints();
  const rows: Array<{ name: string; href: string; login: string; note: string }> = [
    { name: t('この playground', 'This playground'), href: config.playgroundUrl, login: '—', note: t('いま見ている画面', 'The UI you are looking at') },
    {
      name: t('Keycloak 管理コンソール', 'Keycloak admin console'),
      href: ep.adminConsole,
      login: 'admin / admin',
      note: t('master レルムの管理者。playground レルムの設定 (クライアント・スコープ・ユーザー) を変更できる', 'Administrator in the master realm. Can change the playground realm’s clients, scopes and users'),
    },
    {
      name: t('アカウントコンソール', 'Account console'),
      href: ep.accountConsole,
      login: USERS.map((u) => `${u.username} / ${u.password}`).join(', '),
      note: t('playground レルムのエンドユーザーとして、セッションや同意したアプリを確認する', 'As an end user of the playground realm, review your sessions and the apps you consented to'),
    },
  ];
  const refs: Array<{ name: string; href: string }> = [
    { name: 'Issuer (iss)', href: config.issuer },
    { name: 'Discovery', href: ep.discovery },
    { name: 'JWKS (jwks_uri)', href: ep.certs },
  ];
  return (
    <Section title={t('接続情報', 'Connection info')}>
      <Card>
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-slate-200 text-left text-slate-500">
              <th className="w-44 py-1">{t('画面', 'UI')}</th>
              <th className="py-1">URL</th>
              <th className="w-56 py-1">{t('ログイン', 'Login')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.href} className="border-b border-slate-100 align-top">
                <td className="py-1.5 pr-2">
                  <div className="font-semibold text-slate-800">{r.name}</div>
                  <div className="text-[11px] text-slate-500">{r.note}</div>
                </td>
                <td className="py-1.5 pr-2">
                  <UrlCell href={r.href} />
                </td>
                <td className="py-1.5 font-mono text-slate-800">{r.login}</td>
              </tr>
            ))}
            {refs.map((r) => (
              <tr key={r.href} className="border-b border-slate-100 align-top">
                <td className="py-1.5 pr-2 font-semibold text-slate-800">{r.name}</td>
                <td className="py-1.5 pr-2" colSpan={2}>
                  <UrlCell href={r.href} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      <Card>
        <h3 className="mb-1 text-xs font-semibold text-slate-600">
          {t('playground レルムのユーザー (フローのログイン画面で使う)', 'Users of the playground realm (use them on the login page during the flows)')}
        </h3>
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-slate-200 text-left text-slate-500">
              <th className="w-28 py-1 pr-3">{t('ユーザー', 'User')}</th>
              <th className="w-28 py-1 pr-3">{t('パスワード', 'Password')}</th>
              <th className="py-1">{t('ロール / グループ', 'Roles / groups')}</th>
            </tr>
          </thead>
          <tbody>
            {USERS.map((u) => (
              <tr key={u.username} className="border-b border-slate-100">
                <td className="py-1.5 pr-3 font-mono font-semibold">{u.username}</td>
                <td className="py-1.5 pr-3 font-mono">{u.password}</td>
                <td className="py-1.5 text-slate-700">{tr(u.summary)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-2 text-[11px] text-slate-500">
          {t(
            'admin は master レルムの管理者で、playground レルムのフローではログインできません。逆に alice などは管理コンソールに入れません。',
            'admin is an administrator of the master realm and cannot log in to the playground realm’s flows; alice and the others cannot log in to the admin console.',
          )}
        </p>
      </Card>
      <Callout kind="warn">
        {t(
          'パスワードとクライアントシークレットはすべて学習用の固定値です。ポートは 127.0.0.1 にだけ公開しています。インターネットに公開しないでください。',
          'All passwords and client secrets are fixed demo values. The ports are bound to 127.0.0.1 only. Do not expose this setup to the internet.',
        )}
      </Callout>
    </Section>
  );
}

export function Home() {
  const ep = endpoints();
  return (
    <Page
      title="Keycloak Playground"
      lead={simulated ? t(
        'ブラウザ内の模擬 Keycloak で OIDC、OAuth 2.0、トークン交換を試せます。トークンにはこのタブの鍵で署名し、リクエストは外部へ送信しません。',
        'Explore OIDC, OAuth 2.0 and token exchange with a simulated Keycloak in your browser. This tab signs the tokens and handles requests without contacting a server.',
      ) :
        <>
          <p>
            {t(
              <>
                docker compose で起動した Keycloak (<code>{config.keycloakUrl}</code>) のレルム <code>{config.realm}</code> に対して、 OIDC / OAuth 2.0 / トークン交換 (STS)
                のリクエストを実際に送りながら挙動を確かめるための画面です。
              </>,
              <>
                A UI for learning how Keycloak behaves by sending real OIDC / OAuth 2.0 / token exchange (STS) requests to the <code>{config.realm}</code> realm of the Keycloak
                started by docker compose (<code>{config.keycloakUrl}</code>).
              </>,
            )}
          </p>
          <p>
            {t(
              <>
                すべてのリクエストは送る前に中身を確認・編集でき、送ったリクエストとレスポンスは右の <strong>HTTP トレース</strong> に流れます。 取得したトークンはブラウザの{' '}
                <strong>ウォレット</strong> (localStorage) に溜まり、他の画面で再利用できます。
              </>,
              <>
                Every request can be inspected and edited before it is sent, and requests and responses flow into the <strong>HTTP trace</strong> on the right. Tokens you obtain
                are kept in the browser’s <strong>wallet</strong> (localStorage) so other pages can reuse them.
              </>,
            )}
          </p>
        </>
      }
    >
      {simulated ? <SimulatorIntro /> : <ConnectionInfo />}

      <Section title={t('おすすめの順番', 'Suggested order')}>
        <div className="grid gap-3 md:grid-cols-2">
          {TOURS.map((tour) => (
            <Link key={tour.to} to={tour.to} className="block rounded-lg border border-slate-200 bg-white p-4 shadow-sm transition-colors hover:border-indigo-400">
              <div className="font-semibold text-slate-900">{tr(tour.title)}</div>
              <div className="mt-1 text-xs leading-relaxed text-slate-600">{tr(tour.body)}</div>
            </Link>
          ))}
        </div>
      </Section>

      <Section title={t('登場人物', 'The cast')}>
        <Card>
          <svg viewBox="0 0 760 290" className="w-full" role="img" aria-label={t('playground の構成', 'How the playground is put together')}>
            <defs>
              <marker id="home-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                <path d="M0,0 L10,5 L0,10 z" fill="#64748b" />
              </marker>
            </defs>
            <rect x="20" y="10" width="720" height="44" rx="8" fill="#eef2ff" stroke="#818cf8" />
            <text x="380" y="37" textAnchor="middle" fontSize="14" fontWeight="700" fill="#3730a3">
              {simulated ? 'Mock Keycloak (realm: playground)' : 'Keycloak (realm: playground, :8080)'}
            </text>

            {[
              { x: 20, label: t('ブラウザ / spa', 'Browser / spa'), sub: 'public + PKCE' },
              { x: 205, label: 'orders-api', sub: t('トークン交換する側', 'performs token exchange') },
              { x: 390, label: 'inventory-api', sub: t('aud=inventory-api を要求', 'requires aud=inventory-api') },
              { x: 575, label: 'billing-api', sub: t('交換できない相手', 'cannot be exchanged for') },
            ].map((b) => (
              <g key={b.x}>
                <rect x={b.x} y="150" width="150" height="48" rx="8" fill="#fff7ed" stroke="#fb923c" />
                <text x={b.x + 75} y="171" textAnchor="middle" fontSize="13" fontWeight="600" fill="#9a3412">
                  {b.label}
                </text>
                <text x={b.x + 75} y="188" textAnchor="middle" fontSize="11" fill="#c2410c">
                  {b.sub}
                </text>
              </g>
            ))}

            {[
              { x: 95, lines: [t('① ログイン', '① Login'), t('(認可コード + PKCE)', '(auth code + PKCE)')] },
              { x: 280, lines: [t('② トークン交換', '② Token exchange'), '(RFC 8693)'] },
              { x: 465, lines: [t('③ 署名検証 (JWKS)', '③ Signature check (JWKS)'), t('またはイントロスペクション', 'or introspection')] },
            ].map((l) => (
              <g key={l.x}>
                <line x1={l.x} y1="150" x2={l.x} y2="56" stroke="#94a3b8" strokeDasharray="4 3" markerEnd="url(#home-arrow)" />
                {l.lines.map((line, i) => (
                  <text key={i} x={l.x + 7} y={98 + i * 15} fontSize="11" fill="#475569">
                    {line}
                  </text>
                ))}
              </g>
            ))}

            <line x1="170" y1="174" x2="203" y2="174" stroke="#64748b" strokeWidth="1.5" markerEnd="url(#home-arrow)" />
            <line x1="355" y1="174" x2="388" y2="174" stroke="#64748b" strokeWidth="1.5" markerEnd="url(#home-arrow)" />
            <text x="187" y="216" textAnchor="middle" fontSize="10" fill="#475569">
              aud=orders-api
            </text>
            <text x="372" y="216" textAnchor="middle" fontSize="10" fill="#475569">
              {t('交換後 aud=inventory-api', 'after exchange aud=inventory-api')}
            </text>

            <rect x="575" y="236" width="165" height="44" rx="8" fill="#fdf4ff" stroke="#e879f9" />
            <text x="657" y="255" textAnchor="middle" fontSize="12" fontWeight="600" fill="#86198f">
              agent-chat → ai-agent
            </text>
            <text x="657" y="271" textAnchor="middle" fontSize="10" fill="#a21caf">
              {t('委任 (may_act → act)', 'delegation (may_act → act)')}
            </text>
            <path d="M575 258 H495 V200" fill="none" stroke="#c026d3" strokeWidth="1.5" markerEnd="url(#home-arrow)" />
            <text x="502" y="228" fontSize="10" fill="#a21caf">
              {t('act 付きトークン', 'token with act')}
            </text>
          </svg>
        </Card>
        <Card>
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-left text-slate-500">
                <th className="py-1">client_id</th>
                <th className="py-1">{t('種類', 'Type')}</th>
                <th className="py-1">{t('役割', 'Role')}</th>
              </tr>
            </thead>
            <tbody>
              {Object.values(CLIENTS).map((c) => (
                <tr key={c.clientId} className="border-b border-slate-100 align-top">
                  <td className="py-1.5 pr-2 font-mono font-semibold">{c.clientId}</td>
                  <td className="py-1.5 pr-2">
                    <Badge color={c.type === 'public' ? 'sky' : 'amber'}>{c.type}</Badge>
                    {c.secret && <div className="mt-0.5 font-mono text-[10px] text-slate-500">secret: {c.secret}</div>}
                  </td>
                  <td className="py-1.5 text-slate-700">{tr(c.description)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-2 text-xs">
            <Link to="/oidc/clients" className="text-indigo-700 hover:underline">
              {t('→ クライアントとは何か、設定でどう挙動が変わるかを確かめる', '→ What a client is, and how its settings change the behavior')}
            </Link>
          </p>
        </Card>
      </Section>

      {!simulated && <Section title={t('Keycloak 本体も触る', 'Use Keycloak itself too')}>
        <Callout kind="keycloak">
          <ul>
            <li>
              <ExternalLink href={ep.adminConsole}>{t('管理コンソール', 'Admin console')}</ExternalLink> —{' '}
              {t(
                <>
                  <code>admin</code> / <code>admin</code> でログイン。クライアントやスコープの設定を変えて、この画面で挙動の変化を確かめられます
                </>,
                <>
                  log in as <code>admin</code> / <code>admin</code>. Change client or scope settings and watch how the behavior changes here
                </>,
              )}
            </li>
            <li>
              <ExternalLink href={ep.accountConsole}>{t('アカウントコンソール', 'Account console')}</ExternalLink> —{' '}
              {t('エンドユーザーとしてログインし、セッションや同意 (アプリケーション) を確認できます', 'log in as an end user to review sessions and consents (applications)')}
            </li>
            <li>
              <ExternalLink href={ep.discovery}>{t('Discovery ドキュメント', 'Discovery document')}</ExternalLink> —{' '}
              {t('すべてのエンドポイントとサポートしている機能の一覧', 'every endpoint and supported feature')}
            </li>
            <li>
              {t(
                <>
                  設定を壊したら <code>docker compose down &amp;&amp; docker compose up</code> でレルムが初期状態に戻ります
                </>,
                <>
                  If you break the configuration, <code>docker compose down &amp;&amp; docker compose up</code> restores the realm to its initial state
                </>,
              )}
            </li>
          </ul>
        </Callout>
      </Section>}
    </Page>
  );
}
