# GPU音声認識の暫定処理モードを柔軟化し発話中のGPU負荷を抑える

## 背景 / 目的

[turn_state.py](../../../sincromisor-server/speech-extractor/src/speech_extractor/turn_state.py) は発話中に約 200 ms ごと（`PARTIAL = 3200`）に差分音声を送出し、GPU 認識器（Parakeet / ReazonSpeech）は要求ごとに発話先頭からの累積 PCM 全体を毎回エンコードしている。この構造により、長い発話では GPU 使用率が張り付き、Self-Attention の活性値メモリ増加がピーク VRAM を押し上げる。

一方で、CPU 性能と GPU 余力のバランスはデプロイ環境や利用モード（`chat` / `sincro`）ごとに異なる。ユーザー要求に基づき、確定認識の品質を維持したまま発話中の GPU 負荷を抑えられるよう、**CPU 暫定（Kodama）併用・間隔制限付き GPU 暫定・従来 GPU 暫定**を環境変数で柔軟に切り替えられる仕組みを導入し、サーバーサイドの既定値を節約寄りへ整える。

## 完了条件（受け入れ条件）

- [x] **暫定処理モードと間隔制御の追加**:
    - [SpeechRecognizerNemoProcessArgument.py](../../../sincromisor-server/speech-recognizer-nemo/src/speech_recognizer_nemo/models/SpeechRecognizerNemoProcessArgument.py) に以下を追加し、不正値は明示的に起動失敗させる:
        - `--partial-mode` / `SINCRO_RECOGNIZER_PARTIAL_MODE`: `throttled`（既定、サーバー節約寄り）/ `cpu`（Kodama CPU 暫定＋GPU 確定）/ `gpu`（従来の毎要求 GPU 暫定）
        - `--partial-min-interval-ms` / `SINCRO_RECOGNIZER_PARTIAL_MIN_INTERVAL_MS`: `throttled` 時の GPU 暫定推論の最小間隔（正の整数、既定 `600` ms）
    - `throttled` 時、最小間隔内に到着した未確定要求（`confirmed=False`）では GPU 推論を行わず、同じ接続の直前暫定本文（初回は空文）で [audio-pipeline-websocket.md](../../../documents/design/contracts/audio-pipeline-websocket.md) に準拠した応答を返す。確定要求（`confirmed=True`）は間隔にかかわらず必ず即時 GPU 推論を実行する。
    - `cpu` 時、[speech-recognizer-gemma](../../../sincromisor-server/speech-recognizer-gemma/src/speech_recognizer_gemma/execution.py) の実績パターンにならい、未確定要求は接続ごとの `speech-recognizer-cpu`（Kodama、CPU 実行）で逐次認識し、確定要求では CPU 状態を解放したうえで全累積 PCM を GPU（Parakeet / ReazonSpeech）で確定認識＋既存の固有名詞補正・再デコードを行う。`cpu` 未選択時は Kodama モデルをロードしない。
- [x] **接続・取消・保存の既存契約維持**:
    - 既存の WebSocket 通信契約（受信 1 MiB / 累積 64 MiB 上限、未応答 1 件、空暫定許容、確定時のみ保存、例外・取消時の GPU テンソル参照解放）をすべて維持する。
    - 接続を跨いで暫定状態（前回本文・前回推論時刻・Kodama 状態）を共有せず、確定後および切断時に確実に初期化する。
- [x] **Compose・Dockerfile・設計文書の同期**:
    - `cpu` モード選択時に利用できる Kodama 資材の配置方針（`Docker/speech-recognizer-nemo/Dockerfile` への同梱または `SINCRO_CPU_RECOGNIZER_MODEL_DIR` 参照、ライセンス配置）を実装・同期し、`cpu` 指定時に資材が欠如している場合は起動時に失敗させる。
    - [compose/speech-recognizer.yml](../../../compose/speech-recognizer.yml)、[examples/compose.env](../../../examples/compose.env)、[speech-recognizer.md](../../../documents/design/backend/services/speech-recognizer.md)、[compose.md](../../../documents/design/infrastructure/compose.md) へ設定と環境別の推奨構成（`SINCRO_RECOGNIZER_LAYOUT=hybrid` / `cpu-chat` との使い分けを含む）を同期する。
- [x] **テストと動作確認**:
    - モデル不要の単体テスト（3 モードの設定検証、`throttled` の間隔スキップと確定即時実行、`cpu` の暫定 CPU／確定 GPU 分離と状態解放、接続分離・取消時回収）を追加し、`ruff` / `ty` / `pytest` を通過する。
    - 実モデル環境で `throttled` および `cpu` モードの動作と、従来 `gpu` モード比での発話中 GPU 推論回数の減少を確認する。

## 設計判断

- **環境差を吸収する 3 モード設計**: CPU に余裕がある環境は `cpu`（発話中 GPU 負荷 0）、CPU が弱い環境や暫定も Parakeet 品質を重視する環境は `throttled`（GPU 呼び出し回数とピーク負荷を抑制しつつ CPU 負荷も増やさない）、最大追従が必要な環境は `gpu` を 1 環境変数で切り替えられるようにする。
- **サーバーサイド既定値を `throttled` にする理由**: `cpu` はホスト CPU 性能への依存が大きく低スペック CPU 環境では逆に遅延・飽和を招きうる。既定を `throttled`（600 ms 間隔）とすることで、どの環境でも CPU 負荷を増やさず安全に発話中の GPU 推論回数を約 1/3 以下へ削減でき、CPU 余力のある環境では `cpu` へ簡単に切り替えられる。
- **確定品質と契約の非破壊**: 確定発話は常に GPU 認識器と既存の固有名詞補正を通るため、`chat` 応答品質や確定ログの精度を落とさない。Go（`sincro-rtc`）や `speech-extractor` の通信契約は変更しない。
- **前提タスク**: [Parakeet/NeMo音声認識のBF16省VRAM推論とCUDAメモリ回収を導入する](../task-261220051049-recognizer-nemo-bf16-and-cuda-memory/task.md) 完了後に着手し、設定境界とワーカー変更の競合を避ける。

