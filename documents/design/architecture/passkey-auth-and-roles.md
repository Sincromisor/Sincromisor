# Passkey認証とユーザー・ロール管理の統合設計

## 要約

- 標準 WebAuthn ライブラリ（Go `github.com/go-webauthn/webauthn`＋ブラウザー `@simplewebauthn/browser`）を `sincro-rtc` へ統合し、外部 IdP や追加コンテナを増やさずにローカル／オンプレミス完結の Passkey 認証とユーザー・ロール管理を実現する現行設計を定める。
- 既定値 `SINCRO_AUTH_MODE=disabled` では従来の無認証ローカル起動（`docker compose up` → `local-default`）を完全維持し、`passkey` モード有効時のみ `HttpOnly` サーバー側セッションと `admin` / `member` / `guest` 認可を有効化する。
- フロントエンドの自己申告を信用せず、`sincro-rtc` が認証済みセッションから確定した不変 `user_id` と `role` を `text-processor` 経由で `agent-server` へ伝播し、管理操作も `sincro-rtc` の認可中継で保護する。
- 本書は [ADR-261228 Passkey認証とユーザー・ロール管理の統合方式](../decisions/ADR-261228-passkey-auth-and-role-management.md) に基づく実装済みの統合設計である。

## 対象範囲

- **対象**:
    - 認証サーバーの配置、採用ライブラリ・ライセンス、セッション管理、保存領域、HTTPS / Origin / RP ID 要件
    - `admin` / `member` / `guest` の権限モデル、初回管理者ブートストラップ、招待・端末復旧フロー
    - フロントエンド → `sincro-rtc` → `text-processor` → `agent-server` の認証済み識別子伝播と契約変更箇所の特定
    - 認証画面（`/auth/`）と管理者向け Web UI（`/admin/`：メンバー管理・家族記憶メンテナンス）の配置方針
    - 段階的な後続実装タスク分割
- **非対象**:
    - Passkey 認証・管理画面の本番コード実装
    - 外部 OIDC / SAML IdP 連携、パスワード認証、多台数 `sincro-rtc` 冗長化

## 全体アーキテクチャと採用ライブラリ

`sincro-rtc` は単一ホスト（`Caddy` 背後の 8001 番）および分散配置（`COMPOSE_PROFILES=rtc` の 8001 番）の双方でブラウザーから到達する唯一のバックエンド入口である。ここに WebAuthn 認証・セッション検証・管理者プロキシを集約することで、`agent-server` の `127.0.0.1:4111` 非公開原則と `sincro` / `translate` 単独起動の両方を維持する。

```mermaid
flowchart LR
    B["ブラウザー (/simple-vrm/, /auth/, /admin/)"] -->|"HTTPS + Cookie sincro_session"| C["Caddy (:8086) / HTTPS終端"]
    C -->|"/api/v1/RTCSignalingServer/*, /api/v1/auth/*, /api/v1/admin/*"| RTC["sincro-rtc (Go + go-webauthn)"]
    RTC <-->|"ユーザー・Passkey・セッション・招待"| AUTHDB[("SQLite auth.db (sincro-auth-data)")]
    RTC -->|"MessagePack (speaker_id/name + speaker_role)"| TP["text-processor"]
    TP -->|"POST /api/agents/sincromisor-family/stream + X-Sincro-Speaker-*"| AS["agent-server (:4111 内部のみ)"]
    RTC -->|"admin検証後 Bearer + X-Sincro-Admin-User-Id 中継"| AS
    AS <-->|"4層記憶 + family_members"| MEMDB[("LibSQL mastra.db (agent-data)")]
```

### 標準 WebAuthn ライブラリと依存方針

外部仕様および標準ライブラリの確認基準日は 2026-12-28 とする。本プロジェクトでは WebAuthn Level 2/3 の基本認証（登録・ログイン・resident/discoverable key・User Verification）を採用範囲とする。

