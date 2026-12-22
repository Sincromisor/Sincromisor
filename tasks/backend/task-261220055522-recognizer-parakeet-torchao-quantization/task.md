# Parakeetのtorchao重み量子化を比較評価し省VRAM精度オプションを組み込む

## 背景 / 目的

[Parakeet/NeMo音声認識のBF16省VRAM推論とCUDAメモリ回収を導入する](../task-261220051049-recognizer-nemo-bf16-and-cuda-memory/task.md) で Parakeet（約 0.6B）の重み VRAM を FP32 約 2.4 GB から BF16 約 1.2 GB へ半減できるが、LLM や `speech-translator` と単一 GPU 上で常駐同居する場合はさらに数百 MB の削減が効く。

すでに `speech-translator`（[livoice_engine.py](../../../sincromisor-server/speech-translator/src/speech_translator/livoice_engine.py)）で採用実績のある `torchao` weight-only 量子化（INT8 / INT4）を Parakeet の Conformer Encoder 線形層へ適用すれば、NeMo の TDT デコーダや固有名詞の文脈補強（`malsd_batch`）・N-best 再デコードといった既存機能と認識品質を維持したまま重み VRAM を約 0.6〜0.8 GB 帯へ圧縮できる見込みがある。

本タスクでは BF16 を対照群として `torchao` weight-only 量子化（INT8、必要に応じ INT4）の VRAM・推論速度・日本語認識品質・再デコード整合を比較評価し、実用上の劣化がなく有効な方式があれば `SINCRO_RECOGNIZER_PRECISION` の選択肢として組み込む（採用基準を満たさない場合は依存を増やさず不採用記録を残して閉じる）。

## 完了条件（受け入れ条件）

- [x] **BF16 を対照群とした比較評価の実施と採否決定**:
    - 固定リビジョンの Parakeet 実モデル（`dena-ai/parakeet-tdt_ctc-0.6b-ja-dialogue`）と同一の日本語音声群（短発話・長発話・固有名詞を含む代表的な境界例）を用い、以下を比較計測して結果を本タスクへ記録する:
        - 対照群: `bf16`
        - 評価候補: `int8`（Conformer Encoder 線形層の `torchao` weight-only INT8）、および必要に応じて `int4`（`TILE_PACKED_TO_4D` / `TINYGEMM`、`group_size=128` 整合層のみ）
    - 比較軸は「常駐・推論ピーク VRAM（PyTorch 予約・割当と `nvidia-smi`）」「推論時間（通常 TDT 復号および `malsd_batch` 再デコード）」「通常認識・固有名詞辞書補正・文脈補強・N-best 再デコードのテキスト品質」とする。
    - 明確な認識品質劣化・遅延悪化・再デコード破綻がある方式は採用しない。特定 1 例だけの確認や再デコード未確認のまま採用判断しない。
- [x] **採用方式の組み込み（採択時のみ）**:
    - 採用基準を満たした方式を [SpeechRecognizerNemoProcessArgument.py](../../../sincromisor-server/speech-recognizer-nemo/src/speech_recognizer_nemo/models/SpeechRecognizerNemoProcessArgument.py) の `SINCRO_RECOGNIZER_PRECISION` / `--precision` の追加選択肢（例: `int8`）として組み込む。
    - 量子化対象の層選定・層単位 GPU 転送（起動時 OOM 回避）・`torchao` 欠如や未整列層での暗黙フォールバック禁止の方針を [parakeet_worker.py](../../../sincromisor-server/speech-recognizer-nemo/src/speech_recognizer_nemo/parakeet_worker.py) へ実装する。
    - 品質劣化が実質なく推論速度も維持できる場合に限りサーバーサイド節約寄り既定値への引き上げを検討し、速度低下や精度差がわずかでもある場合は `bf16` 既定のままオプトイン選択肢とする（判断根拠を本タスクへ明記する）。
    - `torchao` 依存の追加は `speech-recognizer-nemo` グループに限定し、CPU 認識器など他サービスへ波及させない。
