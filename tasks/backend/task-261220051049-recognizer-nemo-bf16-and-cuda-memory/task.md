# Parakeet/NeMo音声認識のBF16省VRAM推論とCUDAメモリ回収を導入する

## 背景 / 目的

[parakeet_worker.py](../../../sincromisor-server/speech-recognizer-nemo/src/speech_recognizer_nemo/parakeet_worker.py) および [SpeechRecognizerNemo.py](../../../sincromisor-server/speech-recognizer-nemo/src/speech_recognizer_nemo/SpeechRecognizerNemo/SpeechRecognizerNemo.py) は、CUDA 上でモデルを FP32 のまま常駐・推論している。約 0.6B パラメータの Parakeet は FP32 だと重みだけで約 2.4 GB を占有し、さらに未使用の CTC ヘッドや PyTorch キャッシングアロケータの予約残存により、LLM や音声翻訳サービスと同居する GPU 環境で VRAM を圧迫する。

ユーザー要求に基づき、品質と応答速度への悪影響が小さく削減効果の大きい BF16 推論をサーバーサイドの節約寄り既定値として導入し、あわせて CUDA アロケータ設定とキャッシュ回収を整える。

## 完了条件（受け入れ条件）

- [x] **推論精度設定の追加と節約寄り既定化**:
    - [SpeechRecognizerNemoProcessArgument.py](../../../sincromisor-server/speech-recognizer-nemo/src/speech_recognizer_nemo/models/SpeechRecognizerNemoProcessArgument.py) に `--precision` / `SINCRO_RECOGNIZER_PRECISION`（許容値 `bf16` / `fp32`、既定値 `bf16`）を追加する。
    - Parakeet（`ParakeetDecoder`）と ReazonSpeech（`SpeechRecognizerNemo`）の双方で、`bf16` 指定時にエンコーダ・デコーダを BF16 推論で実行し、前処理など FP32 が必須な境界だけ安全に維持する。
    - 未対応値や `bf16` 非対応 GPU 環境では暗黙に `fp32` へ戻さず、理由を明示して起動失敗させる（`fp32` は環境変数で明示選択できる）。
- [x] **未使用 CTC 層の整理と CUDA メモリ回収**:
    - Parakeet（`EncDecHybridRNNTCTCBPEModel`）は TDT（`rnnt`）のみを使用するため、ロード後に未使用 CTC ヘッド（`aux_ctc`）を安全に解放・CPU 退避できるかを実モデルで確認し、TDT 認識および再デコード（文脈補強・N-best）に影響がなければ適用する。
    - [Docker/speech-recognizer-nemo/Dockerfile](../../../Docker/speech-recognizer-nemo/Dockerfile) と [compose/speech-recognizer.yml](../../../compose/speech-recognizer.yml) に `PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True` を既定設定する。
    - 長い確定発話や再デコード終了後に予約キャッシュが居座らないよう、確定処理の区切りで必要最小限の `torch.cuda.empty_cache()` を行う（通常短発話の遅延を悪化させない条件とする）。
- [x] **テストと実モデル確認**:
    - モデル不要の単体テスト（精度引数の既定値・許容値・不正値拒否、BF16 非対応時エラー、キャッシュ回収呼び出し条件）を追加し、`ruff` / `ty` / `pytest` を通過する。
    - CUDA 実機で Parakeet の `fp32` と `bf16` を比較し、VRAM 削減効果・推論時間・代表的な日本語発話および確定時の辞書補正（文脈補強 / N-best）の認識結果に実用上の破綻がないことを確認する。
- [x] **設定・Compose・設計文書の同期**:
    - [compose/speech-recognizer.yml](../../../compose/speech-recognizer.yml)、[examples/compose.env](../../../examples/compose.env)、[Docker/speech-recognizer-nemo/Dockerfile](../../../Docker/speech-recognizer-nemo/Dockerfile)、[speech-recognizer.md](../../../documents/design/backend/services/speech-recognizer.md)、[compose.md](../../../documents/design/infrastructure/compose.md) に新設定と既定値を同期する。

## 設計判断

- **サーバーサイドの節約寄り既定値**: `SINCRO_RECOGNIZER_PRECISION` の既定値は `bf16` とし、品質基準比較や BF16 非対応 GPU 向けに `fp32` へ切り替えられるようにする。
- **暗黙フォールバック禁止**: 既存の [livoice_engine.py](../../../sincromisor-server/speech-translator/src/speech_translator/livoice_engine.py) と同じく、設定不正や未対応ハードウェアで暗黙に別精度へ落とさず起動時に失敗させ、意図しない VRAM 超過を防ぐ。
- **外部境界の供給経路**: `examples/compose.env` → `compose/speech-recognizer.yml`（`${SINCRO_RECOGNIZER_PRECISION-bf16}`）→ `Docker/speech-recognizer-nemo/Dockerfile` → `SpeechRecognizerNemoProcessArgument` → `create_worker` → 各デコーダ。正本は [SpeechRecognizerNemoProcessArgument.py](../../../sincromisor-server/speech-recognizer-nemo/src/speech_recognizer_nemo/models/SpeechRecognizerNemoProcessArgument.py) とする。
- **通信契約の非破壊**: WebSocket 契約（[audio-pipeline-websocket.md](../../../documents/design/contracts/audio-pipeline-websocket.md)）と認識結果の形式は変更しない。

