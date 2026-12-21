import { useState } from 'react';
import { JwtView } from '../components/JwtView';
import { Badge, Button, Callout, CopyButton, inputClass, Page, Section, useNow, type BadgeColor } from '../components/ui';
import { decodeJwt, expiryText, looksLikeJwt } from '../lib/jwt';
import { Link } from '../lib/router';
import { simulated } from '../lib/simulation';
import { getLang, t, tr } from '../lib/i18n';
import { KIND_LABEL, kindOf, tokenLabel, useWallet, VIA_LABEL, wallet, type TokenKind, type WalletToken } from '../lib/wallet';

const KIND_COLOR: Record<TokenKind, BadgeColor> = {
  access_token: 'indigo',
  id_token: 'sky',
  refresh_token: 'amber',
  logout_token: 'violet',
  opaque: 'slate',
};

const KIND_ORDER: TokenKind[] = ['access_token', 'id_token', 'refresh_token', 'logout_token', 'opaque'];

type Group = { groupId: string; createdAt: number; tokens: WalletToken[] };

function groupTokens(tokens: WalletToken[]): Group[] {
  const map = new Map<string, Group>();
  for (const tok of tokens) {
    const g = map.get(tok.groupId) ?? { groupId: tok.groupId, createdAt: tok.createdAt, tokens: [] };
    g.tokens.push(tok);
    g.createdAt = Math.max(g.createdAt, tok.createdAt);
    map.set(tok.groupId, g);
  }
  const groups = [...map.values()];
  for (const g of groups) g.tokens.sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind));
  return groups.sort((a, b) => b.createdAt - a.createdAt);
}

function TokenRow({ tok, selected, now, onSelect }: { tok: WalletToken; selected: boolean; now: number; onSelect: () => void }) {
  const payload = decodeJwt(tok.raw)?.payload;
  const exp = payload?.exp;
  const expired = typeof exp === 'number' && exp * 1000 < now;
  const offline = payload?.typ === 'Offline';
  return (
    <div className={`flex flex-wrap items-center gap-2 rounded-md border px-2 py-1.5 text-xs ${selected ? 'border-indigo-500 bg-indigo-50' : 'border-slate-200 bg-white'}`}>
      <Badge color={KIND_COLOR[tok.kind]}>{tr(KIND_LABEL[tok.kind])}</Badge>
      {offline && <Badge color="violet">{t('オフライン', 'Offline')}</Badge>}
      <span className={`font-mono ${expired ? 'text-rose-600' : 'text-emerald-700'}`}>{expiryText(exp, now)}</span>
      <span className="flex-1" />
      <Button small variant={selected ? 'primary' : 'secondary'} onClick={onSelect}>
        {t('中身を見る', 'Inspect')}
      </Button>
      <Button small variant="ghost" onClick={() => wallet.remove(tok.id)}>
        {t('削除', 'Delete')}
      </Button>
    </div>
  );
}

function PasteDecoder() {
  const [raw, setRaw] = useState('');
  const [saved, setSaved] = useState<string | null>(null);
  const trimmed = raw.trim();
  const decoded = decodeJwt(trimmed);
  const existing = trimmed ? wallet.findByRaw(trimmed) : undefined;

  function save() {
    if (!decoded) return;
    const kind = kindOf(trimmed);
    const clientId = String(decoded.payload.azp ?? decoded.payload.client_id ?? decoded.payload.aud ?? t('不明', 'unknown'));
    const username = typeof decoded.payload.preferred_username === 'string' ? decoded.payload.preferred_username : undefined;
    const [added] = wallet.add([
      {
        kind,
        raw: trimmed,
        clientId,
        via: 'manual',
        username,
        groupId: crypto.randomUUID(),
      },
    ]);
    setSaved(added?.id ?? null);
  }

  return (
    <Section title={t('JWT を貼り付けてデコード', 'Paste a JWT to decode')}>
      <p className="text-xs text-slate-600">
        {t(
          '他のツールやログで見つけた JWT をここに貼ると、その場でデコードします (ウォレットには入りません)。他のページで使いたいときだけ「保存」を押してください。',
          'Paste a JWT you found in another tool or a log to decode it on the spot (it is not added to the wallet). Press "Save" only if you want to use it on other pages.',
        )}
      </p>
      <textarea
        className={`${inputClass} h-24`}
        placeholder="eyJhbGciOi..."
        value={raw}
        onChange={(e) => {
          setRaw(e.target.value);
          setSaved(null);
        }}
      />
      {trimmed && !looksLikeJwt(trimmed) && <Callout kind="warn">{t('JWT の形 (header.payload.signature を Base64URL で 3 つ連結) になっていません。', 'This is not a JWT (three Base64URL parts joined as header.payload.signature).')}</Callout>}
      {decoded && (
        <div className="space-y-3">
          <div className="flex items-center gap-2">
            <Button small onClick={save} disabled={!!existing || !!saved}>
              {t('保存', 'Save')}
            </Button>
            {existing && <span className="text-xs text-slate-500">{t(`このトークンはすでにウォレットにあります (${tokenLabel(existing)})`, `This token is already in the wallet (${tokenLabel(existing)})`)}</span>}
            {saved && <span className="text-xs text-emerald-700">{t('ウォレットに保存しました (取得方法: 手入力)', 'Saved to the wallet (source: manual entry)')}</span>}
          </div>
          <JwtView raw={trimmed} />
        </div>
      )}
    </Section>
  );
}

