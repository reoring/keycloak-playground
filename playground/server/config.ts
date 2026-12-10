import { fileURLToPath } from 'node:url';

const trimSlash = (s: string) => s.replace(/\/+$/, '');

const keycloakPublicUrl = trimSlash(process.env.KEYCLOAK_PUBLIC_URL ?? 'http://localhost:8080');

export const config = {
  port: Number(process.env.PORT ?? 3000),
  /** ブラウザから見た playground の URL (redirect_uri の基準) */
  playgroundUrl: trimSlash(process.env.PLAYGROUND_URL ?? 'http://localhost:3000'),
  /** ブラウザから見た Keycloak の URL。トークンの iss もこれになる */
  keycloakPublicUrl,
  /** playground サーバーから Keycloak へ実際に接続する URL (compose 内では http://keycloak:8080) */
  keycloakInternalUrl: trimSlash(process.env.KEYCLOAK_INTERNAL_URL ?? keycloakPublicUrl),
  realm: process.env.KEYCLOAK_REALM ?? 'playground',
  staticDir: process.env.STATIC_DIR ?? fileURLToPath(new URL('../dist', import.meta.url)),
  /** クライアント設定を「レルム定義の値に戻す」ときに読む (compose では /app/realm にマウント) */
  realmFile: process.env.REALM_FILE ?? fileURLToPath(new URL('../../keycloak/import/playground-realm.json', import.meta.url)),
};

export const issuer = `${config.keycloakPublicUrl}/realms/${config.realm}`;
export const oidcInternal = `${config.keycloakInternalUrl}/realms/${config.realm}/protocol/openid-connect`;
export const oidcPublic = `${issuer}/protocol/openid-connect`;
export const adminInternal = `${config.keycloakInternalUrl}/admin/realms/${config.realm}`;
export const adminPublic = `${config.keycloakPublicUrl}/admin/realms/${config.realm}`;
/** mock API がサーバー内部で自分自身を呼ぶときの URL */
export const selfInternalUrl = `http://127.0.0.1:${config.port}`;

/** playground-realm.json と同じ値。サーバー側で使う confidential クライアントだけ持つ */
export const clientSecrets = {
  'orders-api': process.env.ORDERS_API_SECRET ?? 'orders-api-secret',
  'inventory-api': process.env.INVENTORY_API_SECRET ?? 'inventory-api-secret',
  'playground-backend': process.env.PLAYGROUND_BACKEND_SECRET ?? 'playground-backend-secret',
} as const;

/** 表示用 URL (localhost) とサーバーが実際に叩く URL (compose 内部名) を相互変換する */
export function toInternalUrl(url: string): string | null {
  if (url.startsWith('/')) {
    if (url.startsWith('/mock/')) return selfInternalUrl + url;
    return config.keycloakInternalUrl + url;
  }
  if (url.startsWith(config.keycloakPublicUrl + '/')) return config.keycloakInternalUrl + url.slice(config.keycloakPublicUrl.length);
  if (url.startsWith(config.playgroundUrl + '/mock/')) return selfInternalUrl + url.slice(config.playgroundUrl.length);
  return null;
}

export function toPublicUrl(url: string): string {
  if (url.startsWith(config.keycloakInternalUrl + '/')) return config.keycloakPublicUrl + url.slice(config.keycloakInternalUrl.length);
  if (url.startsWith(selfInternalUrl + '/')) return config.playgroundUrl + url.slice(selfInternalUrl.length);
  return url;
}

/** URL から sequence 図のレーン名を推定する */
export function laneFor(url: string): string {
  const path = url.replace(/^https?:\/\/[^/]+/, '');
  const m = path.match(/^\/mock\/([^/]+)/);
  if (m) return m[1];
  return 'keycloak';
}
