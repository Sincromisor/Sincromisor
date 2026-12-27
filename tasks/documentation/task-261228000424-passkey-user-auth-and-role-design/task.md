# Passkey認証とユーザー・ロール管理の統合設計を作成する

## 背景 / 目的

家族キャラクターを「複数ユーザー×1キャラクター（家族・仲間）」として運用し、管理者ロールのユーザーが記憶メンテナンスやメンバー管理を行えるようにするには、ユーザー認証とロール認可の仕組みが必要になる（根拠: ユーザー要求およびセキュリティ境界の確立）。

本機能はフロントエンド、シグナリング／WebRTC 入口（`sincro-rtc`）、音声パイプライン（`text-processor`）、記憶ストア（`agent-server`）、および管理者 UI（メンバー管理・記憶メンテナンス画面）をまたぐ高リスク変更であるため、実装前に参照する Passkey 認証資産の調査と統合設計を行い、無理のない実装タスクへ分割する。

## 完了条件（受け入れ条件）

- [x] Passkey（WebAuthn）認証とユーザー・ロール管理の全体アーキテクチャ（認証サーバーの配置先、セッション・トークン方式、保存領域、HTTPS/Origin・RP ID の要件、ローカル開発および LAN 利用時の制約）を設計文書および ADR にまとめている。
- [x] ユーザー・ロールモデル（`admin` / `member` / `guest` 等の権限境界、初回管理者登録／家族メンバー招待フロー、記憶メンテナンス API や管理画面の認可ルール）を定義している。
- [x] 認証済み `user_id` と `role` をフロントエンドから `sincro-rtc` → `text-processor` → `agent-server` へ安全に伝播する通信契約（破壊的変更の有無、フロント自己申告を信用しない検証境界）を整理し、[frontend-rtc.md](../../../documents/design/contracts/frontend-rtc.md) および [audio-pipeline-websocket.md](../../../documents/design/contracts/audio-pipeline-websocket.md) への変更箇所を特定している。
- [x] 認証無効／未設定時の最小ローカル構成（既定 `docker compose up` で即座に試せる体験）との両立方針を明文化している。
- [x] 本設計をもとに、後続の実装タスク（認証基盤、パイプライン話者伝播、フロントエンド認証・管理 UI、記憶メンテナンス UI 等）を実装可能な粒度で起票できる状態に整理している。

## 設計判断

- 認証・ユーザー管理の実装自体は家族記憶の初期実装より後回しとする。本タスクは認証着手の起点として、参照する Passkey 認証キットの仕様を確認したうえで実装契約を確定する。
- 既定のローカル起動原則（利用者に複雑な事前準備を求めず `docker compose up` で使い始められること）と Passkey 認証（有効化・初回セットアップ）の関係を明確に設計する。
- 記憶の閲覧・編集・削除を行う管理者向け Web UI の配置先（フロントエンド管理ページまたは専用管理画面）は、本設計でメンバー管理画面と合わせて決定する。

## スコープ境界

- **対象**:
    - 参照する Passkey 認証実装の要件整理（依存ライブラリ、ライセンス、プロトコル、保存領域）
    - 認証・ユーザー・ロール管理の ADR と設計文書の作成
    - [設計索引](../../../documents/design/index.md) および関連設計文書からの参照同期
- **非対象**:
    - Passkey 認証・ユーザー管理の本番コード実装
    - 公開リポジトリへの環境固有情報や秘密情報の記載（[成果物の公開範囲](../../publication-boundary.md) を遵守する）

## 実装方針

- 実装着手時にユーザー指定の Passkey 認証参照資産を確認し、Sincromisor の技術スタック（Go `sincro-rtc` / Node.js `agent-server` / React フロントエンド / Caddy）に最も無理なく統合できる配置とプロトコルを選定する。
- WebAuthn の RP ID・HTTPS 要件と [ネットワーク利用ガイド](../../../documents/guides/network-deployment.md) の localhost / LAN 運用前提の整合を確認する。
- 設計確定後、セキュリティ・公開通信契約・複数サービスをまたぐ高リスク変更として、適切な単位で実装タスクを分割起票する。

## テスト

リポジトリルートで次を実行する。

```sh
node_modules/.bin/prettier --check <作成・変更したMarkdownファイル...>
npm run check:md
npm run tasks:fixlinks -- --check
```

## ドキュメント同期の要否

要（本タスク自体が認証・ユーザー管理の設計文書および ADR の作成であり、[設計索引](../../../documents/design/index.md) と影響する契約文書への参照を同期する）。

## 関連

- 依存タスク: [3種のチャットバックエンド切替と家族キャラクター長期記憶の設計・ADR](../task-261228000414-chat-agent-backends-and-family-memory-design/task.md)
- 関連タスク:
    - [agent-server家族長期記憶ストア](../../backend/task-261228000424-agent-server-family-memory-store/task.md)
    - [管理者ロール向けの家族記憶メンテナンスAPI](../../backend/task-261228000432-agent-server-family-memory-admin-api/task.md)

## 確認結果

- ユーザー確認のうえ、特定の外部キットではなく標準 WebAuthn ライブラリ（Go `github.com/go-webauthn/webauthn`、`modernc.org/sqlite`、ブラウザー `@simplewebauthn/browser`）を前提に [ADR-261228 Passkey認証とユーザー・ロール管理の統合方式](../../../documents/design/decisions/ADR-261228-passkey-auth-and-role-management.md) および [Passkey認証とユーザー・ロール管理の統合設計](../../../documents/design/architecture/passkey-auth-and-roles.md) を作成した。
- [設計索引](../../../documents/design/index.md)、[家族長期記憶と3種のチャットバックエンド](../../../documents/design/backend/services/family-memory-and-chat-backends.md)、[フロントエンドのRTC契約](../../../documents/design/contracts/frontend-rtc.md)、[音声パイプラインのWebSocket契約](../../../documents/design/contracts/audio-pipeline-websocket.md) へ参照導線を同期した。
- `node_modules/.bin/prettier --check`（作成・変更 7 ファイル）: 通過。
- `npm run check:md`: 通過。
- `npm run tasks:fixlinks -- --check`: 通過（壊れリンク 0 件）。
