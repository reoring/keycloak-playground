import { useEffect, useState } from 'react';
import { JsonView } from '../components/JsonView';
import { Callout, Page } from '../components/ui';
import { t } from '../lib/i18n';
import { saveResult, takePending } from '../lib/oauth';
import { navigate, redirectLocation } from '../lib/router';
import { addTrace } from '../lib/trace';

/** redirect_uri。認可レスポンスを受け取り、認可リクエストを始めた画面へ戻す */
export function Callback() {
  const [problem, setProblem] = useState<Record<string, string> | null>(null);

  useEffect(() => {
    const location = redirectLocation();
    const url = location.href;
    const params = Object.fromEntries(location.searchParams);
    const pending = params.state ? takePending(params.state) : null;
    void addTrace({
      from: 'keycloak',
      to: 'browser',
      kind: 'redirect',
      label: params.error
        ? t(`認可レスポンス (エラー: ${params.error})`, `Authorization response (error: ${params.error})`)
        : t('認可レスポンス (redirect_uri に code が届いた)', 'Authorization response (the code arrived at redirect_uri)'),
      request: { method: 'GET', url, headers: {} },
    }).finally(() => {
      if (!pending) {
        setProblem(params);
        return;
      }
      saveResult({ pending, params, url, receivedAt: Date.now() });
      navigate(pending.returnTo, { replace: true });
    });
  }, []);

  if (!problem) return <div className="p-8 text-sm text-slate-500">{t('Keycloak から戻ってきました。処理しています…', 'Back from Keycloak. Processing…')}</div>;
  return (
    <Page title={t('認可レスポンスを処理できません', 'Cannot process the authorization response')}>
      <Callout kind="danger" title={t('state に対応する認可リクエストが見つかりません', 'No authorization request matches this state')}>
        {t(
          <>
            <p>
              戻ってきた <code>state</code> を、このブラウザが送った認可リクエストの中から探しましたが見つかりませんでした。
              別タブで始めたログインや、ブラウザの戻るボタンで同じレスポンスを再送した場合に起こります。
            </p>
            <p>実際のアプリでもこの照合に失敗したら処理を止めます (CSRF 対策)。</p>
          </>,
          <>
            <p>
              The returned <code>state</code> does not match any authorization request this browser sent. This happens when the login was started in another tab, or when the
              browser&apos;s back button replays the same response.
            </p>
            <p>A real application must also stop when this check fails (CSRF protection).</p>
          </>,
        )}
      </Callout>
      <JsonView value={problem} />
    </Page>
  );
}