| 層            | 採用パッケージ / 仕様                                                         | ライセンス    | 選定理由                                                                             |
| ------------- | ----------------------------------------------------------------------------- | ------------- | ------------------------------------------------------------------------------------ |
| サーバー (Go) | `github.com/go-webauthn/webauthn`                                             | BSD-3-Clause  | Go におけるデファクト標準。Attestation / Assertion / Backup Flag / Origin 検証を網羅 |
| 永続化 (Go)   | `modernc.org/sqlite`                                                          | BSD-3-Clause  | CGO 不要の純 Go SQLite。既存の `sincro-rtc` 静的ビルド・コンテナ構成を崩さない       |
| フロント (TS) | `@simplewebauthn/browser`                                                     | MIT           | Desktop Chrome / OBS CEF に加え、LAN 利用の iOS Safari / Android Chrome の差分を吸収 |
| 規格          | W3C WebAuthn Level 2 / 3（[W3C WebAuthn](https://www.w3.org/TR/webauthn-3/)） | W3C 勧告/草案 | パスワードレスかつフィッシング耐性のあるオリジン束縛認証を外部クラウド非依存で実現可 |

## 保存領域とセッション方式

### 保存領域（`sincro-auth-data`）

- 名前付き Docker ボリューム `sincro-auth-data` を `sincro-rtc` の `/var/lib/sincromisor/auth`（UID 1001、権限 `700`）へマウントし、`auth.db`（SQLite WAL モード、権限 `600`）を保存する。`SINCRO_AUTH_MODE=disabled` 時は DB 初期化を省略または未使用のまま起動できる。
- `auth_users` が認証・ロールの正本であり、`agent-server` の `family_members` とは不変の `user_id`（ULID 形式、`^[A-Za-z0-9:_-]{1,64}$` 準拠）で紐付ける。

| テーブル        | 主なカラム                                                                                                                                                                      | 責務                                                       |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `auth_users`    | `user_id`（PK）、`display_name`、`role`（`admin`/`member`/`guest`）、`disabled_at`、`created_at`、`updated_at`                                                                  | ユーザー本体とロールの正本。削除ではなく無効化で履歴保全   |
| `auth_passkeys` | `credential_id`（PK）、`user_id`（FK）、`public_key`、`sign_count`、`transports`、`aaguid`、`backup_eligible`、`backup_state`、`label`、`created_at`、`last_used_at`            | 1 ユーザー複数端末の Passkey 資格情報                      |
| `auth_sessions` | `session_id_hash`（PK、SHA-256）、`user_id`（FK）、`expires_at`、`idle_expires_at`、`revoked_at`、`created_at`                                                                  | サーバー側セッション管理。生セッション ID は DB へ残さない |
| `auth_invites`  | `token_hash`（PK、SHA-256）、`kind`（`bootstrap`/`invite`/`recovery`）、`target_user_id`、`role`、`display_name_hint`、`created_by`、`expires_at`、`consumed_at`、`consumed_by` | 初回管理者・家族招待・端末復旧のワンタイムトークン管理     |

- WebAuthn 登録・認証チャレンジ（TTL 5 分、上限 1024 件、ワンタイム消費）は `sincro-rtc` プロセス内の有界 TTL ストアで管理し、終了時に回収する。

### セッション Cookie と CSRF 防御

- サインイン成功時に 32 バイト暗号学的乱数の不透明トークンを発行し、`Set-Cookie: sincro_session=<token>; HttpOnly; SameSite=Lax; Path=/`（`SINCRO_AUTH_ORIGINS` が `https://` の場合は `Secure` 必須）で返す。
- セッション有効期限は絶対期限 30 日・アイドル期限 7 日（定数固定。稼働中は 1 時間間隔で期限切れセッションを定期削除）とし、権限変更・アカウント無効化・管理者による Passkey 失効時は対象 `user_id` の全セッションを一括失効する。本人による Passkey 削除時は現在セッション以外のアクティブセッションを一括失効する。
- 状態変更 API（`/api/v1/auth/*`、`/api/v1/admin/*`、`/api/v1/RTCSignalingServer/offer`・`candidate`）では、既存 `/diagnostics` と同様に `Origin` と `SINCRO_AUTH_ORIGINS` の完全一致、`Sec-Fetch-Site: same-origin`（ヘッダー存在時）、および `Content-Type: application/json` を検証して CSRF を防ぐ。

## HTTPS / Origin・RP ID 要件とローカル／LAN 制約

WebAuthn のセキュリティ境界は [サーバー1台を別端末・WSL2から使う](../../guides/remote-access.md) の HTTPS 前提と整合させる。

| 利用形態             | URL / Origin 例                                 | `SINCRO_AUTH_RP_ID`   | 可否と条件                                                                                     |
| -------------------- | ----------------------------------------------- | --------------------- | ---------------------------------------------------------------------------------------------- |
| 認証無効（既定）     | `http://localhost:8086`                         | 不要                  | `SINCRO_AUTH_MODE=disabled`。既定の `docker compose up` で即利用可能                           |
| ローカル開発・試用   | `http://localhost:8086`                         | `localhost`           | WebAuthn 仕様上 `localhost` のみ HTTP でも Secure Context として動作。`Secure` Cookie は除外可 |
| 家庭内 LAN（別端末） | `https://sincro.home.arpa` / `*.local`          | `sincro.home.arpa` 等 | **名前解決可能なホスト名＋信頼済み HTTPS 終端が必須**。端末へプライベート CA の信頼導入が必要  |
| IP アドレス直接指定  | `http://127.0.0.1:8086` / `https://192.168.x.x` | **使用不可**          | WebAuthn 仕様上 IP リテラルは RP ID に不可。起動時設定検証で明示拒否する                       |

- `SINCRO_AUTH_MODE=passkey` 起動時は、`SINCRO_AUTH_RP_ID` と `SINCRO_AUTH_ORIGINS` を必須とする。IP リテラル、`localhost` 以外の `http://`、または RP ID と Origin ホストの不一致を検出した場合は起動を拒否する。
- `Caddy` 背後に外部 HTTPS 終端を置く場合、`SINCRO_AUTH_ORIGINS` に `https://` が含まれるか `X-Forwarded-Proto: https` が付与されているとセッション Cookie へ `Secure` 属性を付与する（`Secure` 側へ倒れる安全設計であり、`localhost` HTTP 単独構成のみ `Secure` を省略する）。

## ユーザー・ロールモデルとライフサイクル

### ロール別権限マトリクス

| 操作 / 機能                                         | `admin`    | `member`    | `guest`      | 未認証（`passkey` 時） |
| --------------------------------------------------- | ---------- | ----------- | ------------ | ---------------------- |
| 会話（`chat` / `sincro` / `translate`）             | 可         | 可          | 可（制限可） | 不可（401）            |
| 診断モード（`echo` / `playback`）                   | 可         | 不可（403） | 不可（403）  | 不可（401）            |
| 家族記憶の参照（プロンプト注入）                    | 共有＋自分 | 共有＋自分  | 共有のみ     | 不可                   |
| 家族記憶の更新（`family_consolidation_queue` 記録） | 可         | 可          | **不可**     | 不可                   |
| 自分の表示名・自分の Passkey 管理                   | 可         | 可          | 可           | 不可（401）            |
| メンバー招待・ロール変更・無効化・他者 Passkey 失効 | 可         | 不可（403） | 不可（403）  | 不可（401）            |
| 家族記憶メンテナンス API・管理画面（`/admin/`）     | 可         | 不可（403） | 不可（403）  | 不可（401）            |
| ブラウザー診断送信（`POST .../diagnostics`）        | 可         | 可          | 可           | 可（個人識別子なし）   |

- **ロックアウト防止不変条件**: アクティブな `admin` が 1 人しかいない場合、その管理者の降格・無効化を HTTP 409 で拒否する。また、各ユーザーの最後の有効 Passkey の自己削除も HTTP 409 で拒否する。

### 初回管理者登録・招待・端末復旧フロー

1. **初回管理者ブートストラップ**:
    - `SINCRO_AUTH_MODE=passkey` でアクティブな `admin` が 0 件の状態では、管理者がホスト側で `docker compose exec sincro-rtc sincro-rtc auth create-bootstrap` を実行し、15 分有効のワンタイムトークンを標準出力へ払い出す（構造化ログへ生トークンを書かない）。
    - 管理者がブラウザーで `/auth/#bootstrap=<token>`（フラグメント渡しでアクセスログ露出を回避）を開き、表示名入力と Passkey 登録を完了した瞬間に初回 `admin` を作成し、ブートストラップ機能を恒久無効化する。
2. **家族メンバー招待**:
    - 管理者が `/admin/` からロール（`member` / `guest`）と任意の表示名・続柄ヒントを指定して招待を作成（有効期限 既定 24 時間、1 回限り）。
    - 招待 URL（`/auth/#invite=<token>`）またはワンタイムコードを家族へ共有し、家族が自分の端末で Passkey を登録すると `auth_users` と `auth_passkeys` が原子的に作成される。`family` バックエンド利用時は管理者が続柄や呼び方を `/admin/` のメンバー一覧から調整でき、`agent-server` の `PUT /api/sincro/family-memory/members/:userId` へ同期する。
3. **端末紛失時の復旧**:
    - 一般メンバーの端末紛失時は、管理者が `/admin/` から既存 `user_id` に紐づく `recovery` 招待を発行し、新端末で Passkey を追加登録したうえで紛失端末の Passkey を失効させる。不変の `user_id` が維持されるため長期記憶との紐付けは切れない。
    - 唯一の管理者が端末を紛失した場合は、ホスト側 CLI `docker compose exec sincro-rtc sincro-rtc auth list-users` で自分の `user_id` を確認し、`sincro-rtc auth create-recovery --user-id <user_id>` で復旧トークンを発行する（紛失端末のセッション遮断には `sincro-rtc auth revoke-sessions --user-id <user_id>` を併用する）。

## 認証済み `user_id` / `role` の伝播と契約変更点

### 検証境界（自己申告を信用しない設計）

- ブラウザーは `user_id`・`role`・`speaker_id` を Offer・Candidate・DataChannel で送信しない。送信された場合は未知フィールドとして HTTP 400 で拒否する。
- `sincro-rtc` は初回 Offer 受理時に `sincro_session` Cookie を検証し、確定した `(user_id, display_name, role)` を RTC セッション構造体へ固定する。更新 Offer・Candidate では、要求 Cookie の `user_id` と既存 `session_id` の所有 `user_id` の一致を検証し、不一致は HTTP 403 とする。
- `sincro-rtc` → `text-processor` → `agent-server` は内部ネットワーク（管理ネットワーク／Docker 内部網）に閉じ、各サービスは前段が検証した識別子のみを受け取る。`agent-server` はすでに `X-Sincro-Speaker-Id` / `X-Sincro-Speaker-Name` / `X-Sincro-Speaker-Role` の厳格検証と `guest` 書き込み抑止を備えている（[AgentServer](../backend/services/agent-server.md#会話履歴)）。

### 既存契約文書への変更箇所（実装タスクで同時更新）

| 対象文書 / 構成                                                             | 変更内容                                                                                                                                                                                                                                                                                         | 破壊的変更の要否   |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------ |
| [フロントエンドのRTC契約](../contracts/frontend-rtc.md)                     | `config.json` に `authMode`（`"disabled"` / `"passkey"`）を追加。`passkey` 有効時の `/offer`・`/candidate` に未認証 `401`・権限不足/所有者不一致 `403` を追加（フロント再試行対象外・`/auth/` 誘導）                                                                                             | **要（同時更新）** |
| [音声パイプラインのWebSocket契約](../contracts/audio-pipeline-websocket.md) | `TextProcessorRequest` に `speaker_role: string`（固定語彙 `"admin"` / `"member"` / `"guest"`）を追加。`sincro-rtc` は `ChatMessage.speaker_id` / `speaker_name` に認証済み値を設定し、`text-processor` は `family` バックエンドの `X-Sincro-Speaker-Role` へ転送。`VoiceSynthesizer` 契約は不変 | **要（同時更新）** |
| [Caddy設定](../../../configs/Caddyfile)                                     | `/api/v1/auth/*` と `/api/v1/admin/*` を `RTCSignalingServer.service.consul:8001` へリバースプロキシ転送（`agent-server:4111` は引き続き非公開）                                                                                                                                                 | 非破壊（経路追加） |
| [AgentServer](../backend/services/agent-server.md)                          | [adminAuth.ts](../../../sincromisor-server/agent-server/src/mastra/familyMemory/adminAuth.ts) の `authorizeFamilyMemoryAdmin` で、内部 Bearer トークン検証に加えて `X-Sincro-Speaker-Role: admin` と `X-Sincro-Admin-User-Id` の監査ログ相関を有効化                                             | 非破壊（内部拡張） |

### 認証・管理 HTTP エンドポイント概要（`sincro-rtc` 提供）

| メソッドとパス                                          | 認可            | 用途                                                                                                                 |
| ------------------------------------------------------- | --------------- | -------------------------------------------------------------------------------------------------------------------- |
| `GET/PATCH /api/v1/auth/me`                             | 公開 / 認証済み | 認証モード・現在ユーザー情報の取得（GET）、自分の表示名変更（PATCH）                                                 |
| `POST /api/v1/auth/login/options`・`.../verify`         | 公開            | Passkey ログインの WebAuthn Assertion 開始・検証、`sincro_session` 発行（失敗時は 401 統一）                         |
| `POST /api/v1/auth/register/preview`                    | 招待トークン    | トークン非消費で種別・ロール・候補表示名を確認（無効・期限切れは 400）                                               |
| `POST /api/v1/auth/register/options`・`.../verify`      | 招待トークン    | 初回管理者・招待・復旧トークンによる Passkey 登録完了                                                                |
| `POST /api/v1/auth/logout`・`.../logout-all`            | 認証済み        | 現在セッション失効（`logout`）または自分の全セッション一括失効（`logout-all`）と Cookie 削除                         |
| `GET/POST/DELETE /api/v1/auth/passkeys`                 | 認証済み        | 自分の Passkey 一覧・追加登録・削除（最後の 1 本は 409 拒否。削除時は現在セッション以外を失効）                      |
| `GET/PATCH /api/v1/admin/users`・`POST .../invites`     | `admin` のみ    | メンバー一覧・ロール/表示名変更・無効化・招待/復旧発行・Passkey 失効（全セッション失効）・`POST .../revoke-sessions` |
| `GET/POST/PATCH/DELETE /api/v1/admin/family-memory/...` | `admin` のみ    | `agent-server` の `/api/sincro/family-memory/...` への認可付き内部中継                                               |

## 認証無効時（既定ローカル構成）との両立方針

- `SINCRO_AUTH_MODE` の既定値は `disabled` とし、[examples/env/auth-logging.env](../../../examples/env/auth-logging.env) でも変更しない。
- `disabled` 時の振る舞い:
    - 既存の `docker compose up`（`http://localhost:8086/`）はログイン画面を挟まず即座に会話開始できる。
    - `sincro-rtc` は全会話セッションへ固定値 `speaker_id="local-default"`、`speaker_name=""`、`speaker_role="member"` を設定する。
    - `/api/v1/auth/me` は `{ "mode": "disabled", "authenticated": false }` を返し、その他の `/api/v1/auth/*` および `/api/v1/admin/*` は HTTP 404（または 403）でフェイルクローズする。これにより、無認証のブラウザー経由で家族記憶メンテナンス API が露出することを防ぐ。ローカル管理者は引き続き `127.0.0.1:4111` へ `SINCRO_AGENT_ADMIN_TOKEN` でアクセスできる。

## 管理者向け Web UI と認証画面の配置

[フロントエンドのページ構成](../frontend/pages.md) の Vite MPA 構造に従い、会話ページと分離した 2 ページを追加する。

| ページ  | 生成元                       | 公開 URL  | 責務                                                                                   |
| ------- | ---------------------------- | --------- | -------------------------------------------------------------------------------------- |
| `auth`  | `src/pages/auth/index.html`  | `/auth/`  | Passkey サインイン、初回管理者セットアップ、招待・復旧受諾、自分の Passkey 管理        |
| `admin` | `src/pages/admin/index.html` | `/admin/` | タブ構成の管理者コンソール（メンバー・招待・Passkey 管理／家族記憶の検索・編集・削除） |

- `SINCRO_AUTH_MODE=disabled` ではトップページ（`/`）や会話ページ（`/simple-vrm/`）に認証・管理導線を表示しない。
- `SINCRO_AUTH_MODE=passkey` では、未認証時に `/simple-vrm/` から `/auth/` へ誘導し、ログイン後は表示名・ロールとログアウト導線（`admin` のみ `/admin/` リンク）を会話前の軽量ヘッダーへ表示する。OBS ブラウザーソースの自動開始時は管理導線を重ねない。
- 記憶メンテナンス画面は `admin` ロール以外が直接 URL を開いた場合も `/api/v1/admin/*` が HTTP 401/403 を返すため、クライアント側の表示制御に安全性を依存させない。

## 設定と可観測性

### 環境変数（正本: `examples/env/auth-logging.env`・`distributed.env`・`secrets.env`）

`SINCRO_AUTH_DB_PATH` と `SINCRO_AGENT_ADMIN_TOKEN_FILE` は Compose 固定既定値であり、`examples/env/` テンプレートには含めない。

| 環境変数                        | 既定値                              | 消費先       | 役割                                                                  |
| ------------------------------- | ----------------------------------- | ------------ | --------------------------------------------------------------------- |
| `SINCRO_AUTH_MODE`              | `disabled`                          | `sincro-rtc` | `disabled`（既定）または `passkey`                                    |
| `SINCRO_AUTH_RP_ID`             | 空欄（`passkey` 時必須）            | `sincro-rtc` | WebAuthn RP ID（`localhost` または DNS ホスト名。IP 不可）            |
| `SINCRO_AUTH_RP_NAME`           | `Sincromisor`                       | `sincro-rtc` | Passkey 登録プロンプトに表示するサービス名                            |
| `SINCRO_AUTH_ORIGINS`           | 空欄（`passkey` 時必須）            | `sincro-rtc` | 許可する Origin 一覧（カンマ区切り、完全一致検証）                    |
| `SINCRO_AUTH_DB_PATH`           | `/var/lib/sincromisor/auth/auth.db` | `sincro-rtc` | SQLite 保存先パス（`sincro-auth-data` ボリューム内）                  |
| `SINCRO_AUTH_AGENT_SERVER_URL`  | `http://agent-server:4111`          | `sincro-rtc` | 管理者記憶 API 中継先の内部 `agent-server` URL（`family` 利用時）     |
| `SINCRO_AGENT_ADMIN_TOKEN`      | 空欄（未指定時はファイル参照）      | `sincro-rtc` | `agent-server` 管理者 API 中継用の内部 Bearer トークン                |
| `SINCRO_AGENT_ADMIN_TOKEN_FILE` | `/run/sincromisor-auth/token`       | `sincro-rtc` | `SINCRO_AGENT_ADMIN_TOKEN` 未指定時に読み込む共有トークンファイルパス |

### 構造化ログと機密情報保護

- `sincro-rtc` に固定イベント `auth_event`（`action`: `login`/`register`/`logout`/`invite_create`/`role_change`/`passkey_revoke`/`admin_proxy`、`outcome`、`actor_user_id`、`target_user_id`、`status_code`）を追加する。
- セッション Cookie、招待生トークン、WebAuthn チャレンジ・公開鍵生バイト列、`SINCRO_AGENT_ADMIN_TOKEN`、家族記憶本文は一切ログ・エラー応答へ出力しない。

## 実装フェーズ構成（完了済み）

本機能は認証・公開通信契約・複数サービスをまたぐ高リスク変更であるため、以下の 4 段階（詳細 7 タスク）に分割して実装した。各段階とも既定 `SINCRO_AUTH_MODE=disabled` の非回帰を維持している。

| 段階    | 推奨カテゴリ | 仮タイトル案                                                                           | 主な対象範囲と依存                                                                                                                                                                                                                  |
| ------- | ------------ | -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Phase 1 | `sincro-rtc` | `sincro-rtc`にPasskey認証基盤・ユーザー/ロールSQLiteストア・管理APIを実装する          | `sincro-rtc`（`go-webauthn`・`auth.db`・セッション・CLI ブートストラップ・`/api/v1/auth/*`・`/api/v1/admin/users/*`）、`Caddyfile`、Compose、`examples/env/`（`auth-logging.env`・`distributed.env`・`secrets.env`）                |
| Phase 2 | `sincro-rtc` | RTCシグナリング認可とパイプライン認証済み`user_id`/`role`伝播を実装する                | `sincro-rtc`（Offer/Candidate 認可・セッション所有者検証・`config.json` 拡張）、`sincro-models`（`TextProcessorRequest.speaker_role`）・`text-processor`（`X-Sincro-Speaker-Role` 転送）・固定データ・契約文書更新（依存: Phase 1） |
| Phase 3 | `backend`    | `sincro-rtc`管理者プロキシと`agent-server`ロール連動記憶メンテナンスを接続する         | `sincro-rtc`（`/api/v1/admin/family-memory/*` 内部中継・メンバー同期）、`agent-server`（`adminAuth.ts` の `admin` ロール検証＋監査相関）（依存: Phase 1）                                                                           |
| Phase 4 | `frontend`   | フロントエンドにPasskey認証ページ（`/auth/`）と管理者コンソール（`/admin/`）を実装する | `sincromisor-frontend`（`@simplewebauthn/browser`、`/auth/`、`/admin/` メンバー管理＆記憶メンテナンス UI、`simple-vrm` の 401/403 導線）、Playwright E2E（仮想認証器）（依存: Phase 2, Phase 3）                                    |

## 変更時チェックリスト

- 認証 API・Cookie・Offer 認可を変更する場合: [フロントエンドのRTC契約](../contracts/frontend-rtc.md)、[Caddy設定](../../../configs/Caddyfile)、`sincro-rtc`、フロントエンドを同時確認する。
- `speaker_role` 伝播を変更する場合: [音声パイプラインのWebSocket契約](../contracts/audio-pipeline-websocket.md)、`sincro-models`、`sincro-rtc`、`text-processor`、`agent-server`、および互換性固定データを同時確認する。
- 環境変数・ボリュームを追加する場合: [examples/env/auth-logging.env](../../../examples/env/auth-logging.env)・[examples/env/distributed.env](../../../examples/env/distributed.env)・[examples/env/secrets.env](../../../examples/env/secrets.env)、`compose/sincro-rtc.yml`、[Docker Compose](../infrastructure/compose.md)、[保存領域](../infrastructure/storage.md) を同時確認する。

## 参照

- [ADR-261228 Passkey認証とユーザー・ロール管理の統合方式](../decisions/ADR-261228-passkey-auth-and-role-management.md)
- [家族長期記憶と3種のチャットバックエンド](../backend/services/family-memory-and-chat-backends.md)
- [sincro-rtc](../backend/services/sincro-rtc.md)
- [AgentServer](../backend/services/agent-server.md)
- [フロントエンドのページ構成](../frontend/pages.md)
- [フロントエンドのRTC契約](../contracts/frontend-rtc.md)
- [音声パイプラインのWebSocket契約](../contracts/audio-pipeline-websocket.md)
- [サーバー1台を別端末・WSL2から使う](../../guides/remote-access.md)
- [Passkey認証の導入とメンバー招待](../../guides/passkey-setup.md)
- [Passkey認証の復旧と運用](../../guides/passkey-recovery.md)
