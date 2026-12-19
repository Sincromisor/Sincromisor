# llama-serverのアイドル時VRAM解放の挙動を確認し設定を導入する

## 背景 / 目的

単一ホストで `full,chat,translate` や `gemma-chat` を同時起動している環境では、`chat` を使っていない間（`sincro` / `translate` モード利用中や無通信待機中）も `llama-server` や `llama-transcriber` がモデルの VRAM を占有し続ける。

`llama.cpp` サーバーにはアイドル時に GPU メモリを解放する機能（`--sleep-idle-seconds` 等）が提供されている版がある。採用中のコンテナイメージ（`ghcr.io/ggml-org/llama.cpp:server-cuda13`）での対応有無、Consul・Docker ヘルスチェック（`/health`）との整合、復帰時の遅延と VRAM 削減量を実機確認したうえで、ユーザー体験への影響を抑えつつサーバーサイド節約寄りの設定を導入する。

## 完了条件（受け入れ条件）

- [x] **採用イメージでの対応・ヘルスチェック挙動の実機確認**:
    - 採用中の `ghcr.io/ggml-org/llama.cpp:server-cuda13` において `--sleep-idle-seconds`（または同等のアイドル時 VRAM 解放オプション）が利用可能かを確認する。
    - スリープ遷移後の VRAM 削減量、`/health` の HTTP ステータス（Compose healthcheck および [consul-llama-service.json](../../../Docker/agent-server/consul-llama-service.json) / [consul-transcriber-service.json](../../../Docker/speech-recognizer-gemma/consul-transcriber-service.json) がスリープ中に異常扱いしないこと）、および次リクエスト時の自動復帰動作と復帰所要時間を確認する。
    - 採用イメージが非対応、または `/health` がスリープ中に 503 を返す等で既存ヘルスチェック契約と衝突する場合は、無理に組み込まず調査結果・制約・代替方針（イメージ更新や Router mode 等）を本タスクへ記録して判断を仰ぐ（`blocked` または設計方針再判断）。
- [x] **環境変数化と節約寄り既定値の導入（対応確認できた場合）**:
    - [compose/llama-server.yml](../../../compose/llama-server.yml)、[compose/speech-recognizer-gemma.yml](../../../compose/speech-recognizer-gemma.yml)、[Docker/logging/start-llama.sh](../../../Docker/logging/start-llama.sh) に `SINCRO_LLAMA_SLEEP_IDLE_SECONDS`（非負整数、`0` で無効、既定は会話中の誤発火を避ける節約寄り値として `300` 秒を目安に実機復帰時間から確定）を追加する。
    - 不正値（負数・非整数）は `start-llama.sh` で明示的に拒否する。
