# CPU認識器だけを起動するシンクロ専用配置を追加する

## 背景と目的

[シンクロ専用の認識器配置でTinyASRへ接続する](../../sincro-rtc/task-270102025519-cpu-sincro-layout/task.md) で追加する `cpu-sincro` を配布構成から選べるようにする。認識器の起動対象・探索・監視を揃える。

## 完了条件

- [x] `SINCRO_RECOGNIZER_LAYOUT=cpu-sincro` で `full` / `backend` の認識器はCPU版だけとなる。RTCに同じ値を渡し、GPU版や同梱LLMの起動を必要としない。
- [x] [bandog](../../../Docker/consul/bandog.sh)はCPU認識器を監視し、専用配置で提供しないチャット基盤の不在を失敗に数えない。既存配置の監視とイメージ棚卸しも維持する。

## 変更範囲

`examples/compose.env`、[配置別ファイル](../../../compose/recognizer-layouts/)、`compose.yml` の取り込み、`scripts/docker-images-audit.mjs`、[Compose設計](../../../documents/design/infrastructure/compose.md)を確認・同期する。ログや保存先の省略、専用プロファイルは別件。

## 確認方法

`scripts/tests/recognizer-layout-compose.test.mjs` と `bandog-consul.test.mjs` に新配置を加え、`full` 単独と分散時の割当・監視名を確認する。

## 確認結果

配布設定で3配置・7プロファイルの単一ホストと分散設定を検査した。隔離したConsulで3配置とも認識器の登録、欠落、復旧を検出し、シンクロ専用ではチャット基盤の不在を許容した。
