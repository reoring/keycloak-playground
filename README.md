# Keycloak Playground

English | [日本語](README.ja.md)

[Open the full browser simulator](https://reoring.github.io/keycloak-playground/) · [Standalone DPoP lab](https://reoring.github.io/keycloak-playground/?lab=dpop) · [Download the local playground](https://github.com/reoring/keycloak-playground/releases/latest)

The online edition runs all 19 playground pages with a simulated Keycloak. Start with [Authorization code + PKCE](https://reoring.github.io/keycloak-playground/#/oidc/auth-code), choose `alice`, then use the wallet in [the API chain](https://reoring.github.io/keycloak-playground/#/sts/chain). Requests, login, consent, device approval and the HTTP trace stay inside this tab. Tokens are signed with temporary keys. Reload to reset the mock realm, keys, sessions and wallet.

The simulator models the included exercises, not a complete Keycloak distribution. Console links lead to the corresponding settings and inspectors. Use demo data only. To compare with the real server and its consoles, extract the release archive and run the command below.

A docker compose environment for learning how Keycloak 26.8 behaves by sending real OIDC / OAuth 2.0 / token exchange (STS, RFC 8693) requests.

- **Keycloak** (http://localhost:8080) — inspect and change settings in the admin console. The learning realm `playground` is imported at startup
- **Playground UI** (http://localhost:3000) — runs each flow one step at a time. Every request can be inspected and edited before it is sent, and all HTTP traffic between the playground, the APIs and Keycloak flows into the "HTTP trace" on the right. The UI is available in English and Japanese (switch with "日本語 / English" in the top-right corner)

![Authorization code flow: the token request and the HTTP trace](docs/screenshots/auth-code.en.webp)

> [!WARNING]
> The passwords and client secrets in this repository (`admin` / `admin`, `alice` / `alice`, `web-app-secret`, …) are dummy values for local learning. Keycloak runs in development mode (`start-dev`) and compose listens on `127.0.0.1` only. Do not use this setup anywhere that is reachable from outside.

## Start

```sh
docker compose up -d --build
```

Keycloak takes about 20 seconds to start. The playground starts once Keycloak's health check passes.

| URL | What | Login |
| --- | --- | --- |
| http://localhost:3000 | Playground UI | — |
| http://localhost:8080/admin/master/console/#/playground | Keycloak admin console | `admin` / `admin` |
| http://localhost:8080/realms/playground/account | Account console (end user) | `alice` / `alice`, etc. |

The same information is on the playground's home page ("Connection info"). When a flow takes you to Keycloak's login page, use `alice` / `alice`, `bob` / `bob` or `carol` / `carol` (the password equals the username).

Stop and reset:

```sh
docker compose down      # remove the containers; the next up restores the realm to its initial state
docker compose stop      # stop but keep the state
docker compose logs -f keycloak   # Keycloak's log (e.g. WARNs explaining why a delegation scope was dropped)
```

Keycloak runs in development mode (`start-dev`) with an in-container H2 database, so `down` discards every realm change, session and event.

## Screens

| Home (connection info) | Client settings and behavior |
| --- | --- |
| ![Home](docs/screenshots/home.en.webp) | ![Clients](docs/screenshots/clients.en.webp) |
| **Tokens before and after an exchange** | **Sequence diagram of a microservice chain** |
| ![Standard token exchange](docs/screenshots/exchange.en.webp) | ![Microservice chain](docs/screenshots/chain.en.webp) |
| **JWT signature verification, step by step** | **Authorization code + PKCE** |
| ![JWT / JWKS decoder](docs/screenshots/jwt-tool.en.webp) | ![Authorization code flow](docs/screenshots/auth-code.en.webp) |

## How to use it

### Layout

- **Menu on the left**: pick the flow you want to try
- **Page in the middle**: go through steps ① ② ③ … **from top to bottom**. The result of one step (a token, for example) becomes the input of the next
- **HTTP trace on the right**: the HTTP that actually flowed between the playground, the APIs and Keycloak. Click an entry to open the request / response. Toggle it with "HTTP trace" in the top bar
- **Top bar**: Keycloak status, links to the admin / account consoles, the wallet (number of tokens obtained), and the language switch (日本語 / English)

### Logging in to Keycloak

Buttons such as "Log in with Keycloak →" or "🔑 Log in with spa" send the browser to Keycloak's login page (http://localhost:8080).

| Username | Password | Notes |
| --- | --- | --- |
| alice | alice | A regular user who can read orders and stock |
| bob | bob | Can also create orders and update stock |
| carol | carol | No application roles (API calls return 403) |

- Type the username and password and sign in. Feel free to ignore password manager suggestions
- After logging in you are sent back to the playground page you came from, and the next step appears
- Keycloak keeps an SSO session after the first login, so afterwards you come straight back without seeing the login page (that is expected). To try another user, pick `login` for prompt on the authorization code page, or log out on the Logout page
- Delegation (agent-chat) and the device flow show a consent screen after login; press "Yes"
- Authorization requests carry `ui_locales`, so Keycloak's login page uses the language selected in the playground

### Your first 10 minutes

1. **Authorization code + PKCE** (left menu)
   1. In step 1 pick `spa` (scope `openid` and `orders` are preselected)
   2. In step 3 press "Log in with Keycloak →" and log in as `alice` / `alice`
   3. Back in the playground, step 4 shows the `code` and `state` that Keycloak sent
   4. In step 5 press "Get tokens ▶"
   5. In step 6 switch between the ID token and the access token and compare `aud` / `azp` / `scope`
2. **Standard token exchange (RFC 8693)**
   1. Under "Choose an experiment" pick "✅ Basic: exchange for inventory-api"
   2. Step 1's subject_token is filled in with the access token you just got (if not, press "🔑 Log in with spa")
   3. In step 3 press "Exchange ▶"
   4. Step 4 compares the token before and after (`azp` changes from spa to orders-api, `aud` from orders-api to inventory-api)
   5. Go through the ❌ experiments, press "Exchange ▶" for each, and read which error comes back and why
3. **Microservice chain**: send GET /orders with "exchange" and with "forward" and compare them in the sequence diagram
4. **Keycloak events / Sessions**: see how Keycloak recorded what you just did (LOGIN, CODE_TO_TOKEN, TOKEN_EXCHANGE, client sessions)

### Bind a token to a key with DPoP

Open [DPoP (key binding)](http://localhost:3000/oauth/dpop) and sign in as `alice` / `alice`. Use **Get tokens** to exchange the PKCE code with a browser-signed ES256 proof. Compare the public key thumbprint with `cnf.jkt`, then call Keycloak UserInfo with a valid proof and with a different key. Inspect `htm`, `htu`, `iat`, `jti` and `ath` in the signed claims.

The playground’s **orders-api**, not Keycloak, requires a nonce in this exercise. Choose **Get orders**, find `DPoP-Nonce` on the `401 use_dpop_nonce` response and **Retry with nonce** within 60 seconds. The second proof has a new `jti`. The API checks the proof, the access token and `order.read`. Its nonce and replay caches are in memory for this single server.

Try refreshing with a different key, then the original one. Tokens are saved in the wallet for inspection; the non-exportable private key lives only on this page. If you leave or reload, sign in again. No realm changes are needed. With Compose, `htu` for Keycloak uses the backchannel host `keycloak:8080` shown in the trace.

![DPoP proof and key binding](docs/screenshots/dpop.en.webp)

Based on [ISSOH’s DPoP walkthrough (Japanese)](https://www.issoh.co.jp/tech/details/21131/) and [RFC 9449](https://www.rfc-editor.org/rfc/rfc9449.html).

### Tips

- Steps that need a token pick a matching one from the wallet automatically. If there is none, a login button appears
- You can edit parameters before sending. Unchecked rows are not sent, and "+ Add parameter" adds a row. Break a request on purpose to see how the error looks
- Open "The HTTP request that will be sent" to see the raw HTTP
- The green "Decode JWT" buttons and "Inspect" links decode JWTs, with an explanation for every claim. "Verify the signature" walks through verification step by step with the real values — from picking the key in the JWKS to verifying with WebCrypto. "Tamper with the payload and verify" shows that changing a single field breaks the signature
- Paste any JWT or JWKS into the "JWT / JWKS decoder". Decoding and verification happen only in your browser
- Access tokens live for 5 minutes. When one expires, log in again with the same button (no login page appears while the SSO session is alive)
- Tokens are kept in the browser's localStorage (the wallet) and the HTTP trace in the playground server's memory. Clear them with "Delete all" on the Token wallet page and "Clear" in the trace

### Common pitfalls

| Symptom | Cause and fix |
| --- | --- |
| `400 Invalid token` from token exchange | The subject_token is empty or expired. Prepare a token in step 1 (login button → `alice` / `alice`) |
| `401` (`Token expired`) from an API call | The access token expired (5 minutes). Log in again |
| You come right back without seeing the login page | Keycloak's SSO session is still alive (expected). Use prompt=login or log out to switch users |
| "No authorization request matches this state" | You came back in a different tab from the one that started the login, or the back button replayed the same response. Start the login again |
| Orange cells on the Clients page | A setting still differs from the realm file. Press "Reset to realm file" |
| Something is off | `docker compose down && docker compose up -d` restores the whole realm. In the browser, use "Delete all" on the Token wallet page |

## Menu

| Menu | What you can try |
| --- | --- |
| About this playground | Connection info (URLs and logins), users and clients, a suggested order |
| Clients | What a client is (public / confidential, client authentication, allowed flows, redirect URIs, PKCE, consent, client scopes). See every client's settings, switch them through the Admin REST API, and send real requests to see how a disallowed grant or an unregistered redirect_uri gets rejected |
| Authorization code + PKCE | Generating state / nonce / code_verifier, editing the authorization request, PAR, validating the authorization response, exchanging the code for tokens, making it fail by reusing the code or tampering with the verifier |
| DPoP (key binding) | ES256 proofs, `cnf.jkt`, UserInfo, an orders API nonce challenge and key-bound refresh |
| Refresh tokens | Getting new tokens, reuse detection with Revoke Refresh Token on, offline tokens |
| UserInfo / introspection / revocation | Whether the `openid` scope is required, only clients in aud can introspect, how revocation takes effect |
| Scopes and claims | How each scope changes the token, via the admin API's Evaluate (no login needed) |
| Logout | RP-Initiated Logout, back-channel logout notifications (logout_token), session deletion by an admin |
| Client credentials | Service account tokens and API calls |
| Device authorization grant | Entering the user_code, polling while watching `authorization_pending` / `slow_down` |
| Password grant (deprecated) | Why you should not use it |
| Standard token exchange (RFC 8693) | `scope` adds and `audience` narrows; 12 experiments that succeed or get rejected; a claim diff before and after |
| Microservice chain | SPA → orders-api → inventory-api. A sequence diagram shows forwarding the token failing and exchanging it working. Local validation vs. introspection |
| Delegation (act / may_act) | An AI agent gets a token that explicitly says it acts for the user (preview feature) |
| Token wallet | Every token obtained, decoded |
| JWT / JWKS decoder | Paste a JWT (JWS / JWE) and a JWKS to see the structure, the claims and the keys (kid, kty, alg, use, key size, x5c). Verify the signature with the pasted JWKS or Keycloak's |
| Keycloak events / Sessions / Discovery | Keycloak's event log, user and client sessions, endpoints and signing keys |

## The `playground` realm

Defined in [`keycloak/import/playground-realm.json`](keycloak/import/playground-realm.json).

```mermaid
flowchart LR
  subgraph Keycloak["Keycloak (realm: playground)"]
  end
  spa["spa<br/>public + PKCE"] -- "aud=orders-api" --> orders["orders-api<br/>performs token exchange"]
  orders -- "exchanged token<br/>aud=inventory-api" --> inventory["inventory-api"]
  agentchat["agent-chat<br/>consent required"] -. "may_act" .-> aiagent["ai-agent<br/>delegation actor"]
  aiagent -- "with act claim" --> inventory
  batch["batch-service<br/>client credentials"] --> inventory
  spa & orders & aiagent & batch & agentchat -.- Keycloak
```

| client_id | Type | Role |
| --- | --- | --- |
| `spa` | public | Browser SPA. PKCE (S256) required |
| `web-app` | confidential (`web-app-secret`) | Server-side web app. Receives back-channel logout. Password grant enabled too |
| `cli` | public | Device authorization grant |
| `batch-service` | confidential (`batch-service-secret`) | Service account (client credentials) |
| `orders-api` | confidential (`orders-api-secret`) | Resource server. Standard token exchange ON |
| `inventory-api` | confidential (`inventory-api-secret`) | Downstream resource server |
| `billing-api` | confidential (`billing-api-secret`) | Rejected when requested as an exchange audience |
| `agent-chat` | public | UI that requests the delegation scope `delegation:client:ai-agent`. Consent required |
| `ai-agent` | confidential (`ai-agent-secret`) | Delegation actor. Service account + standard token exchange |
| `playground-backend` | confidential | Service account the playground server uses to call the Admin REST API |

| User | Password | Roles |
| --- | --- | --- |
| alice | alice | staff / order.read / stock.read |
| bob | bob | staff, manager / order.read, order.write / stock.read, stock.write / invoice.read |
| carol | carol | no application roles |

Custom client scopes:

- `orders` — adds `orders-api` to aud and includes orders-api's client roles in the token
- `inventory` — adds `inventory-api` to aud and includes inventory-api's client roles in the token
- `groups` — the `groups` claim

## How it works

```mermaid
flowchart LR
  browser["Browser<br/>(Playground UI)"] -- "/api/send" --> server["playground server<br/>:3000"]
  browser -- "login page / redirects" --> kc["Keycloak<br/>:8080"]
  server -- "http://keycloak:8080<br/>(recorded in the trace)" --> kc
  server --- mock["mock APIs<br/>/mock/orders-api<br/>/mock/inventory-api"]
  mock -- "token exchange / JWKS / introspection" --> kc
  kc -- "back-channel logout" --> server
```

- Token requests and the like from the UI go through the playground server to Keycloak; the server records the request and response in the trace and streams it to the UI over SSE. Browser redirects (authorization requests, logout) really move the browser to Keycloak
- With `KC_HOSTNAME=http://localhost:8080` and `KC_HOSTNAME_BACKCHANNEL_DYNAMIC=true`, tokens keep the browser-visible `iss` `http://localhost:8080/realms/playground` even though the playground container connects to `http://keycloak:8080`
- `orders-api` / `inventory-api` are mocks inside the playground server. They check aud and roles after verifying the signature with the JWKS (or via introspection) and include the results (`checks`) in the response
- Events, sessions, Evaluate, the delegation permission setup and the client setting switches use the `playground-backend` service account to call the Admin REST API. "Reset to realm file" writes back the values from `keycloak/import/playground-realm.json`, which compose mounts into the playground container
- JWT signature verification (in the JWT view and the JWT / JWKS decoder) runs in the browser with WebCrypto. Fetching Keycloak's JWKS for it is recorded in the trace too
- The UI language is passed to the playground server in the `x-playground-lang` header, so trace labels and mock API messages follow it

## Keycloak 26.8 behavior observed in this realm

- Access tokens that call the Admin REST API need the `kc-admin-api` scope. Granting roles to the service account alone gives 401
- "Full scope allowed" on clients is deprecated and logs a WARN every time a client with it enabled requests a token. This realm disables it on every client and relies on role scope mappings and client scopes
- Introspecting an access token returns `active: true` only when the calling client is in the token's `aud` (even the client that obtained the token gets `active: false` if it is not in aud)
- Standard token exchange adds aud and roles with `scope` and narrows with `audience`. Requesting an audience that cannot be added fails with `Requested audience not available`
- A client scope for which the user holds none of the roles is left out of the token (the `inventory` scope does not appear in ai-agent's service account token)
- The delegation scope (`delegation:client:ai-agent`) is silently dropped (WARN in the log) unless the FGAP v2 `delegate` permission is granted
- Keycloak never redirects to an unregistered `redirect_uri`; it stops on its own error page (`Invalid parameter: redirect_uri`). Violations by a client with implicit disabled or PKCE required are returned to the `redirect_uri` with `error=unauthorized_client` / `invalid_request`
- client_credentials with a public client gives `401 unauthorized_client` (`Public client not allowed to retrieve service account`). Token exchange by a client without standard token exchange enabled gives `400 invalid_request` (`Standard token exchange is not enabled for the requested client`)
- Refresh tokens are signed with the realm's HMAC key (HS512), which is not published in the JWKS, so nobody but Keycloak can verify them

## Development

To change the UI or the server while trying things out:

```sh
docker compose up -d keycloak
cd playground
npm install
npm run dev     # Vite (:3000) + playground server (:3001, restarts on file changes)
npm run check   # type check
npm run build:pages  # static simulator in dist-pages/; serve over HTTPS or localhost
```

In development mode Keycloak (in its container) cannot reach the playground, so receiving back-channel logout only works when started with compose.

- `playground/server/` — a server that runs TypeScript directly on Node 24 (its only dependency is `jose`)
- `playground/src/` — the React + Vite + Tailwind UI. Every string is written in both languages as `t('日本語', 'English')` (`src/lib/i18n.ts`)
- `keycloak/import/playground-realm.json` — the realm definition. After changing it, re-import with `docker compose down && docker compose up -d`

## Troubleshooting

- **A port is in use**: stop whatever is using 8080 / 3000 (compose listens on 127.0.0.1 for both)
- **Pulling from Docker Hub fails**: `docker pull public.ecr.aws/docker/library/node:24-alpine && docker tag public.ecr.aws/docker/library/node:24-alpine node:24-alpine`, then `docker compose build`
- **Stuck in the UI**: see "Common pitfalls" above

## License

[MIT](LICENSE)