- [x] **テストと設定・設計文書の同期（採択時のみ）**:
    - モデル不要の単体テスト（精度指定検証、量子化フィルタ、依存欠如時エラー）を追加し、`ruff` / `ty` / `pytest` を通過する。
    - [compose/speech-recognizer.yml](../../../compose/speech-recognizer.yml)、[examples/compose.env](../../../examples/compose.env)、[Docker/speech-recognizer-nemo/Dockerfile](../../../Docker/speech-recognizer-nemo/Dockerfile)、[speech-recognizer.md](../../../documents/design/backend/services/speech-recognizer.md)、[compose.md](../../../documents/design/infrastructure/compose.md) に新選択肢・実測 VRAM・推奨用途を同期する。

## 設計判断

- **前提タスク**: [Parakeet/NeMo音声認識のBF16省VRAM推論とCUDAメモリ回収を導入する](../task-261220051049-recognizer-nemo-bf16-and-cuda-memory/task.md) の完了後に着手し、BF16 との純増減を正確に評価する。
- **既存機能の維持を必須条件とする**: ONNX 移行と異なり NeMo 基盤を維持することで、固有名詞の文脈補強（`malsd_batch`）と N-best 再デコード（[confirmed_recognition.py](../../../sincromisor-server/speech-recognizer-nemo/src/speech_recognizer_nemo/confirmed_recognition.py)）を損なわないことを採用条件とする。
- **不採用時の扱い**: 実測で十分な VRAM 削減（目安として BF16 比で有意な削減）または品質・速度の基準を満たさない場合は、無理に依存を追加せず評価結果を記録して完了判断する。

## スコープ境界

- 対象
    - Parakeet（`speech-recognizer-nemo`）に対する `torchao` weight-only 量子化の比較評価および採用時の組み込み
    - `sincromisor-server/speech-recognizer-nemo/pyproject.toml` / `uv.lock`（採用時のみ）
    - `compose/speech-recognizer.yml`、`Docker/speech-recognizer-nemo/Dockerfile`、`examples/compose.env`、`documents/design/backend/services/speech-recognizer.md`、`documents/design/infrastructure/compose.md`
- 今回行わないこと
    - ReazonSpeech（`nemo`）への量子化展開（必要なら別タスクで扱う）
    - ONNX Runtime / `sherpa-onnx` への基盤移行
    - 事前量子化済みモデル重みの再配布

## 実装方針

