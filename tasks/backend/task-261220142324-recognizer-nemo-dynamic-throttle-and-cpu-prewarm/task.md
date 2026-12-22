# GPU音声認識の動的スロットルとCPU暫定併用時の先読みGPU復帰を導入する

## 背景 / 目的

GPU 音声認識（`speech-recognizer-nemo`）の暫定処理モードとアイドル時 CPU 退避の実装・実測を受け、対話 UX を損ねずに GPU/VRAM 負荷と初回確定レイテンシをさらに改善できる 2 点が確認された。

1. `partial_mode=throttled` では発話長にかかわらず一定の最小間隔（既定 600 ms）で累積 PCM 全体を GPU 再推論するため、10 秒を超える長発話では推論コストと活性 VRAM 負荷が増えやすい。
2. `partial_mode=cpu`（Kodama CPU 暫定認識）とアイドル時 CPU 退避（`idle_offload_seconds > 0`）を併用した場合、発話中の暫定字幕は CPU で進行しても GPU モデルは CPU 退避のまま残り、確定（`confirmed=True`）到着時に約 0.5 秒の GPU 復帰待ちが確定レイテンシへ乗る。

本タスクでは、発話長に応じた動的スロットルと、CPU 暫定認識開始を契機としたバックグラウンド先読み GPU 復帰を導入し、短発話の応答性を保ちながら長発話の GPU 負荷と確定時の復帰待ちを抑える。

## 完了条件（受け入れ条件）

- [x] `partial_mode=throttled` において、累積音声長（16 kHz PCM サンプル数から算出）に応じて実効暫定間隔を段階的に引き上げる動的スロットルが動作する（短発話では `min_interval_ms` を維持し、`confirmed=True` は常に即時 GPU 推論する）。
- [x] `RecognizerExecution` が単一推論スレッド上で直列実行される非同期先読み復帰 API（`schedule_prewarm`）を提供し、先読み完了後にアイドルタイマーを正しく再設定する。
- [x] `partial_mode=cpu` でアイドル退避中の GPU モデルが存在する場合、発話の CPU 暫定認識開始時に非同期で GPU モデルの先読み復帰が 1 発話につき 1 回トリガーされ、確定到着前の待ち時間を短縮できる。
- [x] 既存の `partial_mode=gpu` / `throttled` / `cpu` および `idle_offload_seconds=0` の挙動を壊さず、モデル不要の単体テストと実機 CUDA 検証で効果を確認する。
- [x] [speech-recognizer.md](../../../documents/design/backend/services/speech-recognizer.md) に動的スロットル規則と先読み GPU 復帰の仕様を同期する。

## 設計判断

- 動的スロットルの段階係数は、既存の `--partial-min-interval-ms`（既定 600 ms）を基準にした明確な区分（5 秒未満: 1.0 倍、5 秒以上 15 秒未満: 1.5 倍、15 秒以上: 2.5 倍）とする。設定項目を増やさずに短発話の体感応答性を維持しつつ長発話の GPU 呼び出し回数を削減する。
- CPU 暫定併用時の先読み GPU 復帰は、新たなバックグラウンドスレッドを増やさず `RecognizerExecution` の単一推論スレッド（`asr`）へ低優先度ジョブとして投入する。ただし CPU 暫定認識そのものは現在も `asr` スレッドで実行されるため、最初の CPU 暫定応答を返し終えた直後に GPU 復帰を走らせることで、1 回目の字幕表示を遅延させない。
- 先読み復帰の完了後に発話がキャンセルまたは無音で終了した場合でもモデルが GPU に張り付かないよう、`RecognizerExecution` のアイドルタイマーを再武装する。

## スコープ境界

- 対象: `sincro-recognizer` の `RecognizerExecution`、`speech-recognizer-nemo` の `PartialRecognitionSession` / `SpeechRecognizerNemoProcess`、単体テスト、設計文書。
- 対象外: `sincro-rtc` からの HTTP トリガー連動（後続タスクで扱う）、`speech-translator` の変更、設定 CLI 引数の追加。

