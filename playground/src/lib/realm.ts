// keycloak/import/playground-realm.json の内容を UI 用にまとめたもの。
// レルム定義を変えたらここも合わせる。
import type { Text } from './i18n';

export type ClientInfo = {
  clientId: string;
  /** 一言で役割 */
  title: Text;
  type: 'public' | 'confidential';
  secret?: string;
  description: Text;
  defaultScopes: string[];
  optionalScopes: string[];
  tokenExchange?: boolean;
  consentRequired?: boolean;
  serviceAccount?: boolean;
  grants: string[];
};

export const CLIENTS: Record<string, ClientInfo> = {
  spa: {
    clientId: 'spa',
    title: { ja: 'SPA (public)', en: 'SPA (public)' },
    type: 'public',
    description: {
      ja: 'ブラウザで動く SPA。client_secret を持てないので PKCE (S256 必須) で認可コードを守る。',
      en: 'A browser SPA. It cannot keep a client_secret, so PKCE (S256 required) protects the authorization code.',
    },
    defaultScopes: ['basic', 'acr', 'web-origins', 'profile', 'email', 'roles'],
    optionalScopes: ['offline_access', 'orders', 'groups', 'address', 'phone'],
    grants: ['authorization_code', 'refresh_token'],
  },
  'web-app': {
    clientId: 'web-app',
    title: { ja: 'Web アプリ (confidential)', en: 'Web app (confidential)' },
    type: 'confidential',
    secret: 'web-app-secret',
    description: {
      ja: 'サーバーサイド Web アプリ。client_secret でクライアント認証する。バックチャネルログアウトを受け取る。',
      en: 'A server-side web app. Authenticates with its client_secret and receives back-channel logout notifications.',
    },
    defaultScopes: ['basic', 'acr', 'web-origins', 'profile', 'email', 'roles'],
    optionalScopes: ['offline_access', 'orders', 'groups', 'address', 'phone'],
    grants: ['authorization_code', 'refresh_token', 'password'],
  },
  cli: {
    clientId: 'cli',
    title: { ja: 'CLI (デバイスフロー)', en: 'CLI (device flow)' },
    type: 'public',
    description: {
      ja: 'ブラウザを持たない CLI / TV アプリ。デバイス認可グラントでログインする。',
      en: 'A CLI / TV app without a browser. Signs in with the device authorization grant.',
    },
    defaultScopes: ['basic', 'acr', 'profile', 'email', 'roles'],
    optionalScopes: ['offline_access', 'orders', 'groups'],
    grants: ['urn:ietf:params:oauth:grant-type:device_code', 'refresh_token'],
  },
  'batch-service': {
    clientId: 'batch-service',
    title: { ja: 'バッチ (client credentials)', en: 'Batch job (client credentials)' },
    type: 'confidential',
    secret: 'batch-service-secret',
    serviceAccount: true,
    description: {
      ja: 'ユーザーが介在しないバッチ。サービスアカウントとして inventory-api を呼ぶ。',
      en: 'A batch job with no user involved. Calls inventory-api as its service account.',
    },
    defaultScopes: ['basic', 'acr', 'profile', 'roles', 'service_account', 'inventory'],
    optionalScopes: [],
    grants: ['client_credentials'],
  },
  'orders-api': {
    clientId: 'orders-api',
    title: { ja: '注文 API (リソースサーバー / 交換する側)', en: 'Orders API (resource server / exchanges tokens)' },
    type: 'confidential',
    secret: 'orders-api-secret',
    tokenExchange: true,
    description: {
      ja: 'SPA からユーザーのトークンを受け取る API。inventory-api を呼ぶためにトークン交換する。',
      en: "Receives the user's token from the SPA, and exchanges it to call inventory-api.",
    },
    defaultScopes: ['basic', 'acr', 'roles'],
    optionalScopes: ['inventory', 'profile', 'email', 'offline_access'],
    grants: ['urn:ietf:params:oauth:grant-type:token-exchange'],
  },
  'inventory-api': {
    clientId: 'inventory-api',
    title: { ja: '在庫 API (下流のリソースサーバー)', en: 'Inventory API (downstream resource server)' },
    type: 'confidential',
    secret: 'inventory-api-secret',
    description: {
      ja: 'orders-api や AI エージェントから呼ばれる下流 API。aud=inventory-api と stock.read ロールを要求する。',
      en: 'A downstream API called by orders-api and the AI agent. Requires aud=inventory-api and the stock.read role.',
    },
    defaultScopes: [],
    optionalScopes: [],
    grants: [],
  },
  'billing-api': {
    clientId: 'billing-api',
    title: { ja: '請求 API (交換できない相手)', en: 'Billing API (cannot be exchanged for)' },
    type: 'confidential',
    secret: 'billing-api-secret',
    description: {
      ja: 'orders-api に billing 用のスコープを与えていないため、トークン交換の audience に指定すると拒否される。',
      en: 'orders-api has no client scope for billing, so asking for it as a token exchange audience is rejected.',
    },
    defaultScopes: [],
    optionalScopes: [],
    grants: [],
  },
  'agent-chat': {
    clientId: 'agent-chat',
    title: { ja: 'エージェント画面 (同意必須)', en: 'Agent chat (consent required)' },
    type: 'public',
    consentRequired: true,
    description: {
      ja: 'ユーザーが AI エージェントに代理を頼む画面。委任スコープ delegation:client:ai-agent を要求する。',
      en: 'Where the user asks the AI agent to act on their behalf. Requests the delegation scope delegation:client:ai-agent.',
    },
    defaultScopes: ['basic', 'acr', 'web-origins', 'profile', 'roles'],
    optionalScopes: ['email', 'groups', 'delegation:client'],
    grants: ['authorization_code'],
  },
  'ai-agent': {
    clientId: 'ai-agent',
    title: { ja: 'AI エージェント (委任のアクター)', en: 'AI agent (delegation actor)' },
    type: 'confidential',
    secret: 'ai-agent-secret',
    serviceAccount: true,
    tokenExchange: true,
    description: {
      ja: 'ユーザーの代理として inventory-api を呼ぶエージェント。サービスアカウント + 標準トークン交換。',
      en: 'An agent that calls inventory-api on behalf of the user. Service account + standard token exchange.',
    },
    defaultScopes: ['basic', 'acr', 'profile', 'roles', 'service_account', 'inventory'],
    optionalScopes: [],
    grants: ['client_credentials', 'urn:ietf:params:oauth:grant-type:token-exchange'],
  },
};

