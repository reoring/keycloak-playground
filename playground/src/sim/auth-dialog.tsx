import { useEffect, useRef, useSyncExternalStore } from 'react';
import { Badge, Button, Field, inputClass } from '../components/ui';
import { t, useLang, type Lang } from '../lib/i18n';
import { SCOPE_INFO, USERS } from '../lib/realm';

type Screen =
  | { kind: 'login'; clientId: string; hint: string | null }
  | { kind: 'consent'; clientId: string; username: string; scopes: string[]; userCode?: string }
  | { kind: 'logout'; username: string; clients: string[] }
  | { kind: 'code' }
  | { kind: 'notice'; title: string; message: string; error?: boolean };

type Dialog = { screen: Screen; lang?: Lang; finish: (choice: string | null) => void };
let current: Dialog | null = null;
const listeners = new Set<() => void>();
function subscribe(callback: () => void) {
  listeners.add(callback);
  return () => listeners.delete(callback);
}
function show(dialog: Dialog | null) {
  current = dialog;
  listeners.forEach((callback) => callback());
}

export function ask(screen: Screen, lang?: Lang) {
  return new Promise<string | null>((resolve) => {
    show({ screen, lang, finish(choice) { show(null); resolve(choice); } });
  });
}

/** Only the seeded demo accounts are selectable. Never request a password. */
export function Interaction() {
  const dialog = useSyncExternalStore(subscribe, () => current);
  const uiLang = useLang();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    element.showModal();
    return () => element.close();
  }, [dialog]);
  if (!dialog) return null;
  const { screen, finish } = dialog;
  const lang = dialog.lang ?? uiLang;
  const text: (ja: string, en: string) => string = lang === uiLang ? t : (ja, en) => lang === 'ja' ? ja : en;
  const cancel = () => finish(null);
  let title: string;
  let body;
  let actions;
  switch (screen.kind) {
    case 'login': {
      title = text('デモアカウントを選択', 'Choose a demo account');
      const suggested = USERS.find((user) => user.username === screen.hint);
      body = (
        <>
          <p>{text(`${screen.clientId} にログインします。パスワードは不要です。`, `Sign in to ${screen.clientId}. No password is needed.`)}</p>
          <div className="space-y-2">
            {USERS.map((user) => (
              <button key={user.username} type="button" autoFocus={user === suggested} onClick={() => finish(user.username)}
                className="block w-full rounded-lg border border-slate-200 px-4 py-3 text-left hover:border-indigo-400 hover:bg-indigo-50 focus-visible:outline-2 focus-visible:outline-indigo-600">
                <span className="flex items-center gap-2 font-mono font-semibold text-indigo-700">
                  {user.username} {user === suggested && <Badge color="indigo">login_hint</Badge>}
                </span>
                <span className="mt-1 block text-xs leading-relaxed text-slate-600">{user.summary[lang]}</span>
              </button>
            ))}
          </div>
        </>
      );
      actions = <Button variant="secondary" onClick={cancel}>{text('キャンセル', 'Cancel')}</Button>;
      break;
    }
    case 'consent':
      title = screen.userCode ? text('デバイスを承認しますか？', 'Authorize this device?') : text('アクセスを許可しますか？', 'Grant access?');
      body = (
        <>
          {screen.userCode && (
            <div className="rounded-lg bg-indigo-50 px-4 py-3 text-indigo-900">
              <div className="font-mono text-xl font-semibold tracking-widest">{screen.userCode}</div>
              {text('デバイスに表示されたコードと同じか確認してください。', 'Check that this matches the code on your device.')}
            </div>
          )}
          <p>{text(`${screen.username} として ${screen.clientId} に次のアクセスを許可しますか？`, `Allow ${screen.clientId} the following access as ${screen.username}?`)}</p>
          <ul className="divide-y divide-slate-100 border-y border-slate-100">
            {screen.scopes.map((scope) => (
              <li key={scope} className="py-2">
                <code className="font-semibold text-slate-900">{scope}</code>
                <div className="text-xs leading-relaxed text-slate-600">
                  {scope.startsWith('delegation:client:')
                    ? text(`${scope.slice('delegation:client:'.length)} があなたの代理として動作します。この同意は保存されません。`, `Let ${scope.slice('delegation:client:'.length)} act on your behalf. This consent is not saved.`)
                    : SCOPE_INFO[scope]?.[lang]}
                </div>
              </li>
            ))}
          </ul>
        </>
      );
      actions = <><Button variant="secondary" onClick={cancel}>{text('いいえ', 'No')}</Button><Button onClick={() => finish('yes')}>{text('はい', 'Yes')}</Button></>;
      break;
    case 'logout':
      title = text('ログアウトしますか？', 'Do you want to log out?');
      body = (
        <>
          <p>{text(`${screen.username} の SSO セッションが終了します。以下のクライアントからもログアウトします。`, `This ends the SSO session for ${screen.username} and signs you out of these clients:`)}</p>
          <div className="flex flex-wrap gap-2">{screen.clients.map((id) => <Badge key={id}>{id}</Badge>)}</div>
        </>
      );
      actions = <><Button variant="secondary" onClick={cancel}>{text('キャンセル', 'Cancel')}</Button><Button onClick={() => finish('yes')}>{text('ログアウト', 'Log out')}</Button></>;
      break;
    case 'code':
      title = text('デバイスコードの確認', 'Verify device code');
      body = (
        <form className="space-y-4" onSubmit={(event) => {
          event.preventDefault();
          finish(String(new FormData(event.currentTarget).get('user_code')));
        }}>
          <Field label={text('デバイスに表示された user_code', 'User code shown on the device')}>
            <input className={inputClass} name="user_code" required autoComplete="off" placeholder="XXXX-XXXX" />
          </Field>
          <div className="flex justify-end gap-2"><Button variant="secondary" onClick={cancel}>{text('キャンセル', 'Cancel')}</Button><Button type="submit">{text('次へ', 'Continue')}</Button></div>
        </form>
      );
      break;
    case 'notice':
      title = screen.title;
      body = <p className={screen.error ? 'text-rose-700' : undefined}>{screen.message}</p>;
      actions = <Button onClick={cancel}>{text('閉じる', 'Close')}</Button>;
      break;
  }
  return (
    <dialog ref={ref} lang={lang} aria-labelledby="sim-title" onCancel={cancel}
      className="m-auto max-h-[90dvh] w-[min(30rem,92vw)] overflow-y-auto rounded-xl bg-white p-0 shadow-2xl backdrop:bg-slate-900/50">
      <header className="border-b border-slate-200 px-6 py-4">
        <div className="mb-1 text-xs font-medium text-indigo-600">Keycloak Playground · {text('ブラウザ内のシミュレーション', 'In-browser simulation')}</div>
        <h2 id="sim-title" className="text-lg font-semibold text-slate-900">{title}</h2>
      </header>
      <div className="space-y-4 px-6 py-5 text-sm leading-relaxed break-words text-slate-700">{body}</div>
      {actions && <footer className="sticky bottom-0 flex justify-end gap-2 border-t border-slate-100 bg-white px-6 py-4">{actions}</footer>}
    </dialog>
  );
}
