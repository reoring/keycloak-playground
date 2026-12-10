// playground サーバーが生成する文言 (トレースのラベル・mock API のメッセージ・検証結果) の言語。
// ブラウザは API を呼ぶたびに x-playground-lang ヘッダーで画面の言語を送る。ローカルで 1 人が使う前提なので、
// 最後に受け取った言語をサーバー全体で使う (Keycloak から届くバックチャネルログアウトの記録にも使うため)。

export type Lang = 'ja' | 'en';

let current: Lang = 'ja';

export function setLangFromHeader(value: string | string[] | undefined) {
  if (value === 'ja' || value === 'en') current = value;
}

export function t(ja: string, en: string): string {
  return current === 'ja' ? ja : en;
}
