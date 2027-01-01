# 単一ホスト向けの軽量シンクロ構成を提供する

## 背景と目的

GPUなし・2vCPU・メモリ2GB程度で、別の推論ホストなしに一人がシンクロを使える構成を用意する。モデルは利用者が配備時に選ぶ。

## 完了条件

- [x] `COMPOSE_PROFILES=sincro-lite` と対応する配布設定例で、画面・RTC、単一ホスト内のConsul、SileroとSmart Turn、TinyASR、句読点分割、音声合成が揃う。`cpu-sincro`、認識1スレッド・ビーム幅1、同時1接続を初期値とし、画面からシンクロを開始できる。
- [x] 音質を優先する `irodori` の省メモリ構成と、資源消費を抑える `chibi` を選択できる。認識保存と合成キャッシュは初期設定で `off`。GPU、LLM・AgentServer、翻訳、Redis、SeaweedFS、独立した日本語解析、中央ログ基盤を必要としない。
- [x] ローカルでログを確認でき、外した転送先への送信待ちや未提供サービスの監視失敗を残さない。必要な初期化と既存の公開範囲を維持し、標準構成の既定値を変えない。

## 変更範囲

[既存のCompose入口](../../../compose.yml)、プロファイル・ログ・監視、`examples/compose.env` と機能別設定例、[Compose設計](../../../documents/design/infrastructure/compose.md)、[ログ設計](../../../documents/design/infrastructure/logging.md)、[利用者向け案内](../../../README.md)。必要資材、対応機能、切替方法を明記する。プロセス統合やブラウザー内推論は対象外。

## 確認方法

配布例で両エンジンの `docker compose config --quiet` と `config --services` を確認し、標準構成とも照合する。軽量構成を起動し、RTCの `/health/ready`、`config.json` の提供モード、下流登録と実際の接続を確認する。資源計測は [2vCPU・2GB相当でシンクロの音声往復と資源消費を確認する](../../performance/task-270102025522-sincro-lite-validation/task.md)。

## 確認結果

配布例の2方式と標準構成を含む Compose テスト25件が成功。軽量構成は常駐8サービスと初期化1件。RTC の準備完了、シンクロ専用の設定、Consul 登録と実ブラウザーでの音声往復を確認した。
