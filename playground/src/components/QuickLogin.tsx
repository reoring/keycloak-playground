import { useEffect, useState } from 'react';
import { responseJson, send } from '../lib/http';
import { t } from '../lib/i18n';
import { authorizeUrl, clearResult, codeTokenSpec, loadResult, prepareAuthorization, redirectToKeycloak } from '../lib/oauth';
import { USERS } from '../lib/realm';
import { saveTokenResponse, type WalletToken } from '../lib/wallet';
import { Button } from './ui';

/**
 * 他の画面の前提になるトークンを手早く用意するためのログインボタン。
 * Keycloak から戻ったら認可コードを自動でトークンに交換し、ウォレットに保存する。
 * (1 ステップずつ見たいときは「認可コードフロー」画面を使う)
 */
export function QuickLogin({
  flow,
  returnTo,
  clientId,
  scope,
  label,
  prompt,
  onTokens,
}: {
  flow: string;
  returnTo: string;
  clientId: string;
  scope: string;
  label: string;
  prompt?: string;
  onTokens?: (tokens: WalletToken[]) => void;
}) {
  const [status, setStatus] = useState<{ kind: 'idle' | 'busy' | 'done' | 'error'; message?: string }>({ kind: 'idle' });

  useEffect(() => {
    const result = loadResult(flow);
    if (!result) return;
    clearResult(flow);
    if (result.params.error) {
      setStatus({ kind: 'error', message: `${result.params.error}: ${result.params.error_description ?? ''}` });
      return;
    }
    setStatus({ kind: 'busy', message: t('認可コードをトークンに交換しています…', 'Exchanging the authorization code for tokens…') });
    void send(codeTokenSpec(result)).then((entry) => {
      const json = responseJson(entry);
      if (entry.response?.status === 200 && json) {
        const saved = saveTokenResponse(json, { clientId: result.pending.clientId, via: 'authorization_code' });
        setStatus({ kind: 'done', message: t(`ログインしました。トークン ${saved.length} 個をウォレットに保存しました`, `Logged in. Saved ${saved.length} tokens to the wallet`) });
        onTokens?.(saved);
      } else {
        setStatus({
          kind: 'error',
          message: t('トークンリクエストが失敗しました', 'Token request failed') + `: ${String(json?.error ?? entry.response?.status)} ${String(json?.error_description ?? '')}`,
        });
      }
    });
    // マウント時に一度だけ、Keycloak から戻ってきた結果を処理する
  }, []);

  async function start() {
    const p = await prepareAuthorization({ flow, returnTo, clientId, scope, prompt });
    await redirectToKeycloak(p.pending, authorizeUrl(p.params), t(`${clientId} でログイン`, `Log in with ${clientId}`));
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="secondary" onClick={() => void start()} disabled={status.kind === 'busy'}>
        🔑 {label}
      </Button>
      <code className="text-xs text-slate-500">
        client_id={clientId} scope={scope}
      </code>
      <span className="text-xs text-slate-500">
        {t('ログイン画面では', 'On the login page, use')} {USERS.map((u) => `${u.username} / ${u.password}`).join(t('、', ', '))}
        {t(' のどれかを入力', '')}
      </span>
      {status.message && (
        <span className={`text-xs ${status.kind === 'error' ? 'text-rose-700' : status.kind === 'done' ? 'text-emerald-700' : 'text-slate-500'}`}>{status.message}</span>
      )}
    </div>
  );
}
