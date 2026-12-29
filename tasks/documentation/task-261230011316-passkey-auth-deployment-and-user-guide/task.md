# Passkey認証とユーザー管理の導入・運用ガイドを作成しREADMEと設定例を同期する

## 背景 / 目的

Passkey認証とユーザー・ロール管理の実装は完了しているが、デプロイを担当する管理ユーザー向けの導入・運用ガイドとルート `README.md` からの入口が存在しない（根拠: ユーザー要求、運用上の制約）。

現状では管理者が開発者向け設計書から手順を拾う必要があり、特に以下でつまずきやすい。

1. 導入手順（`.env` 設定 → `sincro-rtc` 再作成 → 初回管理者ブートストラップ → 家族招待 → `SINCRO_CHAT_BACKEND=family` 連携）が 1 つのガイドにまとまっていない。
2. WebAuthn の RP ID 制約により、LAN（HTTPS ホスト名）運用とサーバー自身の `http://localhost:8086` アクセスを併用できない点が案内されていない。
3. 分散配置（`COMPOSE_PROFILES=rtc` と `backend,chat,logs`）で `agent-server:4111` がループバック限定であることに伴う `/admin/` 家族記憶管理の制約、および `SINCRO_AGENT_ADMIN_TOKEN` / `SINCRO_AUTH_AGENT_SERVER_URL` の扱い（`examples/compose.env` への注記含む）が整理されていない。
4. 単独管理者の端末紛失復旧（`list-users` / `create-recovery` / `revoke-sessions` CLI）、`sincro-auth-data` と `agent-data` の対バックアップ・復元、OBS Studio ブラウザーソース利用時の注意点がガイド化されていない。

## 完了条件（受け入れ条件）

- [x] 利用者・デプロイ担当者向けのガイド `documents/guides/passkey-auth.md` を新規作成し、以下を既存のガイド（`realtime-translate.md`・`network-deployment.md`・`logging.md`）と同等の文体・構成でまとめること。
    - 目的と前提（既定 `SINCRO_AUTH_MODE=disabled` との違い、ローカル試用と LAN HTTPS の条件、`localhost` と HTTPS ホスト名の併用不可制約、ロール別の権限概要）
    - 導入手順（`.env` 設定、`sincro-rtc` 再作成、`create-bootstrap` による初回管理者登録、`/admin/` での家族招待、`SINCRO_CHAT_BACKEND=family` 併用時の設定）
    - 日常運用と端末紛失時の復旧手順（一般メンバーの `/admin/` 復旧、単独管理者の `list-users`・`create-recovery`・`revoke-sessions` CLI 手順）
    - バックアップと復元（`sincro-auth-data` と `agent-data` が不変 `user_id` で紐づく点と、SQLite WAL を含めた停止中の整合保全手順）
    - 分散配置（`COMPOSE_PROFILES=rtc`）および OBS Studio ブラウザーソース利用時の制約と対処
    - よくあるつまずき・トラブルシュート（Origin / RP ID 不一致、証明書信頼、初回ブートストラップ期限切れ、`AgentServer` 未接続時の挙動）
- [x] ルートの [README.md](../../../README.md) に、他の任意機能（リアルタイム音声翻訳・固有名詞辞書など）と揃えた簡潔な粒度（概要と既定無効の旨、3〜5 行程度）で「ユーザー管理とPasskey認証を使う（任意機能）」相当の節を追加し、`documents/guides/passkey-auth.md` へ誘導すること（詳細手順を `README.md` へ詰め込まない）。
- [x] [examples/compose.env](../../../examples/compose.env) の `SINCRO_AUTH_*` および `SINCRO_AGENT_ADMIN_TOKEN` コメントに、新規ガイドへの参照、LAN 運用時の `localhost` 併用不可、および分散配置時の `SINCRO_AGENT_ADMIN_TOKEN` / `SINCRO_AUTH_AGENT_SERVER_URL` に関する注意を同期すること。
- [x] [network-deployment.md](../../../documents/guides/network-deployment.md)、[compose.md](../../../documents/design/infrastructure/compose.md)、[storage.md](../../../documents/design/infrastructure/storage.md)、[passkey-auth-and-roles.md](../../../documents/design/architecture/passkey-auth-and-roles.md) から新規ガイドへ相互リンクし、分散配置時の `agent-server:4111` ループバック限定原則と家族記憶管理プロキシの制約を整合させること。

