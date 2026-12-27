# 評価: task-261227104902-recognizer-cpu-partial-executor-isolation

## 判定

PASS

## 根拠

- 受け入れ条件 1（実行器分離とレーン振り分け）: `RecognizerExecution` に `ThreadPoolExecutor(max_workers=1, thread_name_prefix="asr-cpu-partial")` を分離し、`PartialRecognitionSession.uses_cpu_partial_executor` が `mode == "cpu"` かつ `not request.confirmed` の要求だけを `cpu_partial` レーンへ振り分ける実装と単体テスト（`test_cpu_partial_lane_is_serial_and_independent_of_primary`）を確認した。
- 受け入れ条件 2（GPU 確定認識と先読み復帰の非ブロック並列実行）: `cpu_partial` レーンを `IdleOffloadScheduler` の `begin_request` / `end_request` から除外することで、CPU 暫定実行中や `on_cpu_partial_start` フック実行中でも別接続の確定 GPU 認識と `schedule_prewarm` が主実行スレッド（`asr_`）上で完了することを実装とテスト（`test_cpu_partial_lane_is_serial_and_independent_of_primary`、`test_cpu_partial_hook_and_execution_close_drain`、`test_cpu_partial_prewarms_offloaded_gpu_and_rearms_idle_timer`）で確認した。
- 受け入れ条件 3（CPU 暫定の直列化・共通受付上限・取消回収）: CPU 暫定専用実行器は `max_workers=1` に固定され、両実行器が `BoundedSemaphore(max_pending)`（既定 32）を共有する。未開始取消時は `inputs.pop()` で PCM 参照を即時解放しつつキュー回収まで枠を保持し、開始済み取消時は `_drain_started_inference` で完了まで待機する契約が維持されている。
- 受け入れ条件 4（ロック境界・終了順序・既存モード互換）:
    - `PartialRecognitionSession` は推論・発話切替・`_reset_utterance_state`・`close()` を接続固有ロック `self._lock` で保護し、`on_cpu_partial_start` の呼び出しはロック解放後に `_trigger_prewarm` で行う。フック失敗時の `_prewarm_hook_failed` 記録は `self._cpu_session is cpu_session` を再確認するため、通知中の確定・切断・次発話切替で状態を汚染しない。
    - ロック取得順は `_admission_lock -> _idle_scheduler._lock` の一方向であり、`PartialRecognitionSession._lock` は他ロックをネスト取得しないためデッドロックの循環がない。
    - `RecognizerExecution.close()` は `_admission_lock` 内で新規受付停止とタイマー停止・回収（`close_and_join_timers`）を行った後、ロック外で `_cpu_partial_executor.shutdown(wait=True)` により CPU 暫定と先読み予約をすべて完了回収し、最後に主実行器上で `self.worker = None` を実行する順序になっている。
    - `throttled` / `gpu` モードおよび `uses_cpu_partial_executor` 未定義の `SpeechRecognizerCPU` 単独サービスは従来どおり `primary` レーンで動作する。
- 受け入れ条件 5（構造化ログ互換）: `recognition_execution` に `execution_lane`（`primary` / `cpu_partial`）を追加し、本文・音声を含めず既存項目をすべて維持していることを `test_wait_and_execution_timing` および `test_cpu_partial_lane_is_serial_and_independent_of_primary` で確認した。
- 受け入れ条件 6（設計文書同期）: [speech-recognizer.md](../../../documents/design/backend/services/speech-recognizer.md) と [logging.md](../../../documents/design/infrastructure/logging.md) が実行スレッド構成・アイドル退避条件・終了回収順序・`execution_lane` の実装と一致している。
- 確認コマンド実行結果:
    - `ruff check` / `ruff format --check`（`sincro-recognizer`、`speech-recognizer-nemo`）: 通過。
    - `ty check`（`sincro-recognizer/src`、`speech-recognizer-cpu/src`、`speech-recognizer-nemo/src/speech_recognizer_nemo/partial_session.py`）: 通過。
    - `pytest`（`sincro-recognizer/tests`、`speech-recognizer-cpu/tests`: 67 passed、`speech-recognizer-nemo/tests/test_partial_session.py` / `test_idle_cpu_offload.py`: 28 passed、計 95 passed）: 通過。
    - `npm run tasks:check:structure`: 通過（`backend-structure: strict=4, warnings=0, failures=0`）。
    - Prettier 検査（`speech-recognizer.md`、`logging.md`、`task.md`）、`npm run tasks:fixlinks -- --check`、`npm run tasks:check`: すべて通過。
- 規約・コメント品質・公開範囲:
    - `documents/rules/source-comments.md`: 変更した 4 ファイル（`recognizer_execution.py`、`recognizer_worker.py`、`partial_session.py`、`SpeechRecognizerNemoProcessArgument.py`）および変更理解範囲について、スレッド並列度・ロックの保護対象・GPU 稼働カウント分離・終了回収順序の理由が単体で読める日本語で整理されており、古い記述や不適切なコメントは残っていない。
    - `documents/rules/code-structure.md`、`documents/rules/coding-md.md`、`tasks/publication-boundary.md`: 構造上限、Markdown の常体・日本語表記・リンク整合、公開境界のいずれも違反なし。

## 残課題

- なし
