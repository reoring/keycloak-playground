import { getLang, t, type Text } from './i18n';

export type DecodedJwt = {
  header: Record<string, unknown>;
  payload: Record<string, unknown>;
  parts: [string, string, string];
};

const JWT_RE = /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*$/;

export function looksLikeJwt(s: string): boolean {
  return JWT_RE.test(s.trim());
}

export function b64urlToBytes(part: string): Uint8Array<ArrayBuffer> {
  const b64 = part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '=');
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

export function b64urlJson(part: string): Record<string, unknown> {
  return JSON.parse(new TextDecoder().decode(b64urlToBytes(part))) as Record<string, unknown>;
}

export function decodeJwt(raw: string | undefined | null): DecodedJwt | null {
  if (!raw || !looksLikeJwt(raw)) return null;
  const parts = raw.trim().split('.') as [string, string, string];
  try {
    return { header: b64urlJson(parts[0]), payload: b64urlJson(parts[1]), parts };
  } catch {
    return null;
  }
}

export function audOf(payload: Record<string, unknown> | undefined): string[] {
  const aud = payload?.aud;
  if (aud === undefined || aud === null) return [];
  return Array.isArray(aud) ? aud.map(String) : [String(aud)];
}

/** Keycloak の typ クレーム → 表示名 */
export const TYP_LABEL: Record<string, Text> = {
  Bearer: { ja: 'アクセストークン', en: 'Access token' },
  DPoP: { ja: 'DPoP アクセストークン', en: 'DPoP access token' },
  ID: { ja: 'ID トークン', en: 'ID token' },
  Refresh: { ja: 'リフレッシュトークン', en: 'Refresh token' },
  Offline: { ja: 'オフライントークン', en: 'Offline token' },
  Logout: { ja: 'ログアウトトークン', en: 'Logout token' },
};

export const TIME_CLAIMS: Record<string, true> = { exp: true, iat: true, nbf: true, auth_time: true };

export function fmtEpoch(sec: number): string {
  return new Date(sec * 1000).toLocaleString(getLang() === 'ja' ? 'ja-JP' : 'en-US', { hour12: false });
}

export function fmtDuration(totalSec: number): string {
  const s = Math.abs(Math.round(totalSec));
  const ja = getLang() === 'ja';
  if (s < 60) return ja ? `${s}秒` : `${s}s`;
  if (s < 3600) return ja ? `${Math.floor(s / 60)}分${s % 60 ? `${s % 60}秒` : ''}` : `${Math.floor(s / 60)}m${s % 60 ? ` ${s % 60}s` : ''}`;
  if (s < 86400) return ja ? `${Math.floor(s / 3600)}時間${Math.floor((s % 3600) / 60)}分` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  return ja ? `${Math.floor(s / 86400)}日${Math.floor((s % 86400) / 3600)}時間` : `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`;
}

/** exp までの残り時間 ("あと 4分12秒" / "expires in 4m 12s") */
export function expiryText(exp: unknown, nowMs = Date.now()): string {
  if (typeof exp !== 'number') return t('期限なし', 'no expiry');
  const diff = exp - nowMs / 1000;
  if (diff > 0) return t(`あと ${fmtDuration(diff)}`, `expires in ${fmtDuration(diff)}`);
  return t(`${fmtDuration(diff)}前に期限切れ`, `expired ${fmtDuration(diff)} ago`);
}

