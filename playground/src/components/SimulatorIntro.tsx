import { t, tr } from '../lib/i18n';
import { USERS } from '../lib/realm';
import { Link } from '../lib/router';
import { Card, Section } from './ui';

export function SimulatorIntro() {
  return <>
    <div className="rounded-xl border border-indigo-200 bg-indigo-50 p-5">
      <h2 className="mb-2 text-base font-semibold text-indigo-950">{t('まずはログインから', 'Start with a login')}</h2>
      <p className="text-sm leading-relaxed text-slate-700">{t(
        'spa でデモユーザーを選び、認可コードをトークンに交換します。発行したトークンはウォレットから別の実験にも使えます。通信の内容は HTTP トレースで追えます。',
        'Choose a demo user for spa and exchange the authorization code for tokens. Follow the requests in the HTTP trace and reuse the tokens from your wallet in other experiments.',
      )}</p>
      <div className="mt-4 flex flex-wrap gap-2 text-sm font-semibold">
        <Link to="/oidc/auth-code" className="rounded-lg bg-indigo-700 px-4 py-2 text-white hover:bg-indigo-800">{t('認可コード + PKCE', 'Authorization code + PKCE')} →</Link>
        <Link to="/oauth/dpop" className="rounded-lg border border-indigo-200 bg-white px-4 py-2 text-indigo-700">DPoP →</Link>
        <Link to="/sts/chain" className="rounded-lg border border-indigo-200 bg-white px-4 py-2 text-indigo-700">{t('API 連鎖', 'API chain')} →</Link>
      </div>
    </div>
    <Section title={t('デモユーザー', 'Demo users')}>
      <Card className="space-y-2 text-sm">
        {USERS.map((u) => <div key={u.username} className="flex flex-wrap gap-x-4 gap-y-1">
          <code className="w-32 font-semibold text-slate-800">{u.username} / {u.password}</code><span className="text-slate-600">{tr(u.summary)}</span>
        </div>)}
        <p className="border-t border-slate-200 pt-3 text-xs leading-relaxed text-slate-600">{t(
          '模擬レルムはこのタブ専用です。再読み込みで設定、セッション、鍵、ウォレット、トレースが初期化されます。実際の認証情報やトークンは入力しないでください。',
          'This simulated realm belongs to this tab. Reloading resets settings, sessions, signing keys, wallet and trace. Do not enter real credentials or tokens.',
        )}</p>
      </Card>
    </Section>
    <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm font-medium text-indigo-700">
      <a href="?lab=dpop" target="_blank" rel="noreferrer">{t('DPoP 証明だけを試す', 'Standalone DPoP proof lab')} ↗</a>
      <a href="https://github.com/reoring/keycloak-playground/releases/latest" target="_blank" rel="noreferrer">{t('実際の Keycloak で試す（Docker 版）', 'Use real Keycloak (Docker)')} ↗</a>
      <a href="https://github.com/reoring/keycloak-playground" target="_blank" rel="noreferrer">GitHub ↗</a>
    </div>
  </>;
}
