# 音声認識の確定再デコード・精度量子化・アイドル退避スケジューラの責務分離

## 背景 / 目的

ここ10日間の BF16 推論・torchao INT8 量子化・CPU 暫定併用・アイドル CPU 退避・先読み GPU 復帰の追加により、`sincro-recognizer` と `speech-recognizer-nemo` の主要ファイルが [コード構造ルール](../../../documents/rules/code-structure.md) の閾値と [Pythonコーディング規約](../../../documents/rules/coding-py.md) を超過している。

- `sincro-recognizer/src/sincro_recognizer/recognizer_execution.py`（392物理行 / 313コード行）に推論キュー制御とスレッドタイマー駆動のアイドル退避/先読み状態機械が混在し、`recognize` がネスト5段、`__init__` が引数6個、`assert` が残存している。
- `speech-recognizer-nemo/src/speech_recognizer_nemo/nemo_decoder.py`（429物理行 / 305コード行）に精度/量子化処理とデコーダ本体が混在し、`apply_decoder_precision` が引数6個・ネスト6段、decoding config 引数が6個リレーされている。
- `speech-recognizer-nemo/src/speech_recognizer_nemo/confirmed_recognition.py`（599物理行 / 488コード行）に再デコード救済（`__apply_confirmed_nbest_reranking` 121コード行、`__apply_confirmed_context_biasing` 87コード行）と退避/復帰計測ログが混在し、`dict[str, Any]` が残存している。
- `speech-recognizer-nemo/SpeechRecognizerNemoProcess.py` の `start()` が97コード行・4クロージャ＋`execution_ref` 参照ボックスを抱え、`create_worker` に日本語例外メッセージが残っている。

振る舞いと公開契約を維持したまま責務分離と型・例外の規約準拠を行う。

## 完了条件（受け入れ条件）

- [ ] `recognizer_execution.py` からアイドル退避・先読みスケジューラ（`IdleOffloadScheduler` / `IdleLifecycleConfig`）を専用モジュールへ分離し、残存 `assert` を明示ガードへ置換する。
- [ ] `nemo_decoder.py` から精度・torchao INT8 量子化処理（`nemo_precision.py`）と `DecodingOverride` を分離し、`apply_decoder_precision` のネストを解消する。
- [ ] `confirmed_recognition.py` から確定再デコード・trace 生成を別モジュール（`confirmed_redecode.py`）へ分離し、退避/復帰ログ重複と `Any` の使用を解消する。
- [ ] `SpeechRecognizerNemoProcess.py` の `start()` を補助メソッドへ分割し、`execution_ref` 参照ボックスと日本語例外メッセージを解消する。
- [ ] 変更対象ファイルに対し `ruff check`・`ruff format --check`・`ty check` および `sincro-recognizer`・`speech-recognizer-nemo` の既存 pytest 群がすべて通過する。

## 設計判断

- `sincro-recognizer` は PyTorch 非依存の共通実行基盤であるため、PyTorch/torchao 依存を `sincro-recognizer` 側へ持ち込まない。
- `ParakeetWorker` / `SpeechRecognizerNemoWorker` がオーバーライドしている基底クラスのフック契約（`_build_postprocess_trace`、`_biasing_phrases`、`_biasing_result` など）を維持する。

## スコープ境界

- 対象: `sincromisor-server/sincro-recognizer/src/sincro_recognizer/`、`sincromisor-server/speech-recognizer-nemo/src/speech_recognizer_nemo/`、`sincromisor-server/speech-recognizer-nemo/SpeechRecognizerNemoProcess.py`、および内部import変更に伴うテストの最小修正。
- 対象外: HTTP/WebSocket契約・設定値・認識アルゴリズムやスコア判定基準の変更。

## 実装方針

- `sincro_recognizer/idle_scheduler.py` を新設し、アイドルタイマー・世代・prewarm/offload 重複抑止フラグをカプセル化する。
- `speech_recognizer_nemo/nemo_precision.py` へ精度検証・BF16/INT8層単位適用を移し、子モジュール配置を補助関数へ分割してネストを平坦化する。
- `speech_recognizer_nemo/confirmed_redecode.py` へ context biasing・N-best reranking・trace 構築を切り出し、各処理を60コード行以内に収める。

## テスト

- `uv run --group dev ruff check sincromisor-server/sincro-recognizer sincromisor-server/speech-recognizer-nemo`
- `uv run --group dev ruff format --check sincromisor-server/sincro-recognizer sincromisor-server/speech-recognizer-nemo`
- `uv run --group dev --group speech-recognizer-nemo ty check sincromisor-server/sincro-recognizer sincromisor-server/speech-recognizer-nemo`
- `uv run --group dev --group speech-recognizer-nemo pytest sincromisor-server/sincro-recognizer/tests sincromisor-server/speech-recognizer-nemo/tests`

## ドキュメント同期の要否

公開API・通信契約・設定項目を変更しない内部構造整理のため、設計文書の更新は不要。