/** クレームの説明 */
export const CLAIM_INFO: Record<string, Text> = {
  iss: {
    ja: '発行者 (issuer)。レルムの URL。KC_HOSTNAME から決まるので、コンテナ内部から呼んでもブラウザと同じ値になる',
    en: 'Issuer: the realm URL. It comes from KC_HOSTNAME, so it is the same even when called from inside the container network',
  },
  sub: {
    ja: '主体 (subject)。ユーザーの ID (Keycloak のユーザー UUID)。サービスアカウントならそのユーザーの ID',
    en: "Subject: the user's ID (Keycloak user UUID). For a service account, the service account user's ID",
  },
  aud: {
    ja: '受け手 (audience)。このトークンを受け取ってよい相手。リソースサーバーは自分が含まれるか必ず確認する',
    en: 'Audience: who may accept this token. A resource server must check that it is listed here',
  },
  azp: { ja: 'トークンを要求したクライアント (authorized party)', en: 'Authorized party: the client that requested the token' },
  exp: { ja: '有効期限', en: 'Expiration time' },
  iat: { ja: '発行時刻', en: 'Issued at' },
  nbf: { ja: 'これより前は無効', en: 'Not valid before' },
  auth_time: {
    ja: 'ユーザーが実際にログイン (認証) した時刻。SSO で再利用されると古い時刻のまま',
    en: 'When the user actually authenticated. Stays at the original time when the SSO session is reused',
  },
  jti: {
    ja: 'トークン ID。Keycloak 26 ではセッション種別やグラントを表す接頭辞が付く (例 onrtac:… / trrtcc:…)',
    en: 'Token ID. Keycloak 26 prefixes it with the session type and grant (e.g. onrtac:… / trrtcc:…)',
  },
  typ: {
    ja: 'Keycloak 独自のトークン種別。Bearer または DPoP = アクセストークン / ID / Refresh / Offline / Logout',
    en: 'Keycloak-specific token type: Bearer or DPoP = access token / ID / Refresh / Offline / Logout',
  },
  sid: {
    ja: 'ユーザーセッション ID。セッション画面の ID と一致する。ログアウトするとこのセッションが消える',
    en: 'User session ID, the same as on the Sessions page. Logging out removes this session',
  },
  session_state: { ja: 'ユーザーセッション ID (旧来のクレーム名)', en: 'User session ID (legacy claim name)' },
  nonce: {
    ja: 'ID トークンでは認可リクエストの値と照合する。DPoP 証明では送信先から受け取った DPoP-Nonce を入れる',
    en: 'In an ID token, compare with the authorization request. In a DPoP proof, echo the DPoP-Nonce from this server',
  },
  at_hash: {
    ja: 'アクセストークンのハッシュ。ID トークンと一緒に返ったアクセストークンが改ざんされていないか確認できる',
    en: 'Hash of the access token, so the client can check the access token returned with this ID token was not swapped',
  },
  c_hash: { ja: '認可コードのハッシュ', en: 'Hash of the authorization code' },
  acr: {
    ja: '認証コンテキストクラス。1 = このログインでパスワード認証した、0 = SSO クッキーで認証を省略した',
    en: 'Authentication context class: 1 = the user entered a password in this login, 0 = authentication was skipped via the SSO cookie',
  },
  scope: {
    ja: '付与されたスコープ。要求したスコープのうち、クライアントに割り当てられていて実際に付与されたもの',
    en: 'Granted scopes: the requested scopes that are assigned to the client and were actually granted',
  },
  realm_access: { ja: 'レルムロール。クライアントのロールスコープ設定で絞り込まれた結果', en: "Realm roles, filtered by the client's role scope mappings" },
  resource_access: {
    ja: 'クライアントロール (クライアントごと)。リソースサーバーは自分の client_id の roles を見る',
    en: 'Client roles per client. A resource server looks at the roles under its own client_id',
  },
  'allowed-origins': { ja: 'CORS で許可されるオリジン (web-origins スコープ)', en: 'Origins allowed for CORS (web-origins scope)' },
  preferred_username: { ja: 'ユーザー名', en: 'Username' },
  email: { ja: 'メールアドレス', en: 'Email address' },
  email_verified: { ja: 'メールアドレス確認済みか', en: 'Whether the email address is verified' },
  name: { ja: '氏名', en: 'Full name' },
  given_name: { ja: '名', en: 'Given name' },
  family_name: { ja: '姓', en: 'Family name' },
  groups: { ja: '所属グループ (groups スコープで追加)', en: 'Group membership (added by the groups scope)' },
  client_id: {
    ja: 'サービスアカウントのトークンで、どのクライアントのサービスアカウントかを示す',
    en: 'In a service account token, which client the service account belongs to',
  },
  clientHost: { ja: 'サービスアカウントがトークンを取得したホスト', en: 'Host the service account requested the token from' },
  clientAddress: { ja: 'サービスアカウントがトークンを取得した IP アドレス', en: 'IP address the service account requested the token from' },
  may_act: {
    ja: '委任: このアクター (sub / client_id) がこのユーザーの代理として行動してよい、という事前許可 (RFC 8693)',
    en: 'Delegation: prior permission for this actor (sub / client_id) to act on behalf of the user (RFC 8693)',
  },
  act: {
    ja: '委任: 実際に行動しているアクター。sub はユーザーのまま、誰が代理で操作しているかがわかる (RFC 8693)',
    en: 'Delegation: the actor actually acting. sub stays the user, and this shows who is acting for them (RFC 8693)',
  },
  events: { ja: 'バックチャネルログアウトのイベント', en: 'Back-channel logout event' },
  cnf: { ja: 'sender-constrained トークン (DPoP / mTLS) の鍵の情報', en: 'Key confirmation for sender-constrained tokens (DPoP / mTLS)' },
  htm: { ja: '証明を使う HTTP メソッド', en: 'HTTP method covered by the proof' },
  htu: { ja: 'クエリとフラグメントを除いた送信先 URI', en: 'Target URI without query or fragment' },
  ath: { ja: 'アクセストークンの SHA-256 を base64url 化した値', en: 'Base64url-encoded SHA-256 of the access token' },
  'not-before-policy': {
    ja: 'この時刻より前に発行されたトークンは無効 (管理者の "Push / Revocation")',
    en: 'Tokens issued before this time are invalid (admin "Push / Revocation")',
  },
};

export const HEADER_INFO: Record<string, Text> = {
  jwk: { ja: 'DPoP 証明の署名を検証する公開鍵。秘密鍵は含めない', en: 'Public key for verifying the DPoP proof. Never include private key material' },
  alg: { ja: '署名アルゴリズム (RS256 = RSA + SHA-256)', en: 'Signature algorithm (RS256 = RSA + SHA-256)' },
  kid: {
    ja: '署名鍵の ID。JWKS (certs エンドポイント) の同じ kid の公開鍵で検証する',
    en: 'Signing key ID. Verify with the public key that has the same kid in the JWKS (certs endpoint)',
  },
  typ: { ja: 'JWT の種類', en: 'JWT type' },
};
