# partial_mode=cpuのCPU暫定認識を確定GPU推論スレッドから分離する

## 背景 / 目的

[音声パイプラインの1ターン実測タイムライン分析](../../performance/task-261227045735-voice-pipeline-critical-path-analysis/task.md)の同時 2 セッション実測（B2: `int8` + `SINCRO_RECOGNIZER_PARTIAL_MODE=cpu`）において、`partial_mode=cpu` で発話中の GPU 負荷が 0 であるにもかかわらず、確定時 GPU 認識に `queue_wait_ms` 最大 1,073.6 ms・Go 側保留 `pending_ms` 最大 1,215.0 ms の待ちが発生することを確認した。

原因は、[RecognizerExecution](../../../sincromisor-server/sincro-recognizer/src/sincro_recognizer/recognizer_execution.py) が単一の `ThreadPoolExecutor(max_workers=1)` で全要求を直列化しており、[PartialRecognitionSession](../../../sincromisor-server/speech-recognizer-nemo/src/speech_recognizer_nemo/partial_session.py) の Kodama CPU 暫定認識（1 ターン 2.4〜7.2 秒）が Parakeet GPU 確定認識や先読み `prewarm` と同じ単一スレッドを占有しているためである。

本タスクでは、`partial_mode=cpu` の CPU 暫定認識を確定 GPU 推論スレッドから独立した有界の単一スレッド実行器へ分離し、CPU 資源を過度に増やさずに複数接続時の確定 STT 待ちを解消する。

## 完了条件（受け入れ条件）

- [x] `RecognizerExecution` に CPU 暫定認識専用の単一スレッド実行器（`max_workers=1`、`thread_name_prefix="asr-cpu-partial"`）を分離し、`PartialRecognitionSession` が `partial_mode="cpu"` かつ未確定（`confirmed=False`）の要求だけ同専用レーンで実行できるようにする。
- [x] 別接続で CPU 暫定認識が実行中でも、確定 GPU 認識（`confirmed=True`）および `on_cpu_partial_start` からの GPU 先読み復帰（`schedule_prewarm`）が CPU 暫定の完了を待たずに GPU 推論スレッドで実行できること。
- [x] CPU 暫定認識同士は `max_workers=1` で直列実行を維持し、同時接続増加時に Kodama 並列実行で Smart Turn や CPU 版 VOICEVOX を圧迫しないこと。また、既存の受付上限（`max_pending=32`）と取消時の実行回収契約を維持すること。
- [x] 同一接続における発話切替・確定・切断・例外時の `_cpu_session` 解放と `close()` をスレッド安全に保護し、`RecognizerExecution.close()` では CPU 暫定スレッドの回収完了後に共有モデルを解放すること。`throttled` / `gpu` モードおよび `SpeechRecognizerCPU` 単独サービスの動作を変えないこと。
- [x] `recognition_execution` 構造化ログに実行レーンを示す `execution_lane`（`primary` / `cpu_partial`）を追加し、本文・音声を含めず既存項目との互換を保つこと。
- [x] [speech-recognizer.md](../../../documents/design/backend/services/speech-recognizer.md) と [logging.md](../../../documents/design/infrastructure/logging.md) を同期すること。

## 設計判断

- WebSocket / MessagePack 契約（`sincro-models`）および環境変数は変更しない。
- CPU 暫定専用実行器の並列度は `1` に固定する（Kodama は 1 推論あたり ONNX `intra_op_num_threads=4` を使用するため、並列化による他 CPU サービスへの干渉を避ける）。
- CPU 暫定要求は GPU モデルへ触れないため、`IdleOffloadScheduler` の GPU 稼働カウント（`begin_request` / `end_request`）を占有せず、クローズ判定と受付枠（`capacity`）だけを共有する。これにより発話開始時の `schedule_prewarm` が GPU 側で即時並列実行でき、発話中に退避が発生した場合も既存の再先読み判定（`is_offloaded_to_cpu`）が機能する。

## スコープ境界

- 対象: `sincromisor-server/sincro-recognizer/`、`sincromisor-server/speech-recognizer-nemo/`、`sincromisor-server/speech-recognizer-cpu/`（回帰確認）、単体テスト、設計文書同期。
- 今回行わないこと: 確定時 STT テール削減（別タスク）、`SpeechRecognizerCPU` の並列化、Kodama スレッド数の変更。

## 実装方針

- [recognizer_execution.py](../../../sincromisor-server/sincro-recognizer/src/sincro_recognizer/recognizer_execution.py) に CPU 暫定専用の `ThreadPoolExecutor(max_workers=1)` を追加し、`session` の判定メソッド（`uses_cpu_partial_executor(request)`、未定義時は `False`）でレーンを振り分ける。構造上限（300 行）に収めるため責務が膨らむ場合は補助関数を整理する。
- [partial_session.py](../../../sincromisor-server/speech-recognizer-nemo/src/speech_recognizer_nemo/partial_session.py) に `uses_cpu_partial_executor` と接続固有ロックを追加し、`on_cpu_partial_start` フックはロック外で呼び出す。

## テスト

- `sincro-recognizer`、`speech-recognizer-nemo`、`speech-recognizer-cpu` で `ruff check`、`ruff format --check`、`ty check`、`pytest` を実行する。
- 追加テストで以下を検証する:
    - CPU 暫定実行中に別セッションの確定 GPU 認識がブロックされず完了すること。
    - CPU 暫定実行中でも `schedule_prewarm` が GPU スレッド上で並列実行できること。
    - CPU 暫定同士は同時 1 実行に制限されること。
    - 取消・`close()`・`_cpu_session` 解放・`execution_lane` ログ出力（`primary` / `cpu_partial`）・既存 `throttled` / `gpu` モード回帰なし。
- `npm run tasks:check:structure`、Prettier、`npm run tasks:fixlinks -- --check` を実行する。

## ドキュメント同期の要否

要。実行スレッド構成と `recognition_execution` ログ項目が変わるため、[speech-recognizer.md](../../../documents/design/backend/services/speech-recognizer.md) と [logging.md](../../../documents/design/infrastructure/logging.md) を同期する。

## 関連

- 依存タスク: [1ターン実測タイムライン分析](../../performance/task-261227045735-voice-pipeline-critical-path-analysis/task.md)
- 関連タスク: [確定時STTテール削減](../task-261227045741-recognizer-confirmed-tail-reduction/task.md)

## 確認結果

- `ruff check` / `ruff format --check`（`sincro-recognizer`、`speech-recognizer-nemo`）: 通過。
- `ty check`（`sincro-recognizer`、`speech-recognizer-cpu`、`speech-recognizer-nemo/partial_session.py`）: 通過。
- `pytest`（`sincro-recognizer`、`speech-recognizer-nemo` の `test_partial_session.py` / `test_idle_cpu_offload.py`、`speech-recognizer-cpu`）: 95 passed。
- `npm run tasks:check:structure`: 通過（本番 Python 変更ファイルすべてハード上限内・失敗 0）。
- Prettier 検査（`speech-recognizer.md`、`logging.md`、`task.md`）および `npm run tasks:fixlinks -- --check`: 通過。
- コメント点検: PASS。独立評価（[eval.md](eval.md)）: PASS。