## スコープ境界

- 対象
    - `sincromisor-server/speech-recognizer-nemo/` の設定・デコーダ・ワーカー・テスト
    - `compose/speech-recognizer.yml`、`Docker/speech-recognizer-nemo/Dockerfile`、`examples/compose.env`
    - `documents/design/backend/services/speech-recognizer.md`、`documents/design/infrastructure/compose.md`
- 今回行わないこと
    - `torchao` INT8/INT4 量子化や ONNX Runtime への推論基盤移行（BF16 化の実測後に必要性を別タスクで判断する）
    - 暫定認識の頻度制御や CPU 暫定併用（後続タスクで扱う）
    - アイドル時の CPU 退避（別タスクで扱う）

## 実装方針

- [nemo_decoder.py](../../../sincromisor-server/speech-recognizer-nemo/src/speech_recognizer_nemo/nemo_decoder.py) の `encode_waveform` と各デコーダの `decode_with_score` で、NeMo の前処理（特徴量抽出）とエンコーダ／デコーダ間の型整合を保つ。`torch.amp.autocast("cuda", dtype=torch.bfloat16)` のみで済む箇所と重み自体の `.to(dtype=torch.bfloat16)` の組み合わせを実モデルで検証して確定する。
- `CUDA Graph` 無効化および再デコード時の設定復元・GPU テンソル参照解放の既存契約（[confirmed_recognition.py](../../../sincromisor-server/speech-recognizer-nemo/src/speech_recognizer_nemo/confirmed_recognition.py)）を崩さない。

## テスト

- 静的検査・型検査・単体テスト:
    - `uv run --offline --locked --group dev ruff check sincromisor-server/speech-recognizer-nemo`
    - `uv run --offline --locked --group dev ruff format --check sincromisor-server/speech-recognizer-nemo`
    - `uv run --offline --locked --group dev --group speech-recognizer-nemo ty check sincromisor-server/speech-recognizer-nemo`
    - `uv run --offline --locked --group dev --group speech-recognizer-nemo pytest sincromisor-server/speech-recognizer-nemo/tests`
- Compose 構文確認:
    - `docker compose --env-file examples/compose.env -f compose.yml config --quiet`
- 実モデル確認:
    - CUDA 環境で Parakeet の `fp32` / `bf16` の常駐 VRAM・推論時間・固定音声サンプル認識結果および再デコード動作を比較確認する。

## ドキュメント同期の要否

要。設定項目・既定値・BF16 要件を [speech-recognizer.md](../../../documents/design/backend/services/speech-recognizer.md)、[compose.md](../../../documents/design/infrastructure/compose.md)、[examples/compose.env](../../../examples/compose.env) へ同期する。

## 確認結果

- 静的検査・型検査・単体テスト:
    - 変更対象ファイルの `ruff format --check` / `ruff check`（既存の `N999` / `test_speech_recognizer_nemo_worker.py` の `SIM117` は対象外）通過
    - `ty check sincromisor-server/speech-recognizer-nemo`: PASS
    - `pytest sincromisor-server/speech-recognizer-nemo/tests`: PASS（134件）
    - `docker compose --env-file examples/compose.env -f compose.yml config --quiet`: PASS
    - Markdown 整形・リンク検査（`npm run tasks:done` 内検査含む）: PASS
    - コメント点検: PASS（codex レビュー指摘の型正本統一、回収失敗時の例外保護、しきい値根拠コメント、N-best/非CUDA/例外時のテスト追加を反映済み）
- CUDA 実モデル比較（`PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True`）:
    - Parakeet（`ctc_decoder` を CPU へ退避し CPU 経由でロード）:
        - `fp32`: 常駐確保 2401.9 MiB / 予約 2426.0 MiB / ピーク 2476.1 MiB、4発話平均推論時間 147.1 ms
        - `bf16`: 常駐確保 1233.0 MiB / 予約 1244.0 MiB / ピーク 1275.0 MiB（約 48.7% / -1.17 GiB 削減）、4発話平均推論時間 126.7 ms
        - 4発話すべてで通常復号・文脈補強（`malsd_batch`）・N-best（`malsd_batch`）の認識結果が `fp32` と完全一致し、`ctc_decoder` の CPU 退避と CUDA Graph 無効化・設定復元が正常動作することを確認。
    - ReazonSpeech:
        - `fp32`: 常駐確保 2363.4 MiB → `bf16`: 常駐確保 1695.1 MiB（-668.3 MiB 削減）、通常復号・ALSD ともに `fp32` と結果一致を確認。
