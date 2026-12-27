# SpeechExtractorの発話終端待機時間と160ms整列待ちを最適化する

## 背景 / 目的

[speech-extractor.md](../../../documents/design/backend/services/speech-extractor.md) では Silero VAD v6.2 と Smart Turn v3.2 による 2 段階の発話終端判定が導入済みだが、Smart Turn 初回判定までの無音待ち（`max_silence_ms`）は旧無音確定時代の値（`chat` 1,000ms、`sincro` 600ms）のまま維持されている。さらに [SpeechExtractorWorker.py](../../../sincromisor-server/speech-extractor/src/speech_extractor/SpeechExtractor/SpeechExtractorWorker.py#L139-L147) では 20ms 入力と 32ms VAD 判定の整列（160ms 境界）までモデル結果の採用を保留するため、最大 128ms の追加待機が発生している。

一方で、無音待ちを過度に短縮するとユーザーの言いよどみや息継ぎで途中確定（割り込み）が増え、会話品質が低下するだけでなく、後段の GPU 音声認識・LLM 生成の無駄打ちが増えて限られた GPU 資源を圧迫する。本タスクでは、[1ターン実測タイムライン分析](../../performance/task-261227045735-voice-pipeline-critical-path-analysis/task.md)の結果を踏まえ、割り込み率を悪化させない範囲で終端待機と整列待ちを短縮する。

## 完了条件（受け入れ条件）

- [x] `chat` / `sincro` の Smart Turn 初回判定待ち時間（`max_silence_ms` 相当）について、Go パイプライン調停器または設定から適切に調整・短縮できるようにし、実測分析の根拠に基づく新しい既定値を決定・適用する。設定を追加・変更する場合は `examples/compose.env`、Compose、設定クラス、設計文書を同期する。
- [x] 20ms / 32ms の 160ms 整列待ち（最大 128ms）を見直し、発話再開の見落としを防ぎつつ、不要な確定遅延を削減する（例: 未処理の 32ms 未満端数を保持したまま発話再開検出と整合する確定採用条件へ改善する）。
- [x] `speech-extractor` 既存の比較評価手段（[endpoint_evaluation.py](../../../sincromisor-server/speech-extractor/src/speech_extractor/endpoint_evaluation.py)）および単体テストを用い、変更前後で終端遅延と途中確定率（割り込み率）・語頭語尾欠落・未確定率を対比して記録する。遅延短縮のために途中確定が顕著に悪化する設定を採用しない。
- [x] GPU 資源が限られる環境での安定稼働を維持するため、以下を確認する。
    - 誤確定の増加によって後段 GPU 認識・LLM 呼び出しが過剰に発火しないこと。
    - Smart Turn の CPU 推論キュー上限（32 件）超過や推論失敗時に、既存の無音確定（3,000ms 上限および縮退確定）へ安全にフォールバックし、サービスを継続できること。
- [x] 変更した動作・既定値を [speech-extractor.md](../../../documents/design/backend/services/speech-extractor.md) と [audio-pipeline-websocket.md](../../../documents/design/contracts/audio-pipeline-websocket.md) へ同期する。

## 設計判断

- Smart Turn が未完了と判定した場合は現行どおり最大 3,000ms まで発話を継続する前提を維持し、無音だけで即確定する方式へ後退させない。
- MessagePack スキーマ（`SpeechExtractorResult`）は維持し、既存の `max_silence_ms` クエリ契約の範囲で解決できる変更を優先する。
- 利用許可済み実音声録音の揃い待ちとなっている [task-261107202017-smart-turn-quality](../../performance/task-261107202017-smart-turn-quality/task.md) の未完条件を解消済みとみなさず、本タスクでは利用可能な評価データ・合成対照・実測分析の結果と限界を明記する。

## スコープ境界

- 対象: `sincromisor-server/speech-extractor/`、`sincromisor-server/sincro-rtc/internal/pipeline/`（`max_silence_ms` 供給部）、設定ファイル、単体・評価テスト、設計文書同期。
- 今回行わないこと: Smart Turn モデル自体の差し替え、投機的 LLM 生成の実装、フロントエンド VAD の変更。

## 実装方針

- [SpeechExtractorWorker.py](../../../sincromisor-server/speech-extractor/src/speech_extractor/SpeechExtractor/SpeechExtractorWorker.py) と [turn_state.py](../../../sincromisor-server/speech-extractor/src/speech_extractor/turn_state.py) で、160ms 整列待ちの条件（`allow_confirmation` と `remainder` の扱い）を見直し、発話再開を損なわない最小待機へ整理する。
- `sincro-rtc` が `SpeechExtractor` へ渡す `max_silence_ms` の既定値および設定供給元（`chat` / `sincro` 別）を確認し、安全範囲（`1..3000`）のバリデーションを維持する。

## テスト・評価結果

### 1. `max_silence_ms` 既定値の比較評価（Silero v6.3 + Smart Turn v3.2、`run_smart` / `summarize`）

[1ターン実測タイムライン分析](../../performance/task-261227045735-voice-pipeline-critical-path-analysis/task.md)で使用した合成評価発話セット（12 ターン: 短文 4、中文 4、途中休止 500ms / 800ms / 1,050ms / 1,150ms の 4 ターン、および `sincro` 短・中文 6 ターン）を 16kHz モノラルへ変換し、`speech_extractor` の `run_smart` + `summarize`（推論待ちゼロの厳密境界）で `max_silence_ms` 候補を比較した。

| 対象セット   | `max_silence_ms` | 途中確定数 | 未確定数 | Smart Turn 推論回数 | 終端音声遅延 P50 (ms) | 終端音声遅延 Max (ms) | 語頭・語尾・総欠落サンプル |
| ------------ | ---------------- | ---------- | -------- | ------------------- | --------------------- | --------------------- | -------------------------- |
| 12 ターン    | 600              | 3          | 0        | 15                  | 624.0                 | 3,030.2               | 0 / 0 / 0                  |
| 12 ターン    | 700              | 3          | 0        | 15                  | 722.0                 | 3,028.1               | 0 / 0 / 0                  |
| 12 ターン    | 750              | 3          | 0        | 15                  | 784.0                 | 3,028.1               | 0 / 0 / 0                  |
| 12 ターン    | **800（採用）**  | **1**      | **0**    | **14**              | **816.0**             | **3,028.1**           | **0 / 0 / 0**              |
| 12 ターン    | 900              | 2          | 0        | 14                  | 944.0                 | 3,030.2               | 0 / 0 / 0                  |
| 12 ターン    | 1,000（旧既定）  | 2          | 0        | 14                  | 1,040.0               | 3,030.2               | 0 / 0 / 0                  |
| 6 ターン短中 | 400              | 0          | 0        | 6                   | 454.5                 | 3,013.1               | 0 / 0 / 0                  |
| 6 ターン短中 | 500              | 0          | 0        | 6                   | 542.9                 | 556.0                 | 0 / 0 / 0                  |
| 6 ターン短中 | **600（維持）**  | **0**      | **0**    | **6**               | **638.9**             | **652.0**             | **0 / 0 / 0**              |

- `chat` は 750ms 以下で 800ms 途中休止への途中確定と追加推論（14→15 回）が増えるため採用せず、途中確定・推論回数ともに悪化せず（14 回維持、途中確定 2→1）終端音声遅延 P50 を 224.0ms 短縮できる **800ms** を新既定値とした。
- `sincro` は 500ms 以下で 500ms 途中休止に対する推論発火（12 ターンで 15→16 回）や 400ms での未完了 3 秒跳ね上がりが生じるため既定値 **600ms** を維持しつつ、`SINCRO_EXTRACTOR_SINCRO_MAX_SILENCE_MS` / `--extractor-sincro-max-silence-ms` から運用環境に応じて調整可能とした。
- 限界: 本比較は合成評価発話セットおよび単体逐次評価に基づく結果であり、利用許可済み実人間発話録音による比較（[task-261107202017-smart-turn-quality](../../performance/task-261107202017-smart-turn-quality/task.md)）の未完条件を代替しない。

### 2. 160ms 整列待ち改善の対比（20ms 実時間フレーム送出・8 位相 × 16 試行、推論 150〜185ms）

- 変更前（依存タスク A1 実測、`max_silence_ms=1,000`・160ms 整列待ち）: `alignment_wait_ms` P50 80.3 ms / P95 132.5 ms / Max 135.7 ms（2 接続競合時 Max 302.2 ms）、`silence_ms` P50 1,264.0 ms。
- 変更後（`max_silence_ms=800`・未分類端数 1 窓検証 + 推論完了即時起床）: `alignment_wait_ms` Min 0.1 ms / P50 10.4 ms / P95 34.6 ms / Max 34.9 ms、`silence_ms` P50 992.0 ms / Max 992.0 ms。

### 3. 実行した確認コマンド

- `uv run --group dev ruff check` / `ruff format --check`（変更 Python 4 ファイル）: 通過。
- `uv run --group dev --group speech-extractor ty check sincromisor-server/speech-extractor/src/speech_extractor/SpeechExtractor/SpeechExtractorWorker.py`: 通過（`endpoint_evaluation.py` の `mediapipe` 遅延 import は任意グループ `endpoint-evaluation` 依存）。
- `uv run --group dev --group speech-extractor pytest sincromisor-server/speech-extractor/tests/ -v`: 45 passed, 3 skipped（端数 1 窓検証での早期確定・次発話引継ぎ、`remainder==0` 即時確定、発話再開遅着拒否、推論待機中キャンセル時のタスク非リーク、Smart Turn キュー上限超過時の縮退確定とサービス継続、評価 CLI の `1..3000` 範囲検証を含む）。
- `cd sincromisor-server/sincro-rtc && gofmt -l . && go vet ./... && go test -race ./internal/config/... ./internal/pipeline/...`: 全通過（`cmd/sincro-rtc` の `go test -race -run "Test.*Startup|Test.*Boundaries|Test.*Log|Test.*Shutdown"` も通過。非ループバック IPv4 を要するプロセス結合テスト 2 件はサンドボックス制約により対象外）。
- `npm run tasks:check:structure`: `backend-structure: strict=11, warnings=0, failures=0`。
- `npm run infra:test:compose`: 16 passed, 0 failed。
- コメント点検: PASS。

## テスト

- `speech-extractor` で `ruff check`、`ruff format --check`、`ty check`、`pytest`（境界サンプル数、発話再開時の遅着拒否、推論失敗縮退、同時接続時のキュー上限保護）を実行する。
- `sincro-rtc` で影響範囲の `go test -race ./internal/pipeline/...` を実行する。
- `npm run tasks:check:structure` と `npm run infra:test:compose`（設定変更時）を実行する。

## ドキュメント同期の要否

要。既定の待機時間と整列待ちの仕様が変わるため、[speech-extractor.md](../../../documents/design/backend/services/speech-extractor.md) と [audio-pipeline-websocket.md](../../../documents/design/contracts/audio-pipeline-websocket.md)（および設定追加時は [compose.md](../../../documents/design/infrastructure/compose.md)）を同期する。

## 関連

- 依存タスク: [1ターン実測タイムライン分析](../../performance/task-261227045735-voice-pipeline-critical-path-analysis/task.md)
- 関連タスク: [発話終端の実音声比較](../../performance/task-261107202017-smart-turn-quality/task.md)
