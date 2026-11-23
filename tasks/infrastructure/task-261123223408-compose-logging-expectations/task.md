# ログ収集を含む配布構成に合わせてCompose試験の期待値を更新する

## 背景と目的

[会話モードの検証](../../multimodal-asr/task-261123214536-mode-capabilities/task.md)で見つかった既存のCompose試験4件の失敗を、配布用の設定例で再現した。サービス一覧と公開ポートの期待値がログ収集の導入前のままで、正しい構成でも試験が失敗する。現在の契約を基準に、余分なサービスや意図しないポート公開を再び検出できるようにする。

## 変更範囲と完了条件

対象は [Consulと公開ポートの試験](../../../scripts/tests/consul-compose.test.mjs)と[NeMoと初期化依存の試験](../../../scripts/tests/nemo-compose.test.mjs)。期待値は[公開ポートの設計](../../../documents/design/infrastructure/compose.md#公開ポートの選択)と[ログの保存・収集の設計](../../../documents/design/infrastructure/logging.md)から決める。

- [x] 標準の `full` はVictoriaLogsのTCP 9428をループバックに限って許す。分散用設定では管理IPv4のTCP 9428と、収集側・中央側ConsulのTCP/UDP 8320・8321を区別する。管理用設定の追加ポートと既存のRTC・下流サービスの公開先も含め、余分な公開先があれば失敗する。
- [x] `rtc` と `frontend` のサービス一覧に、両方に同梱する `vector`、`log-observer`、`log-router`、`consul-agent-logging` を反映する。中央のログ保存サービスやNeMoがこれらのプロファイルに混入すれば失敗する。分散・管理用設定を重ねた `rtc` では収集側の8320だけをログ用の管理IPv4ポートとして許す。
- [x] `full` と `backend` でモデル初期化・S3準備完了への依存と認識器のキャッシュ・ビルド定義を引き続き検査する。試験名も実際に検査する契約に合わせる。

## 確認方法

リポジトリルートで次を実行し、4件すべてが成功することを確認する。両試験は `examples/compose.env` を使ってCompose構成を展開するため、コンテナやGPUの起動は不要である。

```sh
node --test scripts/tests/consul-compose.test.mjs scripts/tests/nemo-compose.test.mjs
```

## 確認結果

修正前に4件の失敗を再現し、配布設定例で同じ4件がすべて通ることを確認した。公開先はホストIP・ポート・プロトコルの組で照合し、分散時に収集側と中央側が使うConsulポートを区別した。モデル初期化・S3準備への依存、認識器のキャッシュとビルド定義も確認した。
