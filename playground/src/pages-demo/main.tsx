import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { setLang, t, useLang } from '../lib/i18n';
import { createLab, uri, type Lab, type Result, type Scenario } from './lab';
import './style.css';

const repo = 'https://github.com/reoring/keycloak-playground';

function scenarios(): Record<Scenario, [string, string, string]> {
  return {
    normal: [
      'ES256',
      t('正しい証明', 'Valid proof'),
      t('トークンに結び付いた鍵で、下の GET リクエストに署名します。', 'Sign the GET request below with the key bound to the sample token.'),
    ],
    method: [
      'htm',
      t('メソッドを変える', 'Wrong method'),
      t('GET を検証する側に、POST 用の署名を提示します。', 'The proof says POST, but the resource expects GET.'),
    ],
    uri: [
      'htu',
      t('宛先を変える', 'Wrong URL'),
      t('別のパスに署名します。クエリとフラグメントは照合に含めません。', 'Sign a different path. The target URI excludes query and fragment.'),
    ],
    hash: ['ath', t('トークンを変える', 'Wrong token'), t('別のトークンの SHA-256 ハッシュを入れます。', 'Include the SHA-256 hash of a different token.')],
    key: [
      'cnf.jkt',
      t('別の鍵で署名', 'Different key'),
      t(
        '署名は正しくても、公開鍵の指紋がトークンの値と一致しません。',
        'The signature is valid, but the signer’s public key does not match the token binding.',
      ),
    ],
    expired: [
      'iat',
      t('古い証明', 'Old proof'),
      t('作成時刻を 10 分前にします。このデモの有効期間は 60 秒です。', 'Set the issue time ten minutes in the past. This demo accepts proofs for 60 seconds.'),
    ],
    replay: [
      'jti',
      t('同じ証明を再検証', 'Same proof twice'),
      t('同じ証明を続けて 2 回検証します。2 回目は使用済みの ID です。', 'Verify one proof twice. The second check sees an ID that was already used.'),
    ],
    nonce: [
      'nonce',
      t('nonce を要求', 'Require nonce'),
      t(
        '検証側がランダムな値を要求します。最初の証明には入れず、次にその値を含めて署名します。',
        'The verifier requires a random challenge. Omit it first, then sign a new proof with the challenge.',
      ),
    ],
  };
}

