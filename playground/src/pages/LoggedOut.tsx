import { useEffect, useState } from 'react';
import { Callout, Page } from '../components/ui';
import { t } from '../lib/i18n';
import { Link, redirectLocation } from '../lib/router';
import { addTrace } from '../lib/trace';

/** post_logout_redirect_uri。RP-Initiated Logout のあと Keycloak から戻ってくる */
export function LoggedOut() {
  const [location] = useState(redirectLocation);
  const state = location.searchParams.get('state');

  useEffect(() => {
    void addTrace({
      from: 'keycloak',
      to: 'browser',
      kind: 'redirect',
      label: t('ログアウト完了 (post_logout_redirect_uri に戻った)', 'Logout complete (back at post_logout_redirect_uri)'),
      request: { method: 'GET', url: location.href, headers: {} },
    });
  }, []);

  return (
    <Page title={t('ログアウトしました', 'You have been logged out')}>
      <Callout kind="tip" title={t('Keycloak のユーザーセッションが終了しました', 'The Keycloak user session has ended')}>
        {t(
          <>
            <p>
              戻ってきた <code>state</code>: <code>{state ?? '(なし)'}</code>。ログアウトリクエストで送った値と同じなら、このリダイレクトは自分が始めたログアウトの結果です。
            </p>
            <p>次の点を確かめてみてください。</p>
            <ul>
              <li>
                <Link to="/inspect/sessions">セッション</Link> からユーザーセッションが消えている
              </li>
              <li>
                <Link to="/oidc/refresh">リフレッシュ</Link> すると <code>invalid_grant (Session not active)</code> になる
              </li>
              <li>
                <Link to="/oidc/token-tools">イントロスペクション</Link> では <code>active: false</code> になるが、JWT の署名と exp だけを見る API はまだ受け付けてしまう (
                <Link to="/sts/chain">マイクロサービス連鎖</Link> の「検証方式」で比較できる)
              </li>
              <li>
                web-app でログインしていた場合は、HTTP トレースに <code>バックチャネルログアウト通知</code> が届いている
              </li>
            </ul>
          </>,
          <>
            <p>
              Returned <code>state</code>: <code>{state ?? '(none)'}</code>. If it equals the value sent in the logout request, this redirect is the result of a logout you
              started.
            </p>
            <p>Things to check next:</p>
            <ul>
              <li>
                The user session is gone from <Link to="/inspect/sessions">Sessions</Link>
              </li>
              <li>
                A <Link to="/oidc/refresh">refresh</Link> now fails with <code>invalid_grant (Session not active)</code>
              </li>
              <li>
                <Link to="/oidc/token-tools">Introspection</Link> says <code>active: false</code>, but an API that only checks the JWT signature and exp still accepts the token
                (compare the &quot;validation&quot; options in <Link to="/sts/chain">Microservice chain</Link>)
              </li>
              <li>
                If you were logged in to web-app, a <code>back-channel logout notification</code> arrived in the HTTP trace
              </li>
            </ul>
          </>,
        )}
      </Callout>
    </Page>
  );
}