- [livoice_engine.py](../../../sincromisor-server/speech-translator/src/speech_translator/livoice_engine.py#L56-L197) の層単位 GPU 転送・`torchao` 設定・形状整合判定パターンを参考に、Parakeet の FastConformer Encoder（および必要に応じ Prediction/Joint Network）の `nn.Linear` へ適用する。
- アイドル時 CPU 退避タスク（[GPU音声認識のアイドル時CPU退避で待機中VRAM消費を抑える](../task-261220051201-recognizer-nemo-idle-cpu-offload/task.md)）と競合しないよう、量子化テンソルとデバイス移動の整合性にも留意する。

## テスト

- 静的検査・型検査・単体テスト:
    - `uv run --offline --locked --group dev ruff check sincromisor-server/speech-recognizer-nemo`
    - `uv run --offline --locked --group dev ruff format --check sincromisor-server/speech-recognizer-nemo`
    - `uv run --offline --locked --group dev --group speech-recognizer-nemo ty check sincromisor-server/speech-recognizer-nemo`
    - `uv run --offline --locked --group dev --group speech-recognizer-nemo pytest sincromisor-server/speech-recognizer-nemo/tests`
- Compose 構文確認:
    - `docker compose --env-file examples/compose.env -f compose.yml config --quiet`
- 実モデル比較:
    - CUDA 実機で `bf16` と候補量子化方式の VRAM・推論時間・通常/再デコード認識結果を比較記録する。

## ドキュメント同期の要否

採択により要。[speech-recognizer.md](../../../documents/design/backend/services/speech-recognizer.md)、[compose.md](../../../documents/design/infrastructure/compose.md)、[examples/compose.env](../../../examples/compose.env) へ同期した（`compose/speech-recognizer.yml`・`Docker/speech-recognizer-nemo/Dockerfile` は既存の `SINCRO_RECOGNIZER_PRECISION` 汎用受け渡しと `bf16` 既定値をそのまま維持）。

## 比較評価結果と採否判断

RTX 5060 Ti（CUDA 13、`PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True`）で、Parakeet 実モデル（`dena-ai/parakeet-tdt_ctc-0.6b-ja-dialogue`）に対し、一般 6 音声（短発話 `yes`/`character`/`name`、中発話 `weekday`/`explicit`、34 秒長発話 `correction-34`）および固有名詞 6 音声（`PN-002`〜`PN-009` + テスト辞書による文脈補強・N-best `malsd_batch` 再デコード）の計 18 推論を比較計測した。

| 候補             | 量子化対象                           |                 待機 Alloc |               ピーク Alloc |       一般 6 音声合計 | 文脈補強 6 音声 | N-best 6 音声 | 対 BF16 完全一致            | アイドル退避復帰 |
| ---------------- | ------------------------------------ | -------------------------: | -------------------------: | --------------------: | --------------: | ------------: | --------------------------- | ---------------- |
| `bf16`（対照）   | なし                                 |               `1201.0 MiB` |               `1302.7 MiB` | `1480.4 ms` (`1.00x`) |     `2740.5 ms` |   `1313.1 ms` | 18/18                       | OK (`390.5 ms`)  |
| `int8`（採用）   | Conformer Encoder 線形層 217 層      | `696.2 MiB` (`-504.8 MiB`) | `797.9 MiB` (`-504.8 MiB`) | `1403.6 ms` (`0.95x`) |     `2469.4 ms` |   `1481.0 ms` | **18/18**                   | OK (`360.6 ms`)  |
| `int8-all`       | Encoder + Decoder + Joint            | `693.4 MiB` (`-507.6 MiB`) |                `795.1 MiB` | `1490.8 ms` (`1.01x`) |     `2481.6 ms` |   `1491.2 ms` | 18/18                       | OK (`345.7 ms`)  |
| `int4`（不採用） | Encoder 217 層 (`TILE_PACKED_TO_4D`) | `457.3 MiB` (`-743.7 MiB`) |                `559.0 MiB` | `1331.7 ms` (`0.90x`) |     `2267.5 ms` |   `1481.2 ms` | 17/18（`weekday` で語劣化） | OK (`268.8 ms`)  |

- **採否決定**:
    - **`int8`（Encoder 限定）を採択**: 18/18 全推論で `bf16` と完全一致しつつ割当 VRAM を `-504.8 MiB`（-42%）削減し、一般・文脈補強は `bf16` 比でわずかに高速化した。`int8-all` は追加削減が `2.8 MiB` のみのため Decoder/Joint へ広げず Encoder のみ対象とした。
    - **`int4` は不採用**: `weekday` 音声で意味が変わる日本語認識劣化が確認されたため採用しない。
    - **既定値を `bf16` 維持（`int8` はオプトイン）とする根拠**: (1) `SINCRO_RECOGNIZER_PRECISION` は ReazonSpeech（`nemo`）と共通であり、`nemo` では `int8` 未対応のため既定化すると `SINCRO_RECOGNIZER_MODEL=nemo` 単体切替が失敗する、(2) N-best 再デコード合計時間で `bf16` 比 +13% の微増が観測された。
- **層単位 GPU 転送による最終実測（`ParakeetWorker(..., precision="int8")`）**:
    - 待機時: `allocated=696.2 MiB`、`reserved=726.0 MiB`、`nvidia-smi` 増分 **`+880 MiB`**（`bf16` の `+1359 MiB` 比で **`-479 MiB` 削減**）。
    - アイドル CPU 退避後: `allocated=32.0 MiB`、`nvidia-smi` 増分 `+216 MiB`。
    - 自動復帰＋推論: `531.9 ms`、出力完全一致、`allocated=728.2 MiB`（`Int8Tensor` のまま維持）。

## 確認結果

- 静的検査・型検査・単体テスト:
    - 変更ファイルの `ruff check`（既存 PascalCase 規約 `N999` 除外）・`ruff format --check`: 0 件（合格）
    - `uv run --offline --locked --group dev --group speech-recognizer-nemo ty check sincromisor-server/speech-recognizer-nemo`: 合格
    - `uv run --offline --locked --group dev --group speech-recognizer-nemo pytest sincromisor-server/speech-recognizer-nemo/tests`: 184 passed
- Compose 構文確認:
    - `docker compose --env-file examples/compose.env -f compose.yml config --quiet`: 合格
- Codex 差分レビュー: P1 なし。指摘されたタスク文書への比較評価記録、INT8 での CPU 退避→OOM ロールバック→再試行の一連テスト、および量子化対象 0 件エラーの単体テストをすべて反映済み。