## スコープ境界

- 対象
    - `sincromisor-server/speech-recognizer-nemo/`（設定、セッション状態、実行器連携、テスト）
    - `Docker/speech-recognizer-nemo/Dockerfile`、`compose/speech-recognizer.yml`、`examples/compose.env`
    - `documents/design/backend/services/speech-recognizer.md`、`documents/design/infrastructure/compose.md`
- 今回行わないこと
    - `speech-extractor` 側の `TurnState.PARTIAL` 変更や `sincro-rtc` のパイプライン契約変更
    - Parakeet 本体のストリーミング（cache-aware streaming）モデルへの差し替え
    - `SINCRO_RECOGNIZER_LAYOUT` の既定値 `current` の変更（`hybrid` / `cpu-chat` の案内強化に留める）

## 実装方針

- `ConfirmedRecognitionWorker.new_session()` で、現在は `self` を返していた実装（[confirmed_recognition.py](../../../sincromisor-server/speech-recognizer-nemo/src/speech_recognizer_nemo/confirmed_recognition.py#L51-L53)）を、接続固有の暫定状態（`throttled` の最終推論時刻・最終本文、または `cpu` 時の `CPUSession`）を保持する軽量セッションオブジェクトへ拡張する。
- `cpu` モードのセッション管理・取消・解放の順序は [execution.py](../../../sincromisor-server/speech-recognizer-gemma/src/speech_recognizer_gemma/execution.py) のパターンを再利用し、確定時に CPU 状態を解放してから GPU 推論へ進む。
- `speech-recognizer-nemo` の `pyproject.toml` に `speech-recognizer-cpu` 依存を追加する場合は、既存ロック整合性と他サービスへの非波及を確認する。

## テスト

- 静的検査・型検査・単体テスト:
    - `uv run --offline --locked --group dev ruff check sincromisor-server/speech-recognizer-nemo`
    - `uv run --offline --locked --group dev ruff format --check sincromisor-server/speech-recognizer-nemo`
    - `uv run --offline --locked --group dev --group speech-recognizer-nemo ty check sincromisor-server/speech-recognizer-nemo`
    - `uv run --offline --locked --group dev --group speech-recognizer-nemo pytest sincromisor-server/speech-recognizer-nemo/tests`
- Compose 構文確認:
    - `docker compose --env-file examples/compose.env -f compose.yml config --quiet`
- 実モデル確認:
    - 連続する暫定＋確定フレーム列を投入し、`gpu` / `throttled` / `cpu` 各モードで確定結果の一致と GPU 推論回数の削減を確認する。

## ドキュメント同期の要否

要。暫定処理モードの設定・既定値・環境別の選択指針（CPU 余力に応じた `cpu` / `throttled` / `gpu` および `SINCRO_RECOGNIZER_LAYOUT` との組み合わせ）を [speech-recognizer.md](../../../documents/design/backend/services/speech-recognizer.md)、[audio-pipeline-websocket.md](../../../documents/design/contracts/audio-pipeline-websocket.md)、[compose.md](../../../documents/design/infrastructure/compose.md)、[examples/compose.env](../../../examples/compose.env) へ同期した。

## 確認結果

- 静的検査・型検査・単体テスト:
    - 変更ファイルに対する `ruff check`（既存 PascalCase 規約の `N999` 除外）・`ruff format --check`: 0 件（合格）
    - `uv run --offline --locked --group dev --group speech-recognizer-nemo ty check sincromisor-server/speech-recognizer-nemo`: 合格
    - `uv run --offline --locked --group dev --group speech-recognizer-nemo pytest sincromisor-server/speech-recognizer-nemo/tests`: 156 passed
- Compose 構文確認:
    - `docker compose --env-file examples/compose.env -f compose.yml config --quiet`: 合格
- 実モデル確認（Parakeet BF16 CUDA + Kodama CPU、200 ms 間隔の累積 PCM フレーム列、`throttled` は 600 ms）:
    - 5.31 秒音声（26 暫定 + 1 確定）: GPU 暫定呼出し回数 `gpu=26` → `throttled=8`（約 69% 削減）→ `cpu=0`（100% 削減）。3 モードとも確定結果が完全一致。
    - 4.12 秒音声（20 暫定 + 1 確定）: GPU 暫定呼出し回数 `gpu=20` → `throttled=6`（70% 削減）→ `cpu=0`（100% 削減）。3 モードとも確定結果が完全一致。
- Codex 差分レビュー: P1 なし。指摘された Dockerfile の `kodama-assets` ステージ分離、`throttled` 間隔の実行時基準の文書明記、CPU 暫定実行中取消テスト追加、`nemo` + `cpu` 暫定時のスコア欠測契約追記、ライセンス配置先記述修正をすべて反映済み。
- 未実行事項: `Docker/speech-recognizer-nemo/Dockerfile` のフルコンテナビルドは巨大イメージ再構築を伴うため未実行（ステージ構成・依存・Compose 構文・実モデル推論で確認済み）。
