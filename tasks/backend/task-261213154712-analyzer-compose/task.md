# 日本語解析サービスを任意起動しConsulに登録する

## 目的

[標準解析とMecari解析を提供するサービス](../task-261213154712-mecari-query/task.md)を既存構成から独立して起動・停止できるようにする。利用側の接続切り替えは[VoiceSynthesizerの接続タスク](../task-261213154712-analyzer-voice-client/task.md)で行う。

## 変更範囲

`Docker/japanese-analyzer/`、`compose.yml` と `compose/japanese-analyzer.yml`、`examples/compose.env`、日本語解析サービスの起動設定とConsul登録を対象とする。[Docker Compose管理ルール](../../../documents/rules/docker-compose.md) に従う。利用側（VoiceSynthesizer）の変更、キャッシュ変更、`Docker/consul/bandog.sh` への必須監視追加は含めない。

## 完了条件と確認

- [x] [モデルの取得とビルド手順](../task-261213154711-mecari-runtime/task.md)を基に、非rootユーザー（UID 1001）で動作し、利用側のイメージにMecariを入れずに起動できる。任意起動用の専用プロファイル（`full` / `backend` に含めない）を設け、待受先（既存ポートと非競合の内部ポート）、Consul登録先（`PUBLIC_BIND_HOST` 等）、Consul接続先、解析方式、モデル配置・辞書マウント（既存の `volumes/proper-noun-dictionaries` 読取専用共有）を設定例、Compose、設定クラスで揃える。標準構成（`COMPOSE_PROFILES=full,chat`）の起動対象が増えないことと、新変数未設定の既存 `.env` で構成確認を妨げないことを `docker compose config --quiet` / `config --services` で確認する。
- [x] [既存の接続先解決](../../../sincromisor-server/voice-synthesizer/VoiceSynthesizerProcess.py) に合わせて `SincroVoiceVox` をConsulで解決し、起動時固定にせず `sincro-voicevox` 再作成時のIP変化へ追随できる。新サービスを `JapaneseAnalyzer` として既存の `consul-agent-synthesizer` へ登録し、`bandog.sh` の必須監視対象には加えない。Composeの `healthcheck` は `curl -f` 等で `GET /api/v1/JapaneseAnalyzer/statuses` のHTTP 200のみを成功（準備未完了の503は失敗）とし、モデル準備時間に合う `start_period` を設ける。ホストへのポート公開は行わない。
- [x] 登録先に実際に要求し、標準解析とMecari解析の切り替え、停止時の登録解除、サービスを外した状態での従来構成の利用を確認する。ビルド前後のディスク容量確認と一時作成物の後片付けを行う。設定・起動・更新・停止手順と疎通方法を[Compose](../../../documents/design/infrastructure/compose.md) と[Consul](../../../documents/design/infrastructure/consul.md)（モデル保存領域を使う場合は[保存領域](../../../documents/design/infrastructure/storage.md)も含む）に反映する。

全体の目的と分担は[総合評価タスク](../task-261213154441-japanese-analyzer-mecari/task.md)を参照する。

## 確認結果

- 既存の環境ファイルと配布例で `docker compose config --quiet` と `config --services` を確認した。`full,chat` の一覧は変更前と一致し、`analyzer` 追加時だけ解析サービスが増えた。単独選択時は解析、VOICEVOX、合成用エージェント、Consulサーバーの4サービスが対象になる。
- 配布例に検証用イメージ・一時保存先を重ね、UID 1001、内部通信のみで検証した。Consulの正常な登録先で標準解析とMecari解析のクエリを取得した。公開テスト辞書の指紋を確認し、VOICEVOXを別IPで再作成した後も同じ解析プロセスで要求が成功した。解析の停止後、正常性フィルターなしでも登録が消え、直接クエリを生成できた。
- Ruff検査・整形、ty、実モデルを含む日本語解析のpytest 56件、Prettier、リンク検査が通過した。起動・停止、登録解除、辞書読取り失敗時の判別を設計に反映した。
- ローカル検証の接続先とビルダーは `default`。空き183→182 GiB、ビルドキャッシュ51.04→51.63 GB（共有の回収設定に従う）。一時コンテナ、ネットワーク、`local.sincromisor.test/japanese-analyzer:task-261213154712-analyzer-compose`（`f5d1ee28a603`）を削除し、イメージ数とコンテナ数が開始前と一致した。既存モデル、ワーカーと既存イメージは変更していない。
