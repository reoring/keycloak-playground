import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { config, issuer, laneFor, oidcInternal, toInternalUrl } from './config.ts';
import { addEntry, clearEntries, listEntries, subscribe, tracedFetch, type NewTraceEntry } from './trace.ts';
import { t, setLangFromHeader } from './i18n.ts';
import { AdminApiError } from './keycloak.ts';
import { handleMock } from './mock-apis.ts';
import { handleAdmin } from './admin-routes.ts';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
}

async function serveStatic(res: ServerResponse, pathname: string) {
  const root = path.resolve(config.staticDir);
  let file = path.resolve(root, '.' + decodeURIComponent(pathname));
  if (!file.startsWith(root)) return sendJson(res, 404, { error: 'not found' });
  try {
    if ((await stat(file)).isDirectory()) file = path.join(file, 'index.html');
  } catch {
    // SPA のルート (/callback など) は index.html を返す
    file = path.join(root, 'index.html');
  }
  try {
    const data = await readFile(file);
    const isAsset = file.includes(`${path.sep}assets${path.sep}`);
    res.writeHead(200, {
      'content-type': MIME[path.extname(file)] ?? 'application/octet-stream',
      'cache-control': isAsset ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
    res.end(data);
  } catch {
    sendJson(res, 404, { error: t(`フロントエンドがビルドされていません (${root})。npm run build を実行してください`, `The frontend has not been built (${root}). Run npm run build`) });
  }
}

type SendInput = {
  from?: string;
  to?: string;
  label?: string;
  runId?: string;
  method?: string;
  url: string;
  headers?: Record<string, string>;
  body?: string;
};

async function route(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const { pathname } = url;
  const method = req.method ?? 'GET';
  // 画面の言語 (サーバーが作る文言に使う)。ヘッダーのない通信 (Keycloak からの通知など) は直前の言語のまま
  setLangFromHeader(req.headers['x-playground-lang']);

  if (pathname.startsWith('/mock/')) {
    const r = await handleMock(req, url);
    if (!r) return sendJson(res, 404, { error: 'not_found' });
    return sendJson(res, r.status, r.body, r.headers);
  }

  if (pathname === '/backchannel-logout' && method === 'POST') {
    // Keycloak (コンテナ) → web-app のバックチャネルログアウト通知
    const body = await readBody(req);
    addEntry({
      from: 'keycloak',
      to: 'web-app',
      kind: 'incoming',
      label: t('バックチャネルログアウト通知 (logout_token)', 'Back-channel logout notification (logout_token)'),
      request: {
        method,
        url: `${config.playgroundUrl}/backchannel-logout`,
        headers: Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, String(v)])),
        body,
      },
      response: { status: 200, statusText: 'OK', headers: {}, body: '' },
    });
    res.writeHead(200);
    return res.end();
  }

  if (!pathname.startsWith('/api/')) {
    if (method !== 'GET' && method !== 'HEAD') return sendJson(res, 405, { error: 'method not allowed' });
    return serveStatic(res, pathname);
  }

  const raw = method === 'GET' || method === 'HEAD' ? '' : await readBody(req);
  const json = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};

  switch (`${method} ${pathname}`) {
    case 'GET /api/config':
      return sendJson(res, 200, {
        keycloakUrl: config.keycloakPublicUrl,
        // DPoP htu is checked against the URL received on the backchannel.
        keycloakBackchannel: config.keycloakInternalUrl,
        realm: config.realm,
        issuer,
        playgroundUrl: config.playgroundUrl,
      });
    case 'GET /api/status': {
      try {
        const r = await fetch(`${oidcInternal.replace(/\/protocol\/openid-connect$/, '')}/.well-known/openid-configuration`);
        return sendJson(res, 200, { keycloak: r.ok, status: r.status });
      } catch (err) {
        return sendJson(res, 200, { keycloak: false, error: err instanceof Error ? err.message : String(err) });
      }
    }
    case 'POST /api/send': {
      const input = json as unknown as SendInput;
      if (!input.url || !toInternalUrl(input.url)) {
        return sendJson(res, 400, {
          error: t(`送信先は Keycloak (${config.keycloakPublicUrl}) か /mock/ の API に限られます: ${input.url}`, `Requests may only go to Keycloak (${config.keycloakPublicUrl}) or the /mock/ APIs: ${input.url}`),
        });
      }
      const r = await tracedFetch({
        from: input.from || 'browser',
        to: input.to || laneFor(input.url),
        label: input.label || `${input.method ?? 'GET'} ${input.url}`,
        runId: input.runId,
        method: (input.method ?? 'GET').toUpperCase(),
        url: input.url,
        headers: input.headers,
        body: input.body,
      });
      return sendJson(res, 200, r.entry);
    }
    case 'GET /api/trace':
      return sendJson(res, 200, { entries: listEntries() });
    case 'GET /api/trace/stream':
      return subscribe(res);
    case 'POST /api/trace': {
      const e = json as unknown as NewTraceEntry;
      return sendJson(res, 200, addEntry({ ...e, from: e.from || 'browser', to: e.to || 'keycloak', kind: e.kind || 'note', label: e.label || '' }));
    }
    case 'DELETE /api/trace':
      clearEntries();
      return sendJson(res, 200, { cleared: true });
  }

  const admin = await handleAdmin(method, pathname, url.searchParams, json);
  if (admin) return sendJson(res, admin.status, admin.body);
  return sendJson(res, 404, { error: 'not_found' });
}

const server = createServer((req, res) => {
  route(req, res).catch((err: unknown) => {
    const status = err instanceof AdminApiError ? err.status : 500;
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[${req.method} ${req.url}]`, message);
    if (!res.headersSent) sendJson(res, status, { error: message });
    else res.end();
  });
});

server.listen(config.port, () => {
  console.log(`Keycloak Playground: ${config.playgroundUrl} (listening on :${config.port})`);
  console.log(`Keycloak: public=${config.keycloakPublicUrl} internal=${config.keycloakInternalUrl} realm=${config.realm}`);
});
