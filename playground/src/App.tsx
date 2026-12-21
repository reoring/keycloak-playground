import { useEffect, useState, type ComponentType } from 'react';
import { JwtModal } from './components/JwtModal';
import { TracePanel } from './components/TracePanel';
import { Badge } from './components/ui';
import { endpoints } from './lib/config';
import { setLang, t, tr, useLang, type Lang, type Text } from './lib/i18n';
import { Link, navigate, useLocation } from './lib/router';
import { simulated } from './lib/simulation';
import { useTrace } from './lib/trace';
import { useWallet } from './lib/wallet';
import { AuthCode } from './pages/AuthCode';
import { Callback } from './pages/Callback';
import { Chain } from './pages/Chain';
import { ClientCredentials } from './pages/ClientCredentials';
import { Clients } from './pages/Clients';
import { Delegation } from './pages/Delegation';
import { Device } from './pages/Device';
import { Discovery } from './pages/Discovery';
import { DPoP } from './pages/DPoP';
import { Events } from './pages/Events';
import { Exchange } from './pages/Exchange';
import { Home } from './pages/Home';
import { JwtTool } from './pages/JwtTool';
import { LoggedOut } from './pages/LoggedOut';
import { Logout } from './pages/Logout';
import { Password } from './pages/Password';
import { Refresh } from './pages/Refresh';
import { Scopes } from './pages/Scopes';
import { Sessions } from './pages/Sessions';
import { Tokens } from './pages/Tokens';
import { TokenTools } from './pages/TokenTools';

type NavItem = { to: string; label: Text; page: ComponentType };

const NAV: Array<{ title: Text; items: NavItem[] }> = [
  { title: { ja: 'はじめに', en: 'Start here' }, items: [{ to: '/', label: { ja: 'この playground について', en: 'About this playground' }, page: Home }] },
  {
    title: { ja: 'OIDC / OAuth 2.0', en: 'OIDC / OAuth 2.0' },
    items: [
      { to: '/oidc/clients', label: { ja: 'クライアント (Client)', en: 'Clients' }, page: Clients },
      { to: '/oidc/auth-code', label: { ja: '認可コードフロー + PKCE', en: 'Authorization code + PKCE' }, page: AuthCode },
      { to: '/oauth/dpop', label: { ja: 'DPoP (鍵に結び付ける)', en: 'DPoP (key binding)' }, page: DPoP },
      { to: '/oidc/refresh', label: { ja: 'リフレッシュトークン', en: 'Refresh tokens' }, page: Refresh },
      { to: '/oidc/token-tools', label: { ja: 'UserInfo / イントロスペクション / 失効', en: 'UserInfo / introspection / revocation' }, page: TokenTools },
      { to: '/oidc/scopes', label: { ja: 'スコープとクレーム', en: 'Scopes and claims' }, page: Scopes },
      { to: '/oidc/logout', label: { ja: 'ログアウト', en: 'Logout' }, page: Logout },
      { to: '/oauth/client-credentials', label: { ja: 'クライアントクレデンシャル', en: 'Client credentials' }, page: ClientCredentials },
      { to: '/oauth/device', label: { ja: 'デバイス認可グラント', en: 'Device authorization grant' }, page: Device },
      { to: '/oauth/password', label: { ja: 'パスワードグラント (非推奨)', en: 'Password grant (deprecated)' }, page: Password },
    ],
  },
  {
    title: { ja: 'STS (トークン交換)', en: 'STS (token exchange)' },
    items: [
      { to: '/sts/exchange', label: { ja: '標準トークン交換 (RFC 8693)', en: 'Standard token exchange (RFC 8693)' }, page: Exchange },
      { to: '/sts/chain', label: { ja: 'マイクロサービス連鎖', en: 'Microservice chain' }, page: Chain },
      { to: '/sts/delegation', label: { ja: '委任 (act / may_act)', en: 'Delegation (act / may_act)' }, page: Delegation },
    ],
  },
  {
    title: { ja: 'インスペクター', en: 'Inspectors' },
    items: [
      { to: '/inspect/tokens', label: { ja: 'トークンウォレット', en: 'Token wallet' }, page: Tokens },
      { to: '/inspect/jwt', label: { ja: 'JWT / JWKS デコーダー', en: 'JWT / JWKS decoder' }, page: JwtTool },
      { to: '/inspect/events', label: { ja: 'Keycloak イベント', en: 'Keycloak events' }, page: Events },
      { to: '/inspect/sessions', label: { ja: 'セッション', en: 'Sessions' }, page: Sessions },
      { to: '/inspect/discovery', label: { ja: 'Discovery / JWKS', en: 'Discovery / JWKS' }, page: Discovery },
    ],
  },
];

const HIDDEN_ROUTES: Record<string, ComponentType> = { '/callback': Callback, '/logged-out': LoggedOut };

const ROUTES: Record<string, ComponentType> = {
  ...Object.fromEntries(NAV.flatMap((s) => s.items.map((i) => [i.to, i.page]))),
  ...HIDDEN_ROUTES,
};

const TRACE_KEY = 'kc-playground.trace-open';

