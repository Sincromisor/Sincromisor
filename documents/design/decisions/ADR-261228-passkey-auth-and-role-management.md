# ADR-261228 Passkey認証とユーザー・ロール管理の統合方式

## 状態

採用・実装済み。既定のローカル構成は認証無効（`SINCRO_AUTH_MODE=disabled`）を維持しつつ、本 ADR と [Passkey認証とユーザー・ロール管理の統合設計](../architecture/passkey-auth-and-roles.md) に基づく `sincro-rtc` 認証・認可、音声パイプラインの話者ロール伝播、家族記憶管理プロキシ、および `/auth/`・`/admin/` フロントエンド画面を実装済みである。

## 背景

[ADR-261228 3種のチャットバックエンド切替と家族キャラクター長期記憶](ADR-261228-chat-agent-backends-and-family-memory.md) により、複数ユーザーを家族・仲間として扱う `sincromisor-family` と管理者向け記憶メンテナンス HTTP API を `agent-server` へ実装した。

これらを複数人で安全に実運用するには、次の要件を同時に満たす認証・ユーザー・ロール管理が必要になる。

- ブラウザーからの会話要求で話者（不変の `user_id`）とロール（`admin` / `member` / `guest`）を改竄不能に確定し、フロントエンドの自己申告を信用しないこと。
- 家族・仲間がパスワード管理や外部 IdP に依存せず、端末の Passkey（WebAuthn）でローカル／オンプレミス完結にサインインできること。
- 既定の `docker compose up`（`http://localhost:8086/`）で事前設定なしにすぐ試せる最小ローカル体験を壊さないこと。
- `agent-server` の `127.0.0.1:4111` 限定公開および `SINCRO_AGENT_ADMIN_TOKEN` の非公開原則を維持し、公開フロントエンドから直接露出させないこと。
- 単一ホスト構成と分散配置（`COMPOSE_PROFILES=rtc` / `backend`）の双方で一貫して動作すること。

## 決定

- **認証サーバーを `sincro-rtc`（Go）へ統合し、標準 WebAuthn ライブラリを採用する**:
    - サーバー側は Go の標準的 WebAuthn ライブラリ `github.com/go-webauthn/webauthn`（BSD-3-Clause）と、CGO 不要の純 Go SQLite ドライバー `modernc.org/sqlite`（BSD-3-Clause）を採用する。
    - ブラウザー側は `@simplewebauthn/browser`（MIT）を採用し、Desktop Chrome / OBS CEF に加えて LAN 利用時のスマートフォン（iOS Safari / Android Chrome）の WebAuthn 差分を吸収する。
    - 認証・ユーザー・Passkey・招待・セッションの永続状態は、`sincro-rtc` 専用の名前付きボリューム `sincro-auth-data` 内の SQLite（WAL モード）へ保存し、追加コンテナを増やさない。
- **サーバー側セッション＋`HttpOnly` Cookie 方式を採用する**:
    - ブラウザー ⇔ `sincro-rtc` 間は不透明な暗号学的乱数セッション ID を `HttpOnly; SameSite=Lax; Path=/`（HTTPS 時は `Secure`）Cookie `sincro_session` で管理する。
    - ステートレス JWT を避けることで、ログアウト・ロール変更・メンバー無効化・Passkey 失効を即時反映できるようにする。状態変更 API は既存の `Origin` / `Sec-Fetch-Site: same-origin` 検証と JSON `Content-Type` 検証で CSRF を防ぐ。
- **認証済み `user_id` / `role` は `sincro-rtc` で確定し、内部経路でのみ伝播する**:
    - 初回 Offer 受理時に `sincro-rtc` がセッション Cookie から `(user_id, display_name, role)` を解決して RTC セッションへ固定し、更新 Offer・ICE 候補では所有 `user_id` の一致を検証する。
    - `sincro-rtc` → `text-processor` 間では、既存の `ChatMessage.speaker_id` / `speaker_name` へ検証済み値を設定し、`TextProcessorRequest` に `speaker_role`（`"admin"` / `"member"` / `"guest"`）を追加して伝播する。`text-processor` は `family` バックエンド呼び出し時に既存の `X-Sincro-Speaker-Id` / `X-Sincro-Speaker-Name` / `X-Sincro-Speaker-Role` へ転送する。
    - 管理者向け記憶メンテナンス操作は、`sincro-rtc` の `/api/v1/admin/family-memory/*` が `admin` ロールを検証したうえで、内部ネットワーク経由で `agent-server` の `/api/sincro/family-memory/*` へ `Authorization: Bearer <SINCRO_AGENT_ADMIN_TOKEN>` と `X-Sincro-Admin-User-Id` / `X-Sincro-Speaker-Role: admin` を付与して中継する。
