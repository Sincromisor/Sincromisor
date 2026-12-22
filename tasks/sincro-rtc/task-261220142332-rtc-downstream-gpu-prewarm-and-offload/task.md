# sincro-rtcの接続・モード切替に連動した下流GPU先読み復帰と協調退避を導入する

## 背景 / 目的

GPU 音声認識（`speech-recognizer-nemo`）および音声翻訳（`speech-translator`）はそれぞれ独立したアイドル時 CPU 退避タイマーを持つ。このため、次の非効率が残る。

1. ブラウザー接続（WebRTC Offer 受理）からユーザーが発話し始めるまでの数秒間、待機していた GPU サービスは退避状態のままであり、初回発話でモデル復帰待ち（約 0.5〜数秒）が発生しやすい。
2. 対話モード（`chat` / `sincro`）と翻訳モード（`translate`）を切り替えた際、使わなくなった側の GPU サービスはアイドルタイマー満了（既定 60〜300 秒）まで VRAM を占有し続け、RTX 5060 Ti 16 GB 等の単一 GPU 環境で LLM や稼働側サービスと VRAM が競合する。

本タスクでは、`sincro-recognizer` / `speech-translator` に安全な内部制御エンドポイント（`prewarm` / `offload`）を追加し、`sincro-rtc` が WebRTC Offer 受理時の `talk_mode` に応じて非同期・ベストエフォートで先読み復帰と協調退避を通知する仕組みを導入する。

## 完了条件（受け入れ条件）

- [x] `sincro-recognizer`（`speech-recognizer-nemo` を含む）に `POST /api/v1/SpeechRecognizer/prewarm` と `POST /api/v1/SpeechRecognizer/offload` を追加し、`offload` はアクティブ接続・実行中リクエストが 0 件のときのみ退避を実行する（稼働中セッションを中断しない）。
- [x] `speech-translator` に `POST /api/v1/SpeechTranslator/prewarm` と `POST /api/v1/SpeechTranslator/offload` を追加し、`offload` は推論中（`busy`）には退避せず、`prewarm` 完了後はアイドルタイマーを再武装する。
- [x] `sincro-rtc` が WebRTC Offer 受理時の `talk_mode` に応じて下流へ非同期・短タイムアウト・ベストエフォートで通知する（`chat` / `sincro` では GPU `SpeechRecognizer` を `prewarm` かつ `SpeechTranslator` を `offload`、`translate` では `SpeechTranslator` を `prewarm` かつ GPU `SpeechRecognizer` を `offload`）。
- [x] 下流の未起動・タイムアウト・エラーが WebRTC Offer/Answer の成立やレイテンシに影響しないこと、およびサーバー終了時に通知ワーカーが安全に終了することを単体テストで確認する。
- [x] [sincro-rtc.md](../../../documents/design/backend/services/sincro-rtc.md)、[speech-recognizer.md](../../../documents/design/backend/services/speech-recognizer.md)、[speech-translator.md](../../../documents/design/backend/services/speech-translator.md) を同期する。

## 設計判断

- 通知は「安全なヒント」として設計する。`offload` を受けたサービスは自身が完全にアイドル状態（`sessions == 0` かつ実行中リクエスト 0 件、または `not worker.busy`）のときだけ即時退避をスケジュールし、使用中であれば `busy` として何もしない。これにより複数クライアント同時接続時に別モードの接続が他者のセッションを妨害しない。
- CPU 音声認識（`SpeechRecognizerCPU` 等、`on_idle` / `on_prewarm` 未構成のサービス）に対する `prewarm` / `offload` はエラーにせず `noop` 応答を返す。また `sincro-rtc` 側でも `layout.RecognizerFor(talkMode)` が GPU `SpeechRecognizer` 以外の構成では不要な通知を控える。
- `sincro-rtc` の通知処理は Offer 処理の応答を待たせない非同期実行とし、同時実行数上限（セマフォ）と短い HTTP タイムアウト（2 秒）を設けてバースト接続時の goroutine 増加を防ぐ。

## スコープ境界

- 対象: `sincro-recognizer`、`speech-recognizer-nemo`、`speech-translator`、`sincro-rtc` の内部制御 API・非同期コーディネーター・単体テスト・設計文書。
- 対象外: フロントエンドの通信契約変更、llama-server の sleep/wake API 連携、Docker Compose ネットワーク構成変更。