function QuickActions({ tok }: { tok: WalletToken }) {
  const sid = decodeJwt(tok.raw)?.payload.sid;
  const cls = 'text-indigo-600 underline';
  return (
    <div className="flex flex-wrap gap-3 text-sm">
      <Link className={cls} to="/oidc/token-tools">
        {tok.kind === 'access_token' ? t('UserInfo / イントロスペクション / 失効 →', 'UserInfo / introspection / revocation →') : t('イントロスペクション / 失効 →', 'Introspection / revocation →')}
      </Link>
      {tok.kind === 'refresh_token' && (
        <Link className={cls} to="/oidc/refresh">
          {t('このリフレッシュトークンでリフレッシュ →', 'Refresh with this refresh token →')}
        </Link>
      )}
      {tok.kind === 'access_token' && (
        <>
          <Link className={cls} to="/sts/exchange">
            {t('トークン交換の subject_token に使う →', 'Use as subject_token for token exchange →')}
          </Link>
          <Link className={cls} to="/sts/chain">
            {t('orders-api を呼ぶ →', 'Call orders-api →')}
          </Link>
        </>
      )}
      {typeof sid === 'string' && (
        <Link className={cls} to="/inspect/sessions">
          {t('このトークンのセッション (sid) を見る →', "View this token's session (sid) →")}
        </Link>
      )}
    </div>
  );
}