function Demo({ lab, initial }: { lab: Lab; initial: Result }) {
  const lang = useLang();
  const [current, setCurrent] = useState<Scenario>('normal');
  const [result, setResult] = useState<Result | null>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const cases = scenarios();
  const [field, title, description] = cases[current];
  const retry = result?.challenge;
  async function run() {
    setBusy(true);
    setError('');
    try {
      setResult(await lab.run(current, retry));
    } catch (e) {
      setResult(null);
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <header>
        <nav>
          <a className="brand" href="./">
            <svg viewBox="0 0 32 32" width="32" height="32" aria-hidden="true">
              <rect width="32" height="32" rx="9" fill="currentColor" />
              <path fill="none" stroke="white" strokeWidth="2.3" strokeLinecap="round" d="M7 24l10-10M10 21l3 3M25 10a5 5 0 1 1-10 0 5 5 0 1 1 10 0" />
            </svg>
            Keycloak Playground
          </a>
          <div className="languages">
            {(['ja', 'en'] as const).map((l) => (
              <button key={l} aria-pressed={lang === l} onClick={() => setLang(l)}>
                {l === 'ja' ? '日本語' : 'English'}
              </button>
            ))}
          </div>
        </nav>
      </header>
      <main>
        <div className="intro">
          <div className="eyebrow">
            RFC 9449 <span>/</span> WEB CRYPTO
          </div>
          <h1>{t('DPoP 証明を試す', 'DPoP proof lab')}</h1>
          <p>
            {t(
              '証明に入れる値をひとつ変えると、どの検証で止まるでしょうか。鍵の生成、署名、検証はすべてこのタブで実行します。',
              'Change one part of a proof and see which check fails. Key generation, signing and verification all run in this tab.',
            )}
          </p>
        </div>
        <div className="workspace">
          <section>
            <h2>
              <span>01</span>
              {t('実験を選ぶ', 'Choose an experiment')}
            </h2>
            <div className="choices">
              {(Object.keys(cases) as Scenario[]).map((id) => (
                <button
                  key={id}
                  disabled={busy}
                  aria-pressed={current === id}
                  onClick={() => {
                    setCurrent(id);
                    setResult(null);
                    setError('');
                  }}
                >
                  <code>{cases[id][0]}</code>
                  {cases[id][1]}
                </button>
              ))}
            </div>
            <div className="description">
              <h3>{title}</h3>
              <p>{description}</p>
              <div className="request">
                <b>GET</b> <code>{uri}</code>
              </div>
              <div className="expected">
                {t('予想：', 'Expected: ')}
                {current === 'nonce'
                  ? t('初回は拒否 → nonce 付きで成功', 'rejected first, verified with the nonce')
                  : current === 'normal' ? t('すべて一致', 'all checks pass') : t(`${field} で拒否`, `${field} fails`)}
              </div>
              <button className="run" disabled={busy} onClick={() => void run()}>
                {busy ? t('検証中…', 'Checking…') : retry ? t('nonce を入れて再署名', 'Sign again with nonce') : t('署名して検証', 'Sign and verify')}{' '}
                <span>→</span>
              </button>
            </div>
          </section>
          <section className="results" aria-live="polite">
            <h2>
              <span>02</span>
              {t('検証結果', 'Verification')}{' '}
              {result && (
                <strong className={result.failed ? 'bad' : 'good'}>
                  {result.failed ? t(`拒否 · ${result.failed}`, `Rejected · ${result.failed}`) : t('検証成功', 'Verified')}
                </strong>
              )}
            </h2>
            <div className="key">
              <b>{t('サンプルトークンの cnf.jkt', 'Sample token binding · cnf.jkt')}</b>
              <code>{lab.jkt}</code>
            </div>
            {error && <p role="alert">{error}</p>}
            {result ? (
              <>
                <ul>
                  {result.checks.map((c) => (
                    <li key={c.field} className={c.ok ? '' : 'failed'}>
                      <span className={c.ok ? 'good' : 'bad'} aria-label={c.ok ? 'OK' : 'Error'}>
                        {c.ok ? '✓' : '×'}
                      </span>
                      <code>{c.field}</code>
                      <code>{String(c.value ?? '—')}</code>
                    </li>
                  ))}
                </ul>
                {retry && (
                  <div className="challenge">
                    <b>use_dpop_nonce</b>
                    <code>DPoP-Nonce: {retry}</code>
                  </div>
                )}
                <details>
                  <summary>{t('証明 JWT の中身を見る', 'Inspect the proof JWT')}</summary>
                  <pre>
                    {JSON.stringify(result.header, null, 2)}
                    {'\n\n'}
                    {JSON.stringify(result.payload, null, 2)}
                  </pre>
                  <code className="raw">{result.jwt}</code>
                </details>
              </>
            ) : (
              <div className="pending">
                <code>{field}</code>
                <p>{t('「署名して検証」を押すと、この鍵で作った証明の検証結果が表示されます。', 'Select “Sign and verify” to see which checks pass.')}</p>
              </div>
            )}
          </section>
        </div>
        <footer>
          <div>
            <h3>{t('実際の Keycloak で試す', 'Try it with Keycloak')}</h3>
            <p>
              {t(
                'このデモはサンプルトークンを使い、API に送信しません。ログイン、トークン発行、更新は Docker 版で試せます。',
                'This demo uses a sample token and sends no API requests. Run the Docker edition for login, issuance and refresh.',
              )}
            </p>
            <a href="./#/oauth/dpop">{t('模擬 Keycloak で DPoP を試す', 'DPoP with mock Keycloak')}</a> ·{' '}
            <a href="https://www.issoh.co.jp/tech/details/21131/">{t('一創の解説記事', 'ISSOH guide (Japanese)')}</a> ·{' '}
            <a href="https://www.rfc-editor.org/rfc/rfc9449.html">RFC 9449</a> · <a href={repo}>GitHub</a>
          </div>
          <a className="download" href={repo + '/releases/latest'}>
            {t('ローカル版を入手', 'Get the local edition')} ↗
          </a>
        </footer>
      </main>
    </>
  );
}

const root = createRoot(document.getElementById('root')!);
async function start() {
  const lab = await createLab();
  root.render(<Demo lab={lab} initial={await lab.run('normal')} />);
}
void start().catch((err) =>
  root.render(
    <main role="alert">
      {t('HTTPS と Web Crypto に対応したブラウザで開いてください。', 'Open over HTTPS in a Web Crypto capable browser.')} {String(err)}
    </main>,
  ),
);