function KeycloakStatus() {
  const [up, setUp] = useState<boolean | null>(null);
  useEffect(() => {
    let alive = true;
    const check = () =>
      fetch('/api/status')
        .then((r) => r.json() as Promise<{ keycloak: boolean }>)
        .then((s) => alive && setUp(s.keycloak))
        .catch(() => alive && setUp(false));
    void check();
    const timer = setInterval(() => void check(), 10000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);
  return (
    <span className="flex items-center gap-1.5 text-xs text-slate-300" title={t('playground サーバーから Keycloak の discovery が取れるか', 'Whether the playground server can fetch Keycloak’s discovery document')}>
      <span className={`h-2 w-2 rounded-full ${up === null ? 'bg-slate-500' : up ? 'bg-emerald-400' : 'bg-rose-500'}`} />
      Keycloak {up === null ? t('確認中', 'checking') : up ? t('稼働中', 'up') : t('停止中', 'down')}
    </span>
  );
}

const LANGS: Array<{ lang: Lang; label: string }> = [
  { lang: 'ja', label: '日本語' },
  { lang: 'en', label: 'English' },
];

function LangSwitch({ lang }: { lang: Lang }) {
  return (
    <span className="flex overflow-hidden rounded border border-slate-600 text-[11px]" role="group" aria-label="Language">
      {LANGS.map((l) => (
        <button
          key={l.lang}
          type="button"
          onClick={() => setLang(l.lang)}
          aria-pressed={lang === l.lang}
          className={`px-2 py-0.5 ${lang === l.lang ? 'bg-indigo-500 font-semibold text-white' : 'text-slate-300 hover:bg-slate-700'}`}
        >
          {l.label}
        </button>
      ))}
    </span>
  );
}

export function App() {
  const lang = useLang();
  const { path } = useLocation();
  const Page = ROUTES[path] ?? Home;
  const [traceOpen, setTraceOpen] = useState(() => simulated && window.innerWidth <= 1100 ? false : localStorage.getItem(TRACE_KEY) !== '0');
  const tokens = useWallet();
  const trace = useTrace();
  const ep = endpoints();

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  const toggleTrace = (open: boolean) => {
    setTraceOpen(open);
    localStorage.setItem(TRACE_KEY, open ? '1' : '0');
  };

  return (
    <div className="flex h-full flex-col">
      <header className="flex h-12 shrink-0 items-center gap-4 bg-slate-900 px-4 text-white">
        <Link to="/" className="flex items-center gap-2 font-semibold">
          <span>🔑</span> Keycloak Playground
        </Link>
        {simulated ? <Badge color="amber">{t('模擬 Keycloak', 'Mock Keycloak')}</Badge> : <KeycloakStatus />}
        <nav className="ml-auto flex items-center gap-4 text-xs">
          {simulated ? <>
            <Link to="/oidc/clients" className="hover:text-indigo-300">{t('クライアント設定', 'Client settings')}</Link>
            <Link to="/inspect/sessions" className="hover:text-indigo-300">{t('セッション', 'Sessions')}</Link>
            <button type="button" onClick={() => {
              if (window.confirm(t('このタブの模擬レルムとウォレットを初期化しますか？', 'Reset the simulated realm and wallet in this tab?'))) window.location.reload();
            }}>{t('初期化', 'Reset')}</button>
          </> : <>
          <a className="hover:text-indigo-300" href={ep.adminConsole} target="_blank" rel="noreferrer" title={t('admin / admin でログイン', 'Log in as admin / admin')}>
            {t('管理コンソール', 'Admin console')} ↗
          </a>
          <a className="hover:text-indigo-300" href={ep.accountConsole} target="_blank" rel="noreferrer" title={t('alice / alice などでログイン', 'Log in as alice / alice, etc.')}>
            {t('アカウントコンソール', 'Account console')} ↗
          </a>
          </>}
          <Link to="/inspect/tokens" className="hover:text-indigo-300">
            {t('ウォレット', 'Wallet')} <Badge color="indigo">{tokens.length}</Badge>
          </Link>
          <button type="button" className="hover:text-indigo-300" onClick={() => toggleTrace(!traceOpen)}>
            {t('HTTP トレース', 'HTTP trace')} {traceOpen ? '◂' : '▸'} <Badge color="indigo">{trace.length}</Badge>
          </button>
          <LangSwitch lang={lang} />
        </nav>
      </header>
      {simulated && <select aria-label={t('ページを選択', 'Select a page')} value={path} onChange={(e) => navigate(e.target.value)}
        className="shrink-0 border-b border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-indigo-800 min-[801px]:hidden">
        {NAV.map(section => <optgroup key={section.title.en} label={tr(section.title)}>
          {section.items.map(item => <option key={item.to} value={item.to}>{tr(item.label)}</option>)}
        </optgroup>)}
      </select>}
      <div className="flex min-h-0 flex-1">
        <aside className="w-60 shrink-0 overflow-y-auto border-r border-slate-200 bg-white py-4">
          {NAV.map((section) => (
            <div key={section.title.en} className="mb-4">
              <div className="px-4 pb-1 text-[11px] font-semibold tracking-wide text-slate-400 uppercase">{tr(section.title)}</div>
              {section.items.map((item) => (
                <Link
                  key={item.to}
                  to={item.to}
                  className={`block px-4 py-1.5 text-sm ${path === item.to ? 'border-r-2 border-indigo-600 bg-indigo-50 font-semibold text-indigo-700' : 'text-slate-700 hover:bg-slate-50'}`}
                >
                  {tr(item.label)}
                </Link>
              ))}
            </div>
          ))}
        </aside>
        <main key={path} className="min-w-0 flex-1 overflow-y-auto">
          <Page />
        </main>
        {traceOpen && <TracePanel onClose={() => toggleTrace(false)} />}
      </div>
      <JwtModal />
    </div>
  );
}