- [x] **疎通確認と文書同期**:
    - `docker compose --env-file examples/compose.env -f compose.yml config --quiet` および `gemma-chat` 構成での構文検査を通過する。
    - `SINCRO_LLAMA_SLEEP_IDLE_SECONDS` を有効にしたコンテナで、アイドル経過による VRAM 解放 → 次リクエスト自動復帰 → 正常応答（`agent-server` の無受信タイムアウト [mastra_client.py](../../../sincromisor-server/text-processor/src/text_processor/mastra_client.py#L60-L65) の 30 秒以内に復帰完了すること）を確認する。
    - [examples/compose.env](../../../examples/compose.env)、[compose.md](../../../documents/design/infrastructure/compose.md)、[agent-server.md](../../../documents/design/backend/services/agent-server.md) に設定・既定値・復帰遅延の注意点を同期する。

## 設計判断

- **先行タスクとの分離**: 即効性が高く互換リスクの低い推論オプション（[llama-serverの省VRAM推論設定とCPUオフロード柔軟化を導入する](../task-261220051056-llama-server-vram-saving-and-offload-config/task.md)）と分離し、ヘルスチェックやタイムアウトとの相互作用を独立して安全に検証する。
- **体験を損なわない既定値**: 会話の合間にスリープすると初回復帰待ちが体験を損ねるため、既定待機時間は数分単位（例: `300` 秒）とし、即応答を最優先する環境では `0`（無効）で常駐維持できるようにする。
- **外部境界**: Compose・Consul ヘルスチェック（`http://localhost:8080/health`）および `MastraClient` の 30 秒 `sock_read` タイムアウトを満たすことを必須制約とする。

## スコープ境界

- 対象
    - `compose/llama-server.yml`、`compose/speech-recognizer-gemma.yml`、`Docker/logging/start-llama.sh`
    - 必要に応じて `Docker/agent-server/consul-llama-service.json`、`Docker/speech-recognizer-gemma/consul-transcriber-service.json`（ヘルスチェック調整が必要な場合）
    - `examples/compose.env`、`documents/design/infrastructure/compose.md`、`documents/design/backend/services/agent-server.md`
- 今回行わないこと
    - `llama-swap` などの外部プロキシコンテナの新規導入
    - `llama-server` と `llama-transcriber` の単一コンテナ統合
    - Python 系サービス（`speech-recognizer` / `speech-translator`）のアイドル時退避（別タスクで扱う）

## 実装方針

- まず採用中の `llama-server` イメージで `--help` により対応フラグと仕様を確認し、単体コンテナ起動で `/health`・スリープ・復帰・VRAM 変化を実測する。
- 確認できた仕様に基づき、`start-llama.sh` で `SINCRO_LLAMA_SLEEP_IDLE_SECONDS` を検証・組立（`0` のときはフラグ未付与）する。
- Docker 実行時は [Docker Compose管理ルール](../../../documents/rules/docker-compose.md) に従う。

## テスト

- `sh -n Docker/logging/start-llama.sh`
- `docker compose --env-file examples/compose.env -f compose.yml config --quiet`
- 実機コンテナでの検証: アイドル前 VRAM → スリープ後 VRAM → `/health` 確認 → リクエスト投入による復帰時間と応答成功を確認し、数値を本タスクへ記録する。

## ドキュメント同期の要否

要。新設環境変数・既定値・無効化方法（`0`）・復帰遅延の目安を [examples/compose.env](../../../examples/compose.env)、[compose.md](../../../documents/design/infrastructure/compose.md)、[agent-server.md](../../../documents/design/backend/services/agent-server.md) へ同期した。

## 確認結果

- 採用イメージ確認:
    - イメージ: `ghcr.io/ggml-org/llama.cpp:server-cuda13`（`sha256:3519d957028f...`）
    - `--sleep-idle-seconds SECONDS`（既定 `-1` = 無効）の対応を確認。
    - `start-llama.sh` では POSIX sh 整数演算の安全範囲および実用上の待機上限として `0..86400`（最大 24 時間）を許容し、`0` はフラグ未付与で無効化する。
- 実機 GPU コンテナ検証（RTX 5060 Ti、`gemma-4-E2B-it-Q4_0.gguf`、省 VRAM 設定、`--sleep-idle-seconds 5`、一時コンテナは終了後に破棄済み）:
    - コンテナ起動前ベースライン VRAM: `2519 MiB`
    - ロード・ウォームアップ後 VRAM: `4180 MiB`（`+1661 MiB`）
    - 5 秒アイドル遷移後 VRAM: `2664 MiB`（`+145 MiB`、**`1516 MiB` 解放 / 約 91% 削減**）
    - スリープ中の `GET /health`: `{"status":"ok"}` / **HTTP 200** を維持し、VRAM 増加・起床は発生せず、2 秒間隔の `/health` ポーリングを継続しても 5 秒経過で正常にスリープへ再遷移することを確認（Docker / Consul の 10 秒間隔ヘルスチェックと完全整合）。
    - 自動復帰 + チャット応答（16 tokens）: **`1425 ms`**（モデル再読込み約 1.21 秒 + 推論約 0.14 秒）で HTTP 200 正常応答（`MastraClient` の 30 秒 `sock_read` 上限に対し十分余裕あり）。
    - `Docker/logging/start-llama.sh` 経由での `SINCRO_LLAMA_SLEEP_IDLE_SECONDS=5` E2E 起動・スリープ・`/health`・自動復帰チャット応答も正常通過。
- 静的・構文・単体テスト:
    - `sh -n Docker/logging/start-llama.sh`: 合格
    - `docker compose --env-file examples/compose.env -f compose.yml config --quiet`（既定および `SINCRO_RECOGNIZER_LAYOUT=gemma-chat`）: 合格
    - `node --test scripts/tests/llama-compose.test.mjs scripts/tests/recognizer-layout-compose.test.mjs`: 13 passed
- Codex 差分レビュー: P1 なし。指摘のあった文書表現の厳密化、上限値（`86400`）の根拠記録、Compose テストの環境変数分離を反映済み。
- 未実行事項: `gemma-4-E4B-it-Q4_0.gguf` + 音声投影器（`llama-transcriber`）の実機スリープ復帰計測はローカルに E4B モデル未配置のため未実行（設定伝播と Compose 構文・`start-llama.sh` 検証済み）。
