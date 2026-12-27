# speech-translatorのGPU復帰ロールバックと待機キャンセル時退避タイマー・VRAM設定を修正する

## 背景 / 目的

リアルタイム音声翻訳（`speech-translator`）の監査で、GPU 退避・復帰と VRAM 断片化抑止に関する以下の不具合・設定漏れが見つかった。

1. `SessionWorker._open()` が `self._engine.ensure_ready()` を呼んだ直後に `self._engine.open(request)` を呼んでいるため、`LIVoiceEngine.open()` 内の `restored = self.ensure_ready()` が本番経路では常に `False` になり、GPU 復帰直後の `_make_session()` 失敗（OOM 等）時の CPU ロールバックがデッドコード化している。
2. `TranslatorWorker.session()` で後続セッションが `_waiting_sessions += 1` して待機中に先行 `prewarm` や前セッションが終了すると、先行側は `_waiting_sessions > 0` のためアイドル退避タイマーを張らない。その直後に待機セッションがキャンセルや `TranslatorBusyError` でロック未取得のまま離脱すると、タイマーが再武装されず 8〜15 GiB の VRAM が解放されない。
3. 実機検証条件および `speech-recognizer` と異なり、`Docker/speech-translator/Dockerfile` と `compose/speech-translator.yml` に `PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True` が未設定。

## 完了条件（受け入れ条件）

- [x] `SessionWorker._open()` と `LIVoiceEngine.open()` の `ensure_ready()` 重複呼び出しを解消し、本番ワーカー経由で GPU 復帰直後の `open()` / `_make_session()` が失敗した際に CPU ロールバックが実際に実行されることを単体テストで検証する。
- [x] `TranslatorWorker.session()` の待機離脱 `finally` で、ロック未取得かつ `self._waiting_sessions == 0 and not self._lock.locked()` の場合に `_arm_idle_timer()` を再武装するように修正し、待機キャンセル・ビジー離脱時の単体テストで検証する。
- [x] `Docker/speech-translator/Dockerfile` と `compose/speech-translator.yml` に `PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True` を追加する。
- [x] `documents/design/backend/services/speech-translator.md` を同期する（`PYTORCH_CUDA_ALLOC_CONF` および `/statuses` 起動準備完了後待受の実態整合を含む）。

## 変更範囲

- `sincromisor-server/speech-translator/src/speech_translator/worker.py`
- `sincromisor-server/speech-translator/src/speech_translator/livoice_engine.py`（必要な場合）
- `sincromisor-server/speech-translator/tests/`
- `Docker/speech-translator/Dockerfile`
- `compose/speech-translator.yml`
- `documents/design/backend/services/speech-translator.md`

## 確認方法

- `uv run --group dev --group speech-translator pytest sincromisor-server/speech-translator/tests`
- `uv run --group dev ruff check sincromisor-server/speech-translator`
- `npm run infra:test`
- `npm run tasks:check:structure`
- `npm run check:md`

## 関連

- 関連タスク: [speech-translatorアイドル時CPU退避](../../realtime-translate/task-261220055500-speech-translator-idle-cpu-offload/task.md)、[speech-translator構造リファクタリング](../../realtime-translate/task-261220182338-refactor-speech-translator-structure/task.md)

## 確認結果

- speech-translator 全試験82件通過、実モデルを必要とする試験1件はスキップ。追加修正後の対象試験56件通過、同1件スキップ。
- Ruff、インフラ単体テスト20件、構造検査、Markdown 検査は通過。
- コメント点検: PASS。復帰処理の所有境界、待機者離脱後の退避予約を明記した。
