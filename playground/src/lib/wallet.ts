import { useSyncExternalStore } from 'react';
import { tr, type Text } from './i18n';
import { decodeJwt } from './jwt';
import { simulated } from './simulation';

export type TokenKind = 'access_token' | 'id_token' | 'refresh_token' | 'logout_token' | 'opaque';

export type WalletToken = {
  id: string;
  kind: TokenKind;
  raw: string;
  /** トークンを取得したクライアント */
  clientId: string;
  /** 取得方法 (VIA_LABEL のキー) */
  via: string;
  username?: string;
  createdAt: number;
  /** 同じレスポンスで返ったトークンは同じ groupId */
  groupId: string;
  /** リフレッシュ・交換の元になったトークン */
  parentId?: string;
};

export const KIND_LABEL: Record<TokenKind, Text> = {
  access_token: { ja: 'アクセストークン', en: 'Access token' },
  id_token: { ja: 'ID トークン', en: 'ID token' },
  refresh_token: { ja: 'リフレッシュトークン', en: 'Refresh token' },
  logout_token: { ja: 'ログアウトトークン', en: 'Logout token' },
  opaque: { ja: 'トークン', en: 'Token' },
};

export const VIA_LABEL: Record<string, Text> = {
  authorization_code: { ja: '認可コード', en: 'authorization code' },
  refresh_token: { ja: 'リフレッシュ', en: 'refresh' },
  client_credentials: { ja: 'クライアントクレデンシャル', en: 'client credentials' },
  password: { ja: 'パスワード', en: 'password' },
  device_code: { ja: 'デバイスフロー', en: 'device flow' },
  token_exchange: { ja: 'トークン交換', en: 'token exchange' },
  delegation: { ja: '委任の交換', en: 'delegated exchange' },
  manual: { ja: '手入力', en: 'pasted' },
};

/** 一覧やセレクトに出す名前 ("アクセストークン — spa / alice (認可コード)")。言語に合わせて描画時に作る */
export function tokenLabel(tok: WalletToken): string {
  const via = VIA_LABEL[tok.via] ? tr(VIA_LABEL[tok.via]) : tok.via;
  return `${tr(KIND_LABEL[tok.kind])} — ${tok.clientId}${tok.username ? ` / ${tok.username}` : ''} (${via})`;
}

const STORAGE_KEY = 'kc-playground.wallet.v1';
const MAX_TOKENS = 80;

function load(): WalletToken[] {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]') as WalletToken[];
  } catch {
    return [];
  }
}

let tokens: WalletToken[] = simulated ? [] : load();
const listeners = new Set<() => void>();

function commit(next: WalletToken[]) {
  tokens = next.slice(-MAX_TOKENS);
  if (!simulated) localStorage.setItem(STORAGE_KEY, JSON.stringify(tokens));
  listeners.forEach((l) => l());
}

window.addEventListener('storage', (e) => {
  if (!simulated && e.key === STORAGE_KEY) {
    tokens = load();
    listeners.forEach((l) => l());
  }
});

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** 新しい順 */
export function useWallet(): WalletToken[] {
  return useSyncExternalStore(subscribe, () => tokens);
}

export const wallet = {
  all: () => tokens,
  get: (id: string | undefined) => tokens.find((t) => t.id === id),
  findByRaw: (raw: string) => tokens.find((t) => t.raw === raw),
  remove: (id: string) => commit(tokens.filter((t) => t.id !== id)),
  clear: () => commit([]),
  add(list: Array<Omit<WalletToken, 'id' | 'createdAt'>>): WalletToken[] {
    const now = Date.now();
    const added = list.map((t) => ({ ...t, id: crypto.randomUUID(), createdAt: now }));
    commit([...tokens, ...added]);
    return added;
  },
};

/** JWT の typ クレームから種類を決める (トークン交換では access_token フィールドに ID トークンが入ることがある) */
export function kindOf(raw: string, field?: string): TokenKind {
  const typ = decodeJwt(raw)?.payload.typ;
  if (typ === 'Bearer' || typ === 'DPoP') return 'access_token';
  if (typ === 'ID') return 'id_token';
  if (typ === 'Refresh' || typ === 'Offline') return 'refresh_token';
  if (typ === 'Logout') return 'logout_token';
  if (field === 'access_token' || field === 'id_token' || field === 'refresh_token') return field;
  return 'opaque';
}

/** トークンレスポンス (access_token / id_token / refresh_token) をウォレットに保存する */
export function saveTokenResponse(
  json: Record<string, unknown> | undefined,
  meta: { clientId: string; via: string; parentId?: string },
): WalletToken[] {
  if (!json) return [];
  const fields = ['access_token', 'id_token', 'refresh_token'] as const;
  const present = fields.filter((f) => typeof json[f] === 'string' && json[f]);
  if (!present.length) return [];
  const groupId = crypto.randomUUID();
  const username = present
    .map((f) => decodeJwt(json[f] as string)?.payload.preferred_username)
    .find((u): u is string => typeof u === 'string');
  return wallet.add(
    present.map((field) => {
      const raw = json[field] as string;
      return {
        kind: kindOf(raw, field),
        raw,
        clientId: meta.clientId,
        via: meta.via,
        username,
        groupId,
        parentId: meta.parentId,
      };
    }),
  );
}