- **既定値 `SINCRO_AUTH_MODE=disabled` で最小ローカル起動を維持する**:
    - 明示的に `SINCRO_AUTH_MODE=passkey` を設定しない限り認証画面を出さず、既定ローカルユーザー `local-default`（`role: "member"`）で従来の動作を保つ。
    - `disabled` 時はブラウザー経由の `/api/v1/auth/*` および `/api/v1/admin/*` をフェイルクローズ（HTTP 404/403）とし、無認証のブラウザーから管理 API を呼べないようにする。
- **認証 UI と管理者 UI は独立した Vite MPA ページ（`/auth/`・`/admin/`）へ配置する**:
    - 会話ページ（`/simple-vrm/`）と OBS ブラウザーソースの描画・バンドルサイズへ管理画面の影響を持ち込まず、メンバー管理と家族記憶メンテナンスを `/admin/` に集約する。

## 検討した選択肢

| 選択肢                                                     | 利点                                                                                 | 欠点と判断                                                                                                                                    |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `agent-server`（Node.js + `@simplewebauthn/server`）に配置 | 既存 LibSQL と `family_members` を同一 DB で扱える                                   | `agent-server` は `chat` プロファイル専用かつ `127.0.0.1:4111` 非公開が原則。`sincro`/`translate` 単独起動や分散 RTC ホストで認証が分断される |
| 独立した `auth-server` コンテナを新設                      | 認証コードと DB の分離が明快                                                         | コンテナ・Consul・Caddy 経路が増え、Offer/Candidate ごとに外部認証 RPC が発生する。単一ホスト最小構成に過剰                                   |
| ステートレス JWT（Access/Refresh トークン）                | セッション DB 参照を減らせる                                                         | ロール降格・アカウント停止・Passkey 失効の即時反映が複雑化し、鍵ローテーションと失効リスト管理が増える                                        |
| **`sincro-rtc`（Go + `go-webauthn` + SQLite）へ統合**      | 全構成共通の単一ブラウザー入口で完結し、追加コンテナ不要・RTC 認可がプロセス内で完結 | `sincro-rtc` を複数台へ水平スケールする場合はセッション/DB 共有（Redis 等）が必要だが、家庭・小規模オンプレミス用途に最適                     |

## 影響

- **破壊的変更（実装フェーズで同時更新が必要）**:
    - [フロントエンドのRTC契約](../contracts/frontend-rtc.md): `config.json` への認証状態フィールド追加、および `SINCRO_AUTH_MODE=passkey` 時の `/offer`・`/candidate` に対する HTTP 401/403 契約の追加。
    - [音声パイプラインのWebSocket契約](../contracts/audio-pipeline-websocket.md): `TextProcessorRequest` への `speaker_role` 追加（`sincro-models`・`sincro-rtc`・`text-processor`・互換性固定データの同時更新）。`VoiceSynthesizer` 契約は変更しない。
- **LAN 利用時の前提**: WebAuthn 仕様上、IP アドレス（`127.0.0.1` や LAN IP）は RP ID に使えないため、別端末からの Passkey 利用には [サーバー1台を別端末・WSL2から使う](../../guides/remote-access.md) と同じく名前解決可能なホスト名と信頼済み HTTPS 終端が必要になる。
- **データ同期境界**: 認証の正本（`auth_users`・`auth_passkeys`・`role`）は `sincro-rtc` の `auth.db`、家族記憶の正本（`family_members` 以降の記憶テーブル）は `agent-server` の `mastra.db` とし、不変の `user_id` で結合する。

## 見直し条件

- `sincro-rtc` を複数インスタンスで冗長化・水平スケールする要件が生じた場合、セッション・チャレンジ・ユーザー保存先を単一 SQLite から Redis／共有 DB または独立認証サービスへ分離する構成を見直す。
- 家庭・小規模チームを超えて組織の既存 IdP（OIDC / SAML）連携が必要になった場合、外部 IdP 認証プロバイダーを `sincro-rtc` 認証境界へ追加検討する。
- Passkey 非対応の端末や自動化クライアントから会話 API を利用する明確な要件が生じた場合、ユーザー単位の制限付き API トークン発行方式を別途設計する。

## 参照

- [Passkey認証とユーザー・ロール管理の統合設計](../architecture/passkey-auth-and-roles.md)
- [ADR-261228 3種のチャットバックエンド切替と家族キャラクター長期記憶](ADR-261228-chat-agent-backends-and-family-memory.md)
- [家族長期記憶と3種のチャットバックエンド](../backend/services/family-memory-and-chat-backends.md)
- [フロントエンドのRTC契約](../contracts/frontend-rtc.md)
- [音声パイプラインのWebSocket契約](../contracts/audio-pipeline-websocket.md)
- [サーバー1台を別端末・WSL2から使う](../../guides/remote-access.md)
- 関連タスク: [Passkey認証とユーザー・ロール管理の統合設計](../../../tasks/documentation/task-261228000424-passkey-user-auth-and-role-design/task.md)