export const USERS: Array<{ username: string; password: string; summary: Text }> = [
  {
    username: 'alice',
    password: 'alice',
    summary: { ja: 'staff / order.read / stock.read / グループ sales', en: 'staff / order.read / stock.read / group sales' },
  },
  {
    username: 'bob',
    password: 'bob',
    summary: {
      ja: 'staff, manager / order.read, order.write / stock.read, stock.write / invoice.read / グループ warehouse',
      en: 'staff, manager / order.read, order.write / stock.read, stock.write / invoice.read / group warehouse',
    },
  },
  {
    username: 'carol',
    password: 'carol',
    summary: { ja: 'アプリのロールなし (API を呼ぶと 403 になる)', en: 'no app roles (API calls return 403)' },
  },
];

export const SCOPE_INFO: Record<string, Text> = {
  openid: {
    ja: 'OIDC のリクエストであることを示す。これがあると ID トークンが発行され、UserInfo を呼べる',
    en: 'Marks the request as OIDC. An ID token is issued and UserInfo can be called',
  },
  basic: { ja: 'sub と auth_time を入れる (Keycloak 25+ のデフォルトスコープ)', en: 'Adds sub and auth_time (default scope since Keycloak 25)' },
  acr: { ja: 'acr (認証コンテキストクラス) を入れる', en: 'Adds acr (authentication context class)' },
  'web-origins': { ja: 'allowed-origins (CORS 許可オリジン) を入れる', en: 'Adds allowed-origins (CORS origins)' },
  profile: { ja: '名前・preferred_username などのプロフィールクレーム', en: 'Profile claims such as name and preferred_username' },
  email: { ja: 'email / email_verified', en: 'email / email_verified' },
  roles: {
    ja: 'realm_access / resource_access (ロール) と、ロールから決まる aud (audience resolve)',
    en: 'realm_access / resource_access (roles) and the aud derived from roles (audience resolve)',
  },
  offline_access: {
    ja: 'オフライントークン (ログアウトしても失効しない長期リフレッシュトークン)',
    en: 'Offline token (a long-lived refresh token that survives logout)',
  },
  orders: {
    ja: 'aud に orders-api を追加し、orders-api のクライアントロールをトークンに含める (このplayground独自)',
    en: "Adds orders-api to aud and includes orders-api's client roles (specific to this playground)",
  },
  inventory: {
    ja: 'aud に inventory-api を追加し、inventory-api のクライアントロールをトークンに含める (このplayground独自)',
    en: "Adds inventory-api to aud and includes inventory-api's client roles (specific to this playground)",
  },
  groups: { ja: 'groups クレーム (所属グループ) を追加する (このplayground独自)', en: 'Adds the groups claim (specific to this playground)' },
  address: { ja: '住所クレーム', en: 'Address claim' },
  phone: { ja: '電話番号クレーム', en: 'Phone number claims' },
  service_account: { ja: 'サービスアカウントのトークンに client_id などを入れる', en: 'Adds client_id and friends to service account tokens' },
  'kc-admin-api': { ja: 'Admin REST API を呼ぶためのスコープ (Keycloak 26.8〜必須)', en: 'Required to call the Admin REST API (Keycloak 26.8+)' },
  'delegation:client': {
    ja: '委任 (プレビュー機能)。delegation:client:<actor client_id> の形で要求すると may_act クレームが入る',
    en: 'Delegation (preview). Requesting delegation:client:<actor client_id> adds the may_act claim',
  },
};