export function Tokens() {
  const tokens = useWallet();
  const now = useNow();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const groups = groupTokens(tokens);
  const selected = selectedId ? tokens.find((tok) => tok.id === selectedId) : undefined;

  return (
    <Page
      title={t('トークンウォレット', 'Token wallet')}
      lead={
        t(
        <>
          <p>
            各ページで取得したトークンはここにたまります。1 回のトークンレスポンスで返ったトークン (アクセス / ID / リフレッシュ) は 1 つのグループにまとめ、リフレッシュやトークン交換で得たトークンには「どのトークンから作ったか」を表示します。
          </p>
          <p>
            {simulated ? '模擬ウォレットはこのタブ内のメモリに最大 80 件を保持します。再読み込みで空になります。' : <>ウォレットは<strong>このブラウザの localStorage</strong> (<code>kc-playground.wallet.v1</code>) にだけ保存され、playground サーバーや Keycloak には送られません。別のブラウザやシークレットウィンドウからは見えません。最大 80 件で、古いものから消えます。</>}
          </p>
        </>,
        <>
          <p>
            Tokens obtained on each page accumulate here. Tokens returned in one token response (access / ID / refresh) are grouped together, and tokens obtained by refresh or token exchange show which token they were made from.
          </p>
          <p>
            {simulated ? 'The simulated wallet holds up to 80 entries in memory in this tab. Reloading clears it.' : <>The wallet is stored only in <strong>this browser's localStorage</strong> (<code>kc-playground.wallet.v1</code>) and is never sent to the playground server or Keycloak. It is not visible from other browsers or private windows. It holds up to 80 entries; the oldest are removed first.</>}
          </p>
        </>,
        )
      }
    >
      <Callout kind="info" title={t('3 種類のトークン', 'Three kinds of tokens')}>
        {t(
        <ul>
          <li>
            <strong>アクセストークン</strong> (<code>typ: Bearer</code>) — API (リソースサーバー) に <code>Authorization: Bearer</code> で送るもの。受け手は <code>aud</code> に自分が入っているかを確認する。Keycloak の既定の寿命は 300 秒と短い。
          </li>
          <li>
            <strong>ID トークン</strong> (<code>typ: ID</code>) — 「誰がログインしたか」をクライアント自身に伝える OIDC のトークン。<code>aud</code> はクライアント自身で、API には送らない。<code>openid</code> スコープを要求したときだけ発行される。
          </li>
          <li>
            <strong>リフレッシュトークン</strong> (<code>typ: Refresh</code> / <code>Offline</code>) — アクセストークンを取り直すためにクライアントがトークンエンドポイントへ送るもの。Keycloak では JWT だが、読むのは Keycloak だけ (aud は発行者自身)。ユーザーセッションに紐づき、ログアウトすると使えなくなる (オフライントークンを除く)。
          </li>
        </ul>,
        <ul>
          <li>
            <strong>Access token</strong> (<code>typ: Bearer</code>) — sent to an API (resource server) as <code>Authorization: Bearer</code>. The receiver checks that it is listed in <code>aud</code>. Keycloak's default lifetime is a short 300 seconds.
          </li>
          <li>
            <strong>ID token</strong> (<code>typ: ID</code>) — the OIDC token that tells the client itself who logged in. Its <code>aud</code> is the client itself; do not send it to APIs. Issued only when the <code>openid</code> scope is requested.
          </li>
          <li>
            <strong>Refresh token</strong> (<code>typ: Refresh</code> / <code>Offline</code>) — sent by the client to the token endpoint to get a new access token. In Keycloak it is a JWT, but only Keycloak reads it (aud is the issuer itself). It is bound to the user session and stops working on logout (except offline tokens).
          </li>
        </ul>,
        )}
      </Callout>

      <Section
        title={t(`保存されているトークン (${tokens.length})`, `Stored tokens (${tokens.length})`)}
        aside={
          tokens.length > 0 && (
            <Button
              small
              variant="danger"
              onClick={() => {
                wallet.clear();
                setSelectedId(null);
              }}
            >
              {t('全部削除', 'Delete all')}
            </Button>
          )
        }
      >
        {tokens.length === 0 ? (
          <Callout kind="tip" title={t('まだトークンがありません', 'No tokens yet')}>
            <p>
              {t(
              <>
              <Link to="/oidc/auth-code">認可コードフロー</Link>でログインするか、<Link to="/oauth/client-credentials">クライアントクレデンシャル</Link>でトークンを取得するとここに表示されます。下の欄に JWT を貼り付けて保存することもできます。
              </>,
              <>
              Log in with the <Link to="/oidc/auth-code">authorization code flow</Link> or get a token with <Link to="/oauth/client-credentials">client credentials</Link> and it will appear here. You can also paste a JWT below and save it.
              </>,
              )}
            </p>
          </Callout>
        ) : (
          <div className="grid gap-4 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
            <div className="space-y-3">
              {groups.map((g) => {
                const head = g.tokens[0];
                const parents = [...new Set(g.tokens.map((tok) => tok.parentId).filter((p): p is string => !!p))];
                return (
                  <div key={g.groupId} className="space-y-1.5 rounded-lg border border-slate-200 bg-slate-50 p-2">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-mono font-semibold">{head.clientId}</span>
                      {head.username && <Badge color="sky">{head.username}</Badge>}
                      <Badge color={head.via === 'token_exchange' || head.via === 'delegation' ? 'violet' : 'slate'}>{VIA_LABEL[head.via] ? tr(VIA_LABEL[head.via]) : head.via}</Badge>
                      <span className="text-slate-500">{t(`${new Date(g.createdAt).toLocaleTimeString('ja-JP', { hour12: false })} に取得`, `Obtained at ${new Date(g.createdAt).toLocaleTimeString(getLang() === 'ja' ? 'ja-JP' : 'en-US', { hour12: false })}`)}</span>
                    </div>
                    {parents.map((pid) => {
                      const p = tokens.find((x) => x.id === pid);
                      return (
                        <div key={pid} className="text-xs text-slate-600">
                          {t('↳ 交換/リフレッシュ元:', '↳ Exchanged/refreshed from:')}{' '}
                          {p ? (
                            <button type="button" className="text-indigo-600 underline decoration-dotted" onClick={() => setSelectedId(p.id)}>
                              {tokenLabel(p)}
                            </button>
                          ) : (
                            <span className="text-slate-400">{t('(削除済みのトークン)', '(deleted token)')}</span>
                          )}
                        </div>
                      );
                    })}
                    {g.tokens.map((tok) => (
                      <TokenRow key={tok.id} tok={tok} now={now} selected={tok.id === selectedId} onSelect={() => setSelectedId(tok.id)} />
                    ))}
                  </div>
                );
              })}
            </div>
            <div className="lg:sticky lg:top-4 lg:self-start">
              {selected ? (
                <div className="space-y-3 rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge color={KIND_COLOR[selected.kind]}>{tr(KIND_LABEL[selected.kind])}</Badge>
                    <span className="flex-1 text-xs text-slate-600">{tokenLabel(selected)}</span>
                    <CopyButton text={selected.raw} label={t('生の値をコピー', 'Copy raw value')} />
                  </div>
                  <QuickActions tok={selected} />
                  <JwtView raw={selected.raw} />
                </div>
              ) : (
                <div className="rounded-lg border border-dashed border-slate-300 p-6 text-center text-xs text-slate-500">{t('「中身を見る」を押すと、ここにデコード結果が表示されます。', 'Press "Inspect" to show the decoded token here.')}</div>
              )}
            </div>
          </div>
        )}
      </Section>

      <PasteDecoder />

      <Callout kind="tip" title={t('試してみよう', 'Try it')}>
        {t(
        <>
        <ul>
          <li>
            同じグループのアクセストークンと ID トークンを見比べる → <code>sid</code> は同じだが、<code>aud</code> (API とクライアント自身) や <code>typ</code> が違う
          </li>
          <li>
            アクセストークンのカウントダウンが 0 になるまで待ってから <Link to="/oidc/token-tools">イントロスペクション</Link>する → 期限切れなので <code>{'{"active": false}'}</code>。その後 <Link to="/oidc/refresh">リフレッシュ</Link>すると新しいグループができ、「↳ 交換/リフレッシュ元」に元のリフレッシュトークンが表示される
          </li>
          <li>
            <Link to="/sts/exchange">トークン交換</Link>で作ったトークンの <code>azp</code> / <code>aud</code> / <code>sid</code> を元のトークンと比べる。委任の交換で作ったトークンには <code>act</code> があり、<code>sid</code> がない (セッションを作らない)
          </li>
          <li>
            ここでトークンを削除しても Keycloak 側では失効しない。本当に無効にするには<Link to="/oidc/token-tools">失効 (revoke)</Link>か<Link to="/oidc/logout">ログアウト</Link>が必要 — Bearer トークンは「持っている人が使える」ので、コピーされたら手元で消しても意味がない
          </li>
        </ul>
        </>,
        <>
        <ul>
          <li>
            Compare the access token and ID token in the same group → <code>sid</code> is the same, but <code>aud</code> (the API vs. the client itself) and <code>typ</code> differ
          </li>
          <li>
            Wait until the access token countdown reaches 0, then run <Link to="/oidc/token-tools">introspection</Link> → it has expired, so <code>{'{"active": false}'}</code>. Then <Link to="/oidc/refresh">refresh</Link>: a new group appears, and "↳ Exchanged/refreshed from" shows the original refresh token
          </li>
          <li>
            Compare <code>azp</code> / <code>aud</code> / <code>sid</code> of a token made by <Link to="/sts/exchange">token exchange</Link> with the original token. A token made by a delegation exchange has <code>act</code> and no <code>sid</code> (no session is created)
          </li>
          <li>
            Deleting a token here does not revoke it in Keycloak. To really invalidate it you need <Link to="/oidc/token-tools">revocation</Link> or <Link to="/oidc/logout">logout</Link> — a Bearer token can be used by whoever holds it, so deleting your copy means nothing once it has been copied
          </li>
        </ul>
        </>,
        )}
      </Callout>

      <Callout kind="keycloak" title={t('Keycloak 特有の見どころ', 'Keycloak-specific things to notice')}>
        {t(
        <>
        <ul>
          <li>
            <code>jti</code> の接頭辞 (例 <code>onrtac:</code> / <code>trrtcc:</code> / <code>trrtte:</code>) はセッション種別やグラントの手がかりになる
          </li>
          <li>
            リフレッシュトークンの <code>exp</code> はレルムの SSO Session Idle (既定 1800 秒) から決まる。<code>typ: Offline</code> のオフライントークンはログアウトしても残る
          </li>
          <li>
            署名鍵はヘッダーの <code>kid</code> で特定できる → <Link to="/inspect/discovery">Discovery / JWKS</Link> で公開鍵と照合できる
          </li>
        </ul>
        </>,
        <>
        <ul>
          <li>
            The <code>jti</code> prefix (e.g. <code>onrtac:</code> / <code>trrtcc:</code> / <code>trrtte:</code>) hints at the session type and grant
          </li>
          <li>
            The refresh token's <code>exp</code> is derived from the realm's SSO Session Idle (default 1800 seconds). Offline tokens (<code>typ: Offline</code>) survive logout
          </li>
          <li>
            The signing key is identified by the header's <code>kid</code> → match it against the public keys in <Link to="/inspect/discovery">Discovery / JWKS</Link>
          </li>
        </ul>
        </>,
        )}
      </Callout>
    </Page>
  );
}
