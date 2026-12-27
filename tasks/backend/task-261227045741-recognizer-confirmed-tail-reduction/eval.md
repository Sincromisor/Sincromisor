# 評価: task-261227045741-recognizer-confirmed-tail-reduction

## 判定

PASS

## 根拠

### 実行した検証

- `uv run --group dev ruff check` / `ruff format --check`（`sincro-recognizer` / `speech-recognizer-nemo` / `speech-recognizer-cpu`）: 通過
- `uv run --group dev --group speech-recognizer-nemo --group sincro-recognizer ty check sincromisor-server/sincro-recognizer/src/ sincromisor-server/speech-recognizer-nemo/src/`: 通過
- `uv run --group dev --group speech-recognizer-cpu --group sincro-recognizer ty check sincromisor-server/speech-recognizer-cpu/src/`: 通過
- `uv run --group dev --group sincro-recognizer pytest sincromisor-server/sincro-recognizer/tests/ -q`: 68 passed
- `uv run --group dev --group speech-recognizer-cpu pytest sincromisor-server/speech-recognizer-cpu/tests/ -q`: 3 passed
- `uv run --group dev --group speech-recognizer-nemo pytest sincromisor-server/speech-recognizer-nemo/tests/ -q`: 107 passed
- `npm run tasks:check:structure`: `backend-structure: strict=9, warnings=0, failures=0`
- `npm run tasks:fixlinks -- --check`: 通過
- `node_modules/.bin/prettier --check`（変更設計文書 2 件・`task.md`）: 通過

### 受け入れ条件・重点観点の確認結果

1. **確定時テール遅延削減・発話再開時の無効化・精度と契約整合**
    - [confirmed_tail_cache.py](../../../sincromisor-server/speech-recognizer-nemo/src/speech_recognizer_nemo/confirmed_tail_cache.py) と [confirmed_snapshot_reuse.py](../../../sincromisor-server/speech-recognizer-nemo/src/speech_recognizer_nemo/confirmed_snapshot_reuse.py) により、BLAKE2b 接頭辞一致かつ 20ms 窓ごとの厳格無音判定（`peak <= 256`, `rms <= 64`, 上限 4 秒）を満たす確定要求だけを再エンコードなしで昇格し、発話再開で新有音が追加された場合はキャッシュを無効化して通常確定認識へフォールバックすることを確認した。
    - [parakeet_worker.py](../../../sincromisor-server/speech-recognizer-nemo/src/speech_recognizer_nemo/parakeet_worker.py) は応答本文のスコアを `None` へ揃えつつスナップショット内部へ数値スコアを保持し、保留語がある場合だけ CPU 退避エンコードを `ensure_on_cuda()` 後に一時復元して既存の文脈補強・N-best 再デコードを実行する。スキップ時の trace 構造も通常確定経路と一致する。
    - 過剰末尾無音トリミングはモデル入力ビューのみ短縮し、`spe_result.voice` 自体を書き換えないため、`RecognitionStorage` へ完全な累積 PCM を 1 回だけ渡す契約は維持されている。
2. **GPU テンソル非保持・VRAM 解放保証**
    - 再デコード用の中間表現は `detach().to(device="cpu", copy=True)` で GPU 参照を切り離し、各推論・再デコード経路の `finally` で `del encoded` と例外時の `clear_frames` を実行するため、要求をまたぐ GPU テンソル参照の保持はない。
    - 再評価で [confirmed_snapshot_reuse.py](../../../sincromisor-server/speech-recognizer-nemo/src/speech_recognizer_nemo/confirmed_snapshot_reuse.py) の `confirm_from_snapshot` が `fallback_recognize` へ委譲しない全確定経路の `finally` で `ctx.maybe_clear_cuda_cache(True, int(spe_result.voice.size), redecode_tracker.executed)` を呼び出すことを確認した（`_apply_postprocess_with_redecode` で `del encoded` 済み）。これにより、10 秒以上の長発話が再デコードなしの再利用で確定した場合も 128 MiB 以上の未使用 CUDA 予約キャッシュ回収契約が維持される。[test_confirmed_tail_reduction.py](../../../sincromisor-server/speech-recognizer-nemo/tests/test_confirmed_tail_reduction.py) の回帰テストでも検証済み。
    - [partial_session.py](../../../sincromisor-server/speech-recognizer-nemo/src/speech_recognizer_nemo/partial_session.py) の `_recognize_gpu_partial` も例外時に `clear_frames` と `self._tail_snapshot = None` を実行し、`throttled` / `preconfirm` と一貫して解放されることを確認した。
3. **先行認識タスクのキャンセル・例外・切断・過負荷縮退**
    - [idle_scheduler.py](../../../sincromisor-server/sincro-recognizer/src/sincro_recognizer/idle_scheduler.py) と [recognizer_execution.py](../../../sincromisor-server/sincro-recognizer/src/sincro_recognizer/recognizer_execution.py) で、一方向のロック順序（`_admission_lock` → `_idle_scheduler._lock`）のもと、主実行スレッドビジー・退避中・枠満杯時は `primary_preconfirm` をスキップして通常確定へ縮退すること、[recognition_input.py](../../../sincromisor-server/sincro-recognizer/src/sincro_recognizer/recognition_input.py) が独立コピーを渡すことを確認した。
    - 再評価で [recognition_connection.py](../../../sincromisor-server/sincro-recognizer/src/sincro_recognizer/recognition_connection.py) の `_cancel_preconfirm` が `asyncio.gather` と `while not cleanup.done(): await asyncio.shield(cleanup)` により重複キャンセルへ耐えることを実装および [test_preconfirm_execution.py](../../../sincromisor-server/sincro-recognizer/tests/test_preconfirm_execution.py) の回帰テストで確認し、開始済み推論の完了回収・`session.close()` 完遂・タスク残存ゼロを検証した。
4. **3 モード両立・Kodama 互換・診断ログ・文書・コメント・公開境界**
    - `partial_mode=cpu` では `needs_preconfirm` / `preconfirm` が動作せず、発話中の GPU 負荷 0 と既存の 1 回限り `prewarm` 予約が保たれる。`SpeechRecognizerCPU`（Kodama）との共通契約も維持されている。
    - `recognition_execution` ログ拡張、設計文書（[speech-recognizer.md](../../../documents/design/backend/services/speech-recognizer.md)、[logging.md](../../../documents/design/infrastructure/logging.md)）の同期、コメント品質（[source-comments.md](../../../documents/rules/source-comments.md)）、Markdown 規約（[coding-md.md](../../../documents/rules/coding-md.md)）、公開境界（[publication-boundary.md](../../publication-boundary.md)）のいずれも適合している。

## 残課題

なし

- 任意確認の未実行事項（PASS を妨げない環境制約）: 実 GPU 環境での Parakeet 実モデル（`bf16` / `int8`）を用いた確定前後レイテンシおよび VRAM の実測はローカル単体テスト環境では未実行である。