## 実装方針

- `sincromisor-server/sincro-recognizer/src/sincro_recognizer/recognizer_execution.py`:
    - `on_prewarm: Callable[[RecognitionModel], None] | None = None` と `schedule_prewarm() -> bool` を追加する。
    - 実行中（`_in_flight > 0`）でも安全にキューへ積める設計とし、単一 `asr` スレッド上で世代・終了状態を確認したうえで `on_prewarm(worker)` を呼び、終了時に `_in_flight == 0` であればアイドルタイマーを再武装する。
- `sincromisor-server/speech-recognizer-nemo/src/speech_recognizer_nemo/partial_session.py`:
    - `_effective_partial_interval_seconds(request)` を追加し、`request.voice.size / 16000.0` に基づく段階係数で実効間隔を算出する。
    - `PartialRecognitionConfig` に任意の `on_cpu_partial_start: Callable[[], None] | None = None` を追加し、`partial_mode=cpu` の発話初回（1 発話につき 1 回）で呼び出す。
- `sincromisor-server/speech-recognizer-nemo/src/speech_recognizer_nemo/SpeechRecognizerNemoProcess.py`:
    - `RecognizerExecution` に `on_prewarm`（`ensure_on_cuda` 相当の復帰処理）を渡し、`PartialRecognitionConfig` の `on_cpu_partial_start` から「オフロード中のみ `schedule_prewarm()`」を呼び出す。
- `documents/design/backend/services/speech-recognizer.md`: 動的スロットルと先読み GPU 復帰を追記する。

## テスト

- `uv run --offline --locked --group dev --group speech-recognizer-nemo ruff check ...`
- `uv run --offline --locked --group dev --group speech-recognizer-nemo ty check ...`
- `uv run --offline --locked --group dev --group speech-recognizer-nemo pytest ...`（動的スロットルの区間別呼び出し回数、CPU 暫定初回での 1 回限定先読み発火、先読み後のアイドルタイマー再武装、終了時レース防止）
- 実機 CUDA 検証（Parakeet + Kodama）: 長発話 WAV（34 秒）での動的スロットルによる GPU 推論回数削減と、`idle_offload` 退避状態からの `partial_mode=cpu` 先読み復帰による確定レイテンシ短縮を計測する。

## ドキュメント同期の要否

要。`speech-recognizer-nemo` の暫定認識間隔とアイドル退避からの復帰契機が変わるため、[speech-recognizer.md](../../../documents/design/backend/services/speech-recognizer.md) を同期する。

## 検証結果

- `ruff check` / `ty check`: 変更対象ファイルすべて通過。
- `pytest`（`test_partial_session.py`, `test_idle_cpu_offload.py`）: 23 passed（5秒/15秒境界を含む動的スロットル、CPU暫定初回先読み・途中再退避時再発火・フック例外耐性、重複先読み抑止、先読み失敗後のアイドルタイマー再武装、終了時待機を確認）。
- 実機 CUDA 検証（RTX 5060 Ti / Parakeet BF16 + Kodama ONNX）:
    - 34.0 秒の日本語発話（200 ms 刻み・170 ステップ）で `partial_mode=throttled` の GPU 暫定呼び出し回数が固定 600 ms 換算 57 回から **30 回（約 47% 削減）** になり、確定本文は一致した。
    - アイドル CPU 退避状態からの確定レイテンシが、先読みなし **515.4 ms** から CPU 暫定併用先読みあり **182.3 ms（-333.1 ms / -64.6%）** へ短縮し、確定本文は一致した。
- Codex 差分レビュー: P1 なし。P2 指摘（発話中無音で再退避された場合の再発火、5秒/15秒境界テスト、先読みブロック中の1回目CPU暫定非阻害と失敗後再武装テスト、コメント追記）をすべて反映して再確認済み。
- コメント点検: PASS。