/** トレース / シーケンス図のレーン */
export const LANES: Record<string, { label: Text; className: string }> = {
  browser: { label: { ja: 'ブラウザ', en: 'Browser' }, className: 'bg-slate-100 text-slate-700 border-slate-300' },
  spa: { label: { ja: 'spa', en: 'spa' }, className: 'bg-sky-100 text-sky-800 border-sky-300' },
  'web-app': { label: { ja: 'web-app', en: 'web-app' }, className: 'bg-cyan-100 text-cyan-800 border-cyan-300' },
  cli: { label: { ja: 'cli', en: 'cli' }, className: 'bg-teal-100 text-teal-800 border-teal-300' },
  'agent-chat': { label: { ja: 'agent-chat', en: 'agent-chat' }, className: 'bg-pink-100 text-pink-800 border-pink-300' },
  'batch-service': { label: { ja: 'batch-service', en: 'batch-service' }, className: 'bg-lime-100 text-lime-800 border-lime-300' },
  'orders-api': { label: { ja: 'orders-api', en: 'orders-api' }, className: 'bg-amber-100 text-amber-800 border-amber-300' },
  'inventory-api': { label: { ja: 'inventory-api', en: 'inventory-api' }, className: 'bg-orange-100 text-orange-800 border-orange-300' },
  'billing-api': { label: { ja: 'billing-api', en: 'billing-api' }, className: 'bg-stone-100 text-stone-700 border-stone-300' },
  'ai-agent': { label: { ja: 'ai-agent', en: 'ai-agent' }, className: 'bg-fuchsia-100 text-fuchsia-800 border-fuchsia-300' },
  'playground-admin': { label: { ja: 'playground (管理API)', en: 'playground (admin API)' }, className: 'bg-zinc-100 text-zinc-700 border-zinc-300' },
  keycloak: { label: { ja: 'Keycloak', en: 'Keycloak' }, className: 'bg-indigo-100 text-indigo-800 border-indigo-300' },
};

export const LANE_ORDER = Object.keys(LANES);

export const GRANT = {
  authorizationCode: 'authorization_code',
  refreshToken: 'refresh_token',
  clientCredentials: 'client_credentials',
  password: 'password',
  deviceCode: 'urn:ietf:params:oauth:grant-type:device_code',
  tokenExchange: 'urn:ietf:params:oauth:grant-type:token-exchange',
} as const;

export const TOKEN_TYPE = {
  access: 'urn:ietf:params:oauth:token-type:access_token',
  refresh: 'urn:ietf:params:oauth:token-type:refresh_token',
  id: 'urn:ietf:params:oauth:token-type:id_token',
} as const;