## 設計判断

- ルート `README.md` は利用を検討する人の入口として簡潔さを保ち、詳細な導入・復旧・制約解説はすべて `documents/guides/passkey-auth.md` へ集約してリンク誘導する。
- 分散配置における `agent-server:4111` は既存のセキュリティ原則（ループバック限定、管理 IPv4 へ直接公開しない）を維持し、`compose/distributed.yml` で無断公開せず、単一ホスト利用または管理者側の閉域トンネル併用時の設定方法として文書化する。
- 本タスクは CLI 拡充（[task-261230011259-passkey-auth-cli-ops-and-startup-diagnostics](../../sincro-rtc/task-261230011259-passkey-auth-cli-ops-and-startup-diagnostics/task.md)）およびフロントエンド導線・UI 改善（[task-261230011301-fix-talk-home-auth-navigation-and-responsive](../../frontend/task-261230011301-fix-talk-home-auth-navigation-and-responsive/task.md)、[task-261230011309-fix-auth-page-ux-and-profile-management](../../frontend/task-261230011309-fix-auth-page-ux-and-profile-management/task.md)、[task-261230011309-fix-admin-console-ux-and-pagination](../../frontend/task-261230011309-fix-admin-console-ux-and-pagination/task.md)）の確定後に実施し、コマンド・出力・画面名を実態と完全一致させる。

## スコープ境界

- **対象**:
    - `documents/guides/passkey-auth.md`（新規）
    - `README.md`
    - `examples/compose.env`（コメント追記のみ、既定値変更なし）
    - `documents/guides/network-deployment.md`
    - `documents/design/infrastructure/compose.md`、`documents/design/infrastructure/storage.md`、`documents/design/architecture/passkey-auth-and-roles.md`
- **非対象**:
    - Go・TypeScript のアプリコード変更
    - `compose/distributed.yml` のポート公開範囲の拡大
    - 開発用デプロイ環境の構成・実ホスト名・運用履歴の記載（[成果物の公開範囲](../../publication-boundary.md) を厳守）

## 実装方針

- [Markdown規約](../../../documents/rules/coding-md.md) に従い、環境変数一覧や契約詳細を複製せず正本へのリンクで案内する。
- [realtime-translate.md](../../../documents/guides/realtime-translate.md) と [network-deployment.md](../../../documents/guides/network-deployment.md) の見出し構造・トーンに揃え、読者が上から順にコマンドを実行して導入完了できる構成にする。

## テスト

- `node_modules/.bin/prettier --check README.md documents/guides/passkey-auth.md documents/guides/network-deployment.md documents/design/infrastructure/compose.md documents/design/infrastructure/storage.md documents/design/architecture/passkey-auth-and-roles.md`
- `npm run check:md`
- `npm run tasks:fixlinks -- --check`
- `docker compose config --quiet`（`examples/compose.env` のコメント変更で構文を壊していないことの確認が必要な場合は `npm run infra:test:compose` で確認）

## ドキュメント同期の要否

要（本タスク自体が利用者ガイド・`README.md`・設定例・関連設計文書の同期タスクである）。

## 確認結果

- `node_modules/.bin/prettier --write` および `npm run check:md`（209 件）がすべて通過した。
- `npm run tasks:fixlinks -- --check` で壊れリンク・未解決アンカー 0 件を確認した。
- `npm run infra:test:compose`（18 tests pass）で `examples/compose.env` コメント同期後の Compose 構成整合を確認した。
