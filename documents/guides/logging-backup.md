# ログの回収とバックアップ・復元

## 目的と前提

中央ログ（VictoriaLogs）が一時停止した区間の自動回収範囲を確認し、保存済みログのバックアップと隔離復元テストを行う手順である。中央ホストのリポジトリルートで実行する。原本保持の設計限界は [ログ基盤設計](../design/infrastructure/logging.md#原本バッファ復旧) を参照する。

## 停止中のログを回収する

中央が停止している間、各ホストの Vector は `vector-data` のディスクバッファ（通常ログ・死活確認ログ各約 256 MiB）へ受理済みログを保持し、中央復旧後に自動で再配送する。Vector 自身が一時停止した場合も、稼働中コンテナのログは Docker の非同期バッファ（4096 件 / 4 MiB）が保持し再開後に再送する。

一方、次の区間は中央へ自動回収できない。

- Vector 停止中や起動完了前に終了した短命コンテナ（`restart: "no"` の初期化コンテナ等）の未送信分（`docker compose logs <サービス名>` でローカル確認する）
- Docker の非同期バッファ上限超過分、または Docker デーモン停止・ホスト再起動前の未到達分
- Vector 自身の起動前エラー（`docker compose logs vector` でローカル確認する）

復旧後は [ログ検索画面](logging-search.md) で `logging_loss_unknown`、`logging_discarded`、`logging_recovery` を確認する。復旧すれば Consul チェックと `bandog` は自動で `passing` へ戻るため、`vector-data` を削除して復旧を試みない。

## バックアップを取得する

事前に中央ボリューム外の保存先ディレクトリを用意し、空き容量と管理者のみの読み書き権限を確認する。次のスクリプトは `victoria-logs` のみを一時停止してファイル一式を保存し、元の稼働状態へ戻す（既存の同名ファイルは上書きしない）。

```sh
sh scripts/logging/backup.sh /backup/sincromisor-logs.tar --env-file .env -f compose.yml
```

分散配置では `-f` を含む引数を中央ホストの構成一式に合わせる。実行後に終了コードと `docker compose ps victoria-logs` を確認する。会話本文を含み得るため、別ホストへ退避する際は管理者用の暗号化転送路を使う。

## バックアップの復元を確認する

バックアップ元と同じ版の `victoria-logs` イメージがある Docker ホストで、本番を止めずに隔離復元テストを実行する。

```sh
sh scripts/logging/restore-check.sh /backup/sincromisor-logs.tar ghcr.io/sincromisor/victoria-logs:v1.56.0
```

コマンドは公開ポートを持たない一時コンテナと一時ボリュームで起動し、検索できた行数を `{"rows":"123"}` 形式で出力して自動片付けする。本番への切替は検索確認後に管理者が停止時間を決めて行う。バックアップ以降に中央だけへ受理されたログは復元できない場合がある。
