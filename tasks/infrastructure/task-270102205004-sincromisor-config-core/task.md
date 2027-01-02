# sincromisor-configのGo基盤と設定スキーマ・生成・静的検証を実装する

## 背景 / 目的

初回構築と分散配置で扱う環境変数が `.env` と `env/*.env`（6 ファイル）にわたり 90 項目超へ増大し、連動制約や分散時の共通設定一致を手動で維持する負担が大きくなっている。

デプロイ設定の意図を記述する宣言的マニフェスト（`sincromisor.yaml`）を正本とし、既存の `.env`・`env/*.env` 契約へ安全に展開・検証できる Go 製 CLI の基盤を `sincromisor-config/` に構築する。

## 完了条件（受け入れ条件）

- [x] `sincromisor-config/` に Go モジュール（`go.mod`、`cmd/sincromisor-config/`、`internal/schema/`、`internal/model/`、`internal/render/`、`internal/validate/`）を新設し、`render` と `validate` サブコマンドが動作する。
- [x] `internal/schema/` が `examples/compose.env` および `examples/env/*.env`（`chat.env`・`speech.env`・`auth-logging.env`・`secrets.env`・`distributed.env`・`advanced.env`）の全設定項目について配置先ファイル・既定値・型・制約の定義を持ち、テンプレートとの項目漏れ・配置ズレを検出する自動テストがある。
- [x] `internal/model/` がノード種別（`standalone` / `primary` / `member`）、プリセット（`standard` / `chat-lite` / `sincro-lite`）、ノードごとの機能選択（`rtc`・`backend`・`extractor`・`recognizer`・`processor`・`synthesizer`・`chat`・`translate`・`analyzer`・`s3`・`logs`・`frontend`）、第 2 層オプション（`features`）、第 3 層詳細・パススルー（`overrides`）を `sincromisor.yaml` として読み書きできる。
- [x] `internal/render/` が `sincromisor.yaml` から `.env` と `env/*.env` を生成し、以下を満たす。
    - 秘密情報は `sincromisor.yaml` に書かず `env/secrets.env` へ分離出力し、パーミッションを `0600` に設定する（分散親ノードで未指定の共有トークン・S3 鍵は安全に自動生成できる）。
    - `--diff` / `--dry-run` で既存ファイルとの差分を確認でき、構成切替時（LLM エンジン・認識器配置・合成エンジン・保存方式の変更）に不要コンテナの停止、Consul 登録解除、モデル事前取得、再作成対象コマンドを自動案内する。
    - 子ノード（`member`）では [task-270102204943-compose-distributed-service-profiles](../task-270102204943-compose-distributed-service-profiles/task.md) の `compose/distributed-member.yml`（および必要時の別ホスト S3 オーバーレイ）と担当機能に応じた `SINCRO_*_PUBLIC_BIND_HOST/PORT` を自動展開する。
- [x] `internal/validate/` がマニフェスト有無にかかわらず静的整合性（同梱 LLM モデル本体と API 別名の組一致、外部 LLM / worker の必須 URL、Flash Attention と KV キャッシュ型、Passkey の `RP_ID` / `ORIGINS`、`SINCRO_PION_PUBLIC_IPV4` と `MEDIA_BIND_HOST` の矛盾、分散必須項目とマニフェスト・実ファイルのドリフト）および `docker compose config --quiet` を検証できる。
- [x] `.gitignore` に `sincromisor.yaml` 等のローカル運用マニフェスト除外を追記し、単体テストと生成結果の `docker compose config` 統合テストが通過する。

## 設計判断

- サーバー側（VPS や分散子ノード）に Node.js や Python 環境を要求しないため、実行時依存のない Go シングルバイナリとして実装する（規約は [coding-go.md](../../../documents/rules/coding-go.md) に従う）。
- 既存の Python ライブラリ [sincromisor-server/sincro-config](../../../sincromisor-server/sincro-config) はバックエンド実行時設定用であり、ルート直下の `sincromisor-config/` はデプロイ設定・診断 CLI 専用として責務を分離する。
- Docker Compose 側の契約（`.env` + `env/*.env`）は変更せず、`sincromisor.yaml` から生成する方式とすることで、手書き `.env` 運用との互換と段階移行を保つ。

## スコープ境界

- **本タスクで扱う範囲**:
    - `sincromisor-config/` の Go 基盤、スキーマ、マニフェストモデル、`render` / `validate` コマンド、自動テスト
    - `.gitignore` 更新
- **今回は行わないこと**:
    - 対話 CUI ウィザード（`init` / `edit`）と環境自動検出・`import`（後続タスクで実施）
    - 分散参加コマンド（`join-info` / `join` / `sync`）（後続タスクで実施）
    - 稼働状況診断（`doctor`）（後続タスクで実施）
    - 配布ラッパーとリリース統合（後続タスクで実施）

## テスト

リポジトリルートおよび `sincromisor-config/` で以下を実行する。

```sh
cd sincromisor-config && go test ./... && go vet ./...
npm run check:structure
npm run test:infra:compose
```

生成した代表的な構成（`standard`・`chat-lite`・`sincro-lite`・分散 `primary`・分散 `member` の `rtc` / `recognizer` / `synthesizer`）すべてが `docker compose config --quiet` を通過することをテストで検証する。

## ドキュメント同期の要否

不要（全体設計・利用者向けドキュメントと設計索引の同期はリリース統合タスクでまとめて実施する）。

## 確認結果

`go test ./...`、`go vet ./...`、`go mod tidy -diff`、構造検査、Compose テスト39件と全体ゲートが通過した。標準・軽量2種・親・子3種の構成を実際の Compose で解決した。独立評価で判明した分散設定の上書き、秘密項目の誤判定、KV 型などの検査漏れを修正し再評価に合格した。
