# Keycloak Playground

[English](README.md) | 日本語

[ブラウザで全機能を試す](https://reoring.github.io/keycloak-playground/) ・ [DPoP 証明の単体実験](https://reoring.github.io/keycloak-playground/?lab=dpop) ・ [ローカル実行版をダウンロード](https://github.com/reoring/keycloak-playground/releases/latest)

オンライン版は全 19 ページを模擬 Keycloak で動かします。[認可コード + PKCE](https://reoring.github.io/keycloak-playground/#/oidc/auth-code) で `alice` を選び、取得したトークンを [API 連鎖](https://reoring.github.io/keycloak-playground/#/sts/chain) で使ってみてください。リクエスト、ログイン、同意、デバイス承認、HTTP トレースはタブ内で完結し、一時鍵でトークンに署名します。再読み込みで模擬レルム、鍵、セッション、ウォレットが初期化されます。

模擬版が再現するのは、この教材の実験です。コンソールへのリンクは対応する設定やインスペクターを開きます。実際の認証情報は入力しないでください。実際の Keycloak や管理コンソールで試すには、配布版を展開し、展開先で以下のコマンドを実行してください。

Keycloak 26.8 を docker compose で起動し、OIDC / OAuth 2.0 / トークン交換 (STS, RFC 8693) のリクエストを実際に送りながら挙動を確かめるための環境です。

- **Keycloak** (http://localhost:8080) — 管理コンソールで設定を見たり変えたりできる。学習用レルム `playground` を起動時に取り込む
- **Playground UI** (http://localhost:3000) — 各フローを 1 ステップずつ実行する画面。送る前のリクエストを確認・編集でき、playground・API・Keycloak の間の HTTP のやりとりがすべて右側の「HTTP トレース」に流れる。画面は日本語と英語に対応 (右上の「日本語 / English」で切り替え)

![認可コードフロー: トークンリクエストと HTTP トレース](docs/screenshots/auth-code.ja.webp)

> [!WARNING]
> このリポジトリに書かれているパスワードとクライアントシークレット (`admin` / `admin`、`alice` / `alice`、`web-app-secret` など) は、ローカルで学ぶためのダミー値です。Keycloak は開発モード (`start-dev`) で動き、compose は `127.0.0.1` だけで待ち受けます。外部に公開する環境ではこの構成を使わないでください。

## 起動

```sh
docker compose up -d --build
```

Keycloak の起動に 20 秒ほどかかります。playground は Keycloak のヘルスチェックが通ってから起動します。

| URL | 用途 | ログイン |
| --- | --- | --- |
| http://localhost:3000 | Playground UI | — |
| http://localhost:8080/admin/master/console/#/playground | Keycloak 管理コンソール | `admin` / `admin` |
| http://localhost:8080/realms/playground/account | アカウントコンソール (エンドユーザー) | `alice` / `alice` など |

同じ情報は Playground のトップページ (「接続情報」) にも出ています。Playground の途中で出てくる Keycloak のログイン画面には、`alice` / `alice`・`bob` / `bob`・`carol` / `carol` のどれかを入力します (ユーザー名とパスワードが同じ)。

停止とリセット:

```sh
docker compose down      # コンテナごと消す。次の up でレルムが初期状態に戻る
docker compose stop      # 状態を残したまま止める
docker compose logs -f keycloak   # Keycloak のログ (委任スコープが落とされた理由などが WARN で出る)
```

Keycloak は開発モード (`start-dev`) でコンテナ内の H2 を使うので、`down` するとレルムの変更・セッション・イベントはすべて消えます。

## 画面

| トップページ (接続情報) | クライアントの設定と挙動 |
| --- | --- |
| ![トップページ](docs/screenshots/home.ja.webp) | ![クライアント](docs/screenshots/clients.ja.webp) |
| **トークン交換の前後比較** | **マイクロサービス連鎖のシーケンス図** |
| ![標準トークン交換](docs/screenshots/exchange.ja.webp) | ![マイクロサービス連鎖](docs/screenshots/chain.ja.webp) |
| **JWT の署名検証を 1 ステップずつ** | **認可コードフロー + PKCE** |
| ![JWT / JWKS デコーダー](docs/screenshots/jwt-tool.ja.webp) | ![認可コードフロー](docs/screenshots/auth-code.ja.webp) |

## 使い方 (基本操作)

### 画面の見かた

- **左のメニュー**: 試したいフローを選ぶ
- **中央のページ**: ① ② ③ … のステップを**上から順に**進める。前のステップの結果 (トークンなど) が次のステップの入力になる
- **右の HTTP トレース**: playground・API・Keycloak の間で実際に流れた HTTP。行をクリックするとリクエスト / レスポンスの中身が開く。上部バーの「HTTP トレース」で開閉できる
- **上部のバー**: Keycloak の稼働状態、管理コンソール / アカウントコンソールへのリンク、ウォレット (取得したトークンの数)、言語の切り替え (日本語 / English)

### Keycloak へのログイン

ページの「Keycloak でログインする →」「🔑 spa でログイン」などのボタンを押すと、ブラウザが Keycloak (http://localhost:8080) のログイン画面に移ります。

| ユーザー名 | パスワード | 特徴 |
| --- | --- | --- |
| alice | alice | 注文と在庫を参照できる普通のユーザー |
| bob | bob | 注文の作成・在庫の更新もできる |
| carol | carol | アプリのロールなし (API を呼ぶと 403 になる) |

- ユーザー名とパスワードを入力してサインインします。1Password などのパスワードマネージャーの候補は無視して手入力して構いません
- ログインすると playground の元のページに自動で戻り、次のステップが表示されます
- 一度ログインすると Keycloak の SSO セッションが残るため、次からはログイン画面が出ずにすぐ戻ってきます (正常な動きです)。別のユーザーで試すときは、認可コードフロー画面の prompt で `login` を選ぶか、ログアウト画面でログアウトします
- 委任 (agent-chat) とデバイスフローでは、ログインのあとに同意画面が出るので「Yes / はい」を押します
- 認可リクエストに `ui_locales` を付けているので、ログイン画面は Playground で選んだ言語で表示されます

### はじめての 10 分

1. **認可コードフロー + PKCE** (左メニュー)
   1. ステップ 1 で `spa` を選ぶ (scope は `openid` と `orders` が選ばれた状態)
   2. ステップ 3 の「Keycloak でログインする →」を押し、`alice` / `alice` でログインする
   3. 戻ってくると、ステップ 4 に Keycloak から届いた `code` と `state` が表示される
   4. ステップ 5 の「トークンを取得 ▶」を押す
   5. ステップ 6 で ID トークンとアクセストークンをタブで切り替え、`aud` / `azp` / `scope` の違いを見る
2. **標準トークン交換 (RFC 8693)**
   1. 「実験を選ぶ」で「✅ 基本: inventory-api 向けに交換」を選ぶ
   2. ステップ 1 の subject_token に、さっき取ったアクセストークンが自動で入る (入っていなければ「🔑 spa でログイン」を押す)
   3. ステップ 3 の「交換する ▶」を押す
   4. ステップ 4 で交換前後を比べる (`azp` が spa → orders-api、`aud` が orders-api → inventory-api に変わる)
   5. ❌ の付いた実験を順に選んで「交換する ▶」を押し、どんなエラーになるか、なぜかを読む
3. **マイクロサービス連鎖**: 「交換する」と「そのまま転送」を切り替えて GET /orders を送り、シーケンス図で違いを見る
4. **Keycloak イベント / セッション**: いまの操作が Keycloak 側でどう記録されたか (LOGIN、CODE_TO_TOKEN、TOKEN_EXCHANGE、クライアントセッション) を見る

### DPoP でトークンを鍵に結び付ける

[DPoP (鍵に結び付ける)](http://localhost:3000/oauth/dpop) を開き、`alice` / `alice` でログインします。「トークンを取得」で、ブラウザで署名した ES256 の証明を添えて PKCE の認可コードを交換します。公開鍵の指紋と `cnf.jkt` を比べ、正しい証明と別の鍵の証明で Keycloak の UserInfo を呼んでみてください。証明を開くと `htm`、`htu`、`iat`、`jti`、`ath` を確認できます。

ここで nonce を要求するのは Keycloak ではなく playground の **orders-api** です。「注文を取得」で `401 use_dpop_nonce` の `DPoP-Nonce` を確認し、60 秒以内に「nonce 付きで再送」を押します。2 回目の証明では `jti` も変わります。API は証明とアクセストークンに加え、`order.read` を確認します。nonce と使用済み ID はこのサーバーのメモリにだけ保持します。

最後に別の鍵と元の鍵でトークンの更新を試します。ウォレットに残るのは確認用のトークンだけです。取り出し不可の秘密鍵はこのページを離れると失われるため、再読み込み後は再度ログインしてください。レルムの設定変更は不要です。Compose では Keycloak 用の `htu` に、トレースに表示される中継先 `keycloak:8080` が入ります。

![DPoP 証明と鍵の照合](docs/screenshots/dpop.ja.webp)

参考：[一創「DPoPとは？RFC 9449の証明JWTの作り方と検証手順をPythonで実装」](https://www.issoh.co.jp/tech/details/21131/)・[RFC 9449](https://www.rfc-editor.org/rfc/rfc9449.html)

### 操作のコツ

- トークンが必要なステップでは、ウォレットにあるトークンが自動で選ばれます。合うトークンがなければログインボタンが表示されます
- 送る前にパラメータを編集できます。チェックを外した行は送られず、「+ パラメータを追加」で行を足せます。わざと壊して送れば、エラーの出方を確かめられます
- 「実際に送る HTTP リクエスト」を開くと、送信される生の HTTP が見られます
- 緑の「JWT をデコード」ボタンや「中身を見る」で JWT をデコードできます (クレームごとの説明つき)。「署名を検証する」を押すと、JWKS から鍵を選ぶところから WebCrypto で検証するまでを、実際の値つきで 1 ステップずつ表示します。「ペイロードを改ざんして検証する」で、1 文字変えただけで検証に失敗することも確かめられます
- 手元の JWT や JWKS は「JWT / JWKS デコーダー」に貼り付けて調べられます。デコードと検証はブラウザの中だけで行います
- アクセストークンの寿命は 5 分です。期限が切れたら同じボタンでログインし直してください (SSO セッションが残っていればログイン画面は出ません)
- 取得したトークンはブラウザの localStorage (ウォレット) に、HTTP トレースは playground サーバーのメモリに残ります。「トークンウォレット」画面の「全部削除」と、トレースの「クリア」で消せます

### よくあるつまずき

| 症状 | 原因と対処 |
| --- | --- |
| トークン交換で `400 Invalid token` | subject_token が空か期限切れ。ステップ 1 でトークンを用意する (ログインボタン → `alice` / `alice`) |
| API の呼び出しで `401` (`Token expired`) | アクセストークンの期限切れ (5 分)。ログインし直す |
| ログイン画面が出ずにすぐ戻ってくる | Keycloak の SSO セッションが残っている (正常)。別のユーザーにするなら prompt=login かログアウト |
| 「state に対応する認可リクエストが見つかりません」 | ログインを始めたタブと別のタブで戻った、または戻るボタンで同じレスポンスを再送した。ログインからやり直す |
| 「クライアント」画面でオレンジのセルがある | 設定をレルム定義から変えたまま。「レルム定義の値に戻す」で戻す |
| 何かおかしくなった | `docker compose down && docker compose up -d` でレルムごと初期状態に戻す。ブラウザ側はトークンウォレットの「全部削除」 |

## メニュー

| メニュー | 試せること |
| --- | --- |
| この playground について | 接続情報 (各画面の URL とログイン)、ユーザー・クライアントの一覧、おすすめの順番 |
| クライアント (Client) | クライアントとは何か (public / confidential、クライアント認証、許可するフロー、redirect URI、PKCE、同意、クライアントスコープ)。全クライアントの設定を一覧し、Admin REST API で設定を切り替えて、許可されていないグラントや未登録の redirect_uri がどう拒否されるかを実際のリクエストで確かめる |
| 認可コードフロー + PKCE | state / nonce / code_verifier の生成、認可リクエストの編集、PAR、認可レスポンスの検証、コード→トークン交換、コードの再利用や verifier 改ざんで失敗させる |
| DPoP (鍵に結び付ける) | ES256 の証明、`cnf.jkt`、UserInfo、注文 API の nonce 要求、鍵に結び付いたリフレッシュ |
| リフレッシュトークン | 新しいトークンの取得、Revoke Refresh Token をオンにしたときの再利用検知、オフライントークン |
| UserInfo / イントロスペクション / 失効 | `openid` スコープの要否、イントロスペクションできるのは aud に含まれるクライアントだけ、失効の効き方 |
| スコープとクレーム | 管理 API の Evaluate でスコープごとにトークンの中身がどう変わるか (ログイン不要) |
| ログアウト | RP-Initiated Logout、バックチャネルログアウト通知 (logout_token)、管理者によるセッション削除 |
| クライアントクレデンシャル | サービスアカウントのトークン、API 呼び出し |
| デバイス認可グラント | user_code の入力、`authorization_pending` / `slow_down` を見ながらのポーリング |
| パスワードグラント (非推奨) | なぜ使うべきでないか |
| 標準トークン交換 (RFC 8693) | `scope` は足す・`audience` は絞る、成功・拒否あわせて 12 通りの実験、交換前後のクレーム差分 |
| マイクロサービス連鎖 | SPA → orders-api → inventory-api。トークンを転送すると失敗し、交換すると通る様子をシーケンス図で見る。ローカル検証とイントロスペクションの違い |
| 委任 (act / may_act) | AI エージェントがユーザーの代理であることを明示したトークンを得る (プレビュー機能) |
| トークンウォレット | 取得したトークンの一覧とデコード |
| JWT / JWKS デコーダー | JWT (JWS / JWE) と JWKS を貼り付けて構造・クレーム・鍵 (kid, kty, alg, use, 鍵長, x5c) を見る。貼り付けた JWKS か Keycloak の JWKS で署名を検証する |
| Keycloak イベント / セッション / Discovery | Keycloak のイベントログ、ユーザーセッションとクライアントセッション、エンドポイントと署名鍵 |

## レルム `playground` の中身

定義は [`keycloak/import/playground-realm.json`](keycloak/import/playground-realm.json)。

```mermaid
flowchart LR
  subgraph Keycloak["Keycloak (realm: playground)"]
  end
  spa["spa<br/>public + PKCE"] -- "aud=orders-api" --> orders["orders-api<br/>トークン交換する側"]
  orders -- "交換したトークン<br/>aud=inventory-api" --> inventory["inventory-api"]
  agentchat["agent-chat<br/>同意必須"] -. "may_act" .-> aiagent["ai-agent<br/>委任のアクター"]
  aiagent -- "act クレーム付き" --> inventory
  batch["batch-service<br/>client credentials"] --> inventory
  spa & orders & aiagent & batch & agentchat -.- Keycloak
```

| client_id | 種類 | 役割 |
| --- | --- | --- |
| `spa` | public | ブラウザの SPA。PKCE (S256) 必須 |
| `web-app` | confidential (`web-app-secret`) | サーバーサイド Web アプリ。バックチャネルログアウトを受け取る。パスワードグラントも有効 |
| `cli` | public | デバイス認可グラント |
| `batch-service` | confidential (`batch-service-secret`) | サービスアカウント (client credentials) |
| `orders-api` | confidential (`orders-api-secret`) | リソースサーバー。標準トークン交換 ON |
| `inventory-api` | confidential (`inventory-api-secret`) | 下流のリソースサーバー |
| `billing-api` | confidential (`billing-api-secret`) | 交換の audience に指定しても拒否される相手 |
| `agent-chat` | public | 委任スコープ `delegation:client:ai-agent` を要求する画面。同意必須 |
| `ai-agent` | confidential (`ai-agent-secret`) | 委任のアクター。サービスアカウント + 標準トークン交換 |
| `playground-backend` | confidential | playground サーバーが Admin REST API を呼ぶためのサービスアカウント |

| ユーザー | パスワード | ロール |
| --- | --- | --- |
| alice | alice | staff / order.read / stock.read |
| bob | bob | staff, manager / order.read, order.write / stock.read, stock.write / invoice.read |
| carol | carol | アプリのロールなし |

独自のクライアントスコープ:

- `orders` — aud に `orders-api` を追加し、orders-api のクライアントロールをトークンに含める
- `inventory` — aud に `inventory-api` を追加し、inventory-api のクライアントロールをトークンに含める
- `groups` — `groups` クレーム

## しくみ

```mermaid
flowchart LR
  browser["ブラウザ<br/>(Playground UI)"] -- "/api/send" --> server["playground サーバー<br/>:3000"]
  browser -- "ログイン画面 / リダイレクト" --> kc["Keycloak<br/>:8080"]
  server -- "http://keycloak:8080<br/>(トレースに記録)" --> kc
  server --- mock["mock API<br/>/mock/orders-api<br/>/mock/inventory-api"]
  mock -- "トークン交換 / JWKS / イントロスペクション" --> kc
  kc -- "バックチャネルログアウト" --> server
```

- UI からのトークンリクエストなどは playground サーバーを経由して Keycloak に送り、リクエストとレスポンスをトレースに記録して SSE で画面に流します。ブラウザのリダイレクト (認可リクエスト・ログアウト) は実際にブラウザが Keycloak へ移動します
- `KC_HOSTNAME=http://localhost:8080` と `KC_HOSTNAME_BACKCHANNEL_DYNAMIC=true` により、playground コンテナが `http://keycloak:8080` に接続しても、トークンの `iss` はブラウザから見える `http://localhost:8080/realms/playground` のままです
- `orders-api` / `inventory-api` は playground サーバー内の mock です。JWKS による署名検証 (またはイントロスペクション) で aud とロールを確認し、検証結果 (`checks`) をレスポンスに含めます
- イベント・セッション・Evaluate・委任の権限設定・クライアント設定の切り替えは、`playground-backend` のサービスアカウントで Admin REST API を呼んでいます。「レルム定義の値に戻す」は、compose で playground コンテナにマウントした `keycloak/import/playground-realm.json` の値を書き戻します
- JWT の署名検証 (JWT ビューと JWT / JWKS デコーダー) はブラウザの WebCrypto で行います。Keycloak の JWKS を使う場合も、取得はトレースに記録されます
- 画面の言語は `x-playground-lang` ヘッダーで playground サーバーにも伝わり、トレースのラベルや mock API のメッセージもその言語になります

## Keycloak 26.8 で確認した挙動 (このレルムで実測)

- Admin REST API を呼ぶアクセストークンには `kc-admin-api` スコープが必要。サービスアカウントにロールを付けるだけでは 401 になる
- クライアントの「Full scope allowed」は非推奨になり、有効なクライアントがトークンを要求するたびに WARN が出る。このレルムでは全クライアントで無効にし、ロールスコープとクライアントスコープで制御している
- アクセストークンのイントロスペクションが `active: true` になるのは、呼び出したクライアントがトークンの `aud` に含まれるときだけ (トークンを取得したクライアント自身でも、aud になければ `active: false`)
- 標準トークン交換は `scope` で aud とロールを足し、`audience` で絞る。足せないものを audience に指定すると `Requested audience not available`
- ユーザーがどのロールも持っていないクライアントスコープはトークンから外れる (ai-agent のサービスアカウントのトークンに `inventory` スコープが入らない)
- 委任スコープ (`delegation:client:ai-agent`) は、FGAP v2 の `delegate` 権限がないとエラーにならず黙って外れる (ログに WARN)
- 登録されていない `redirect_uri` には決してリダイレクトせず、Keycloak のエラーページ (`Invalid parameter: redirect_uri`) で止まる。implicit が無効なクライアントや PKCE 必須のクライアントの違反は、`redirect_uri` に `error=unauthorized_client` / `invalid_request` を付けて返す
- public クライアントで client_credentials を使うと `401 unauthorized_client` (`Public client not allowed to retrieve service account`)。標準トークン交換が無効なクライアントが交換すると `400 invalid_request` (`Standard token exchange is not enabled for the requested client`)
- リフレッシュトークンはレルムの HMAC 鍵 (HS512) で署名され、その鍵は JWKS に公開されない (Keycloak 以外は検証できない)

## 開発

UI やサーバーのコードを変えながら試す場合:

```sh
docker compose up -d keycloak
cd playground
npm install
npm run dev     # Vite (:3000) + playground サーバー (:3001, ファイル変更で再起動)
npm run check   # 型チェック
npm run build:pages  # dist-pages/ に模擬版を出力。HTTPS または localhost で配信
```

開発モードでは Keycloak (コンテナ) から playground に届かないため、バックチャネルログアウトの受信だけは compose で起動したときしか見えません。

- `playground/server/` — Node 24 で TypeScript をそのまま実行するサーバー (依存は `jose` のみ)
- `playground/src/` — React + Vite + Tailwind の画面。文言は `t('日本語', 'English')` で両方の言語を並べて書く (`src/lib/i18n.ts`)
- `keycloak/import/playground-realm.json` — レルム定義。変更したら `docker compose down && docker compose up -d` で取り込み直し

## うまく動かないとき

- **ポートが使われている**: 8080 / 3000 を使っている他のプロセスを止める (compose はどちらも 127.0.0.1 だけで待ち受けます)
- **Docker Hub からの pull が失敗する**: `docker pull public.ecr.aws/docker/library/node:24-alpine && docker tag public.ecr.aws/docker/library/node:24-alpine node:24-alpine` で手元にタグを作ってから `docker compose build`
- **画面の操作でつまずいたとき**: 上の「よくあるつまずき」を参照

## ライセンス

[MIT](LICENSE)
