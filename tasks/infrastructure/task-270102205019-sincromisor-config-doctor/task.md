# sincromisor-configの起動前チェックとローカル・分散稼働診断を実装する

## 背景 / 目的

初回構築時の前提条件不足（Docker Compose の `!override` 非対応版、BF16 非対応 GPU での `bf16` 指定、事前配置モデルの欠落、ポート競合）や、稼働中の障害（Consul 登録 `critical`、登録 IP と実コンテナ IP のズレ、分散メンバー未参加、ホスト間管理ポート遮断、ログ配送異常）を単一のコマンドで素早く切り分けられるようにする。

## 完了条件（受け入れ条件）

- [x] `doctor` コマンド（`--preflight` / `--distributed` / `--json` 対応）が、`sincromisor.yaml` がある環境でも手書き `.env` / `env/*.env` のみの環境でも動作する。
- [x] **起動前診断（`--preflight` および通常実行の前段）** が以下を検査する。
    - Docker Engine と Docker Compose バージョン（v2.24.4 以上）
    - ディスク空き容量・メモリ容量（構成別の目安判定）
    - GPU 構成時の `nvidia-smi`・ドライバー系統・BF16 可否と `SINCRO_RECOGNIZER_PRECISION` の整合・NVIDIA Container Toolkit
    - 事前配置資産の存在（`irodori` 選択時の `volumes/irodori-cache`、`translate` 選択時の `volumes/translator-models`、固有名詞辞書有効時のホスト側 CSV）
    - 公開ポート・Compose サブネットの競合確認、`env/secrets.env` のパーミッション確認（`0600` 推奨）
- [x] **ローカル稼働診断** が以下を検査する。
    - [task-270102205004-sincromisor-config-core](../task-270102205004-sincromisor-config-core/task.md) の静的検証（`validate`）結果
    - `docker compose ps --format json` による期待サービス一覧と実コンテナ状態（ワンショット初期化コンテナの終了コード 0 を含む）の突合
    - `docker compose exec -T consul-agent` 経由での Consul サービスヘルスチェック取得（管理ポート非公開のまま確認）、`bandog` の監視状態、フロント等の登録 IP と実コンテナ IP のズレ検知
    - `log-observer` / `vector` の状態確認（軽量構成では対象外として適切にスキップ）
- [x] **分散・ネットワーク診断** が親ノード・子ノードの役割に応じて以下を検査する。
    - 親ノード（`primary`）: `consul members` による参加ノード一覧とクラスター全体のサービス登録・異常一覧
    - 子ノード（`member`）: 親 Consul サーバー（TCP `8300` / `8301`）への到達性とクラスター参加状態、自ノード担当サービスの Consul 登録と公開ポート待受、`rtc` 担当時の下流サービス（Consul 解決先 IP:port）への TCP 到達性、中央ログ（`9428/tcp`）到達性、ホスト間時刻ズレ（NTP 状態等）の簡易確認
    - 外部 LLM / worker 接続確認は課金やレート制限を避けるためオプトイン（`--check-external`）かつ軽量確認（TCP 到達または `/models` 等）に限定する
- [x] 各検査項目を `OK` / `WARN` / `FAIL` で出力し、異常時には原因候補と次に実行すべき具体的な修復コマンドまたは関連ガイドを提示する。
- [x] コマンド出力・Consul API 応答のモックを用いた単体テストと、`--json` 出力のスキーマ検証テストが通過する。

## 設計判断

- Consul HTTP API（`8500`）は既定でホスト公開していないため、`docker compose exec -T consul-agent` 経由で取得することでセキュリティ境界を緩めずに診断する。
- 失敗時の判定基準は [bandog.sh](../../../Docker/consul/bandog.sh)、[consul.md](../../../documents/design/infrastructure/consul.md)、[logging-troubleshooting.md](../../../documents/guides/logging-troubleshooting.md) の既存仕様と一致させる。

## スコープ境界

- **本タスクで扱う範囲**:
    - `sincromisor-config/internal/doctor/`
    - `cmd/sincromisor-config/` への `doctor` コマンド追加
    - 単体テスト・起動前診断スモーク確認
- **今回は行わないこと**:
    - 自動修復の無断実行（修復コマンドの提示に留め、状態を破壊しない）
    - 配布ラッパーやリリーススクリプトの整備（後続タスクで実施）

## テスト

`sincromisor-config/` で以下を実行する。

```sh
cd sincromisor-config && go test ./... && go vet ./...
```

リポジトリルートで以下を実行する。

```sh
npm run check:structure
```

## ドキュメント同期の要否

不要（利用者向けドキュメントの同期はリリース統合タスクでまとめて実施する）。

## 確認結果

Go テスト・vet・構造検査が通過した。Compose と Consul の模擬応答で初期化終了・異常登録・IP 不一致・JSON を検査した。一時設定の `doctor --preflight --json` で競合検出と正常終了を確認した。後続の対話設定でも使う環境検出を `internal/detect` に分離した。実クラスターと外部 API への疎通は未実施。
