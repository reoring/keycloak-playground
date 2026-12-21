import { simulated } from './simulation';

export type AppConfig = {
  keycloakUrl: string;
  keycloakBackchannel: string;
  realm: string;
  issuer: string;
  playgroundUrl: string;
};

/** /api/config の値。描画前に loadConfig() で埋める */
export const config: AppConfig = simulated
  ? {
      keycloakUrl: 'https://keycloak.example',
      keycloakBackchannel: 'https://keycloak.example',
      realm: 'playground',
      issuer: 'https://keycloak.example/realms/playground',
      playgroundUrl: 'https://playground.example',
    }
  : { keycloakUrl: '', keycloakBackchannel: '', realm: '', issuer: '', playgroundUrl: '' };

export async function loadConfig(): Promise<void> {
  const res = await fetch('/api/config');
  if (!res.ok) throw new Error(`/api/config → ${res.status}`);
  Object.assign(config, await res.json());
}

export function endpoints() {
  const oidc = `${config.issuer}/protocol/openid-connect`;
  return {
    discovery: `${config.issuer}/.well-known/openid-configuration`,
    auth: `${oidc}/auth`,
    token: `${oidc}/token`,
    userinfo: `${oidc}/userinfo`,
    introspect: `${oidc}/token/introspect`,
    revoke: `${oidc}/revoke`,
    logout: `${oidc}/logout`,
    device: `${oidc}/auth/device`,
    par: `${oidc}/ext/par/request`,
    certs: `${oidc}/certs`,
    callback: `${config.playgroundUrl}/callback`,
    loggedOut: `${config.playgroundUrl}/logged-out`,
    adminConsole: `${config.keycloakUrl}/admin/master/console/#/${config.realm}`,
    accountConsole: `${config.issuer}/account`,
  };
}

/** 管理コンソールの該当画面へのリンク (clientUuid は /api/admin/clients から取得) */
export function adminConsoleUrl(path = ''): string {
  return `${endpoints().adminConsole}${path}`;
}