## 実装方針

- `sincromisor-server/sincro-recognizer/src/sincro_recognizer/`:
    - `recognizer_execution.py`: 即時退避を要求する `schedule_idle_offload_now() -> bool`（`_in_flight == 0` かつ `on_idle` 設定時のみキュー投入）を追加する。
    - `recognizer_app.py`: `POST /api/v1/SpeechRecognizer/prewarm` と `POST /api/v1/SpeechRecognizer/offload` を追加する（`offload` は `len(sessions) == 0` を確認してから `schedule_idle_offload_now()` を呼ぶ）。
- `sincromisor-server/speech-translator/src/speech_translator/`:
    - `worker.py`: 非同期に即時先読み・退避を行う `schedule_prewarm()` / `schedule_offload()` を追加する（`_lock` と `_idle_task` を安全に調停し、`prewarm` 後にアイドルタイマーを再武装する）。
    - `app.py`: `POST /api/v1/SpeechTranslator/prewarm` と `POST /api/v1/SpeechTranslator/offload` を追加する。
- `sincromisor-server/sincro-rtc/internal/`:
    - 下流 GPU サービスの解決（Consul または静的設定）と非同期 `prewarm` / `offload` 通知を担う小さなコンポーネントを追加し、`signaling/http_offer.go` の初期 Offer 受理後にトリガーする。

## テスト

- Python (`speech-recognizer-nemo` / `speech-translator`): `ruff`, `ty`, `pytest`（`prewarm` / `offload` の正常系、`busy` / アクティブセッション時のスキップ、`noop` 動作、アイドルタイマー再武装）。
- Go (`sincro-rtc`): `go test ./internal/...`（`talk_mode` ごとの通知先、`httptest` による非同期実行・タイムアウト非阻害、サービス未発見時の安全なスキップ）。

## ドキュメント同期の要否

要。内部 HTTP エンドポイントと `sincro-rtc` の Offer 受理時動作が追加されるため、[sincro-rtc.md](../../../documents/design/backend/services/sincro-rtc.md)、[speech-recognizer.md](../../../documents/design/backend/services/speech-recognizer.md)、[speech-translator.md](../../../documents/design/backend/services/speech-translator.md) を同期する。

## 検証結果

- Python (`sincro-recognizer` / `speech-recognizer-nemo`):
    - `ruff check` / `ty check`: 全対象通過。
    - `pytest test_idle_cpu_offload.py`: 18 passed（`POST /prewarm`・`POST /offload` の正常系、WebSocket接続中 `busy`、接続受理時の未開始退避無効化、退避重複投入抑止、`idle_offload_seconds=0` / 非対応サービスでの `noop` を確認）。
- Python (`speech-translator`):
    - `ruff check` / `ty check`: 全対象通過。
    - `pytest sincromisor-server/speech-translator/tests/`: 79 passed, 1 skipped（`POST /prewarm`・`POST /offload`、稼働中 `busy`、先読み完了後のアイドルタイマー再武装、3 秒 `busy_timeout` を超える低速 `prewarm` 中でも正当な翻訳セッションを `translator_busy` にせず待機・開始できることを確認）。
- Go (`sincro-rtc`):
    - `go test -race ./internal/signaling/... ./internal/translate/...`: PASS（`current` / `hybrid` / `cpu-chat` × `chat` / `sincro` / `translate` / `echo` の通知マトリクス、Consul 未健全フォールバックの除外、2 秒自然タイムアウトと同時実行上限、応答しない下流に対する Offer 応答の非阻害、`Close()` と並行 `NotifyOfferAccepted()` の競合耐性を確認）。
    - `go test -race ./cmd/sincro-rtc -run 'TestProcessLifecycle|TestRegistration|TestNewSynth|TestRunProbe|TestShutdown|TestLogging'`: PASS。
- Codex 差分レビュー: P1 なし。P2 指摘 4 件（接続開始時の未開始退避無効化、`speech-translator` の `prewarm` 中セッション待機で `busy_timeout` 誤拒否防止、認識器 `offload` の重複投入抑止、Go 側の自然タイムアウト・同時実行上限・Offer 非阻害・並行終了テスト追加）をすべて反映して再検証済み。
- コメント点検: PASS。
