# speech-translatorのエンジン・ワーカー・ストリーム処理の責務分割と重複解消

## 背景 / 目的

ここ10日間のリアルタイム音声翻訳機能および省VRAM対応（torchao量子化・アイドルCPU退避・先読み復帰）の追加により、`speech-translator` の中核3ファイルで [コード構造ルール](../../../documents/rules/code-structure.md) の閾値超過と責務混在・重複が生じている。

- `livoice_engine.py`（745物理行 / 577コード行）にモデル検証・量子化・話者見本抽出・CUDA退避/復帰状態遷移・セッション実行の5責務が混在し、`_move_and_quantize_model` が引数7個・66コード行に達している。
- `worker.py`（363物理行 / 286コード行）に `SessionWorker` / `TranslatorWorker` / `InputBuffer` が同居し、`CancelScope(shield=True)` による待機パターンが4箇所、prewarm/offload の予約・実行ロジックが2重化している。
- `app.py`（324物理行 / 249コード行）に FastAPI ルート定義と WebSocket ストリーム制御・イベント送出が同居し、`create_app` が97コード行に達している。

振る舞いと既存の公開API・通信契約を維持したまま、責務単位のモジュールへ分割して保守性を回復する。

## 完了条件（受け入れ条件）

- [x] `livoice_engine.py` から量子化・話者見本抽出・GPU/CPU退避ライフサイクルを責務別モジュールへ分離し、分割後の各モジュールがコード行数300行以内・主要関数が60コード行以内（ネスト4段未満・引数過多なし）となる。
- [x] `worker.py` の `CancelScope(shield=True)` 待機重複と prewarm/offload 予約・実行の重複を解消し、`InputBuffer` および `app.py` 内の WebSocket ストリーム・イベント送出処理と合わせて責務別に整理する。
- [x] 変更対象ファイルに対し `ruff check`・`ruff format --check`・`ty check` と `pytest sincromisor-server/speech-translator/tests` がすべて通過する。

## 設計判断

- `speech-translator` 固有の CUDA/torchao 任意依存境界と `asyncio` ベースの排他1セッション制御を維持するため、他サービスとの共通パッケージ化は行わずサービス内モジュール分割に留める。
- 既存の HTTP / WebSocket エンドポイント、イベントスキーマ、設定項目、およびテストからの公開インターフェースは変更しない。

## スコープ境界

- 対象: `sincromisor-server/speech-translator/src/speech_translator/` 配下の `livoice_engine.py`・`worker.py`・`app.py` および新設する内部モジュール、ならびに内部import変更に伴う `sincromisor-server/speech-translator/tests/` の最小修正。
- 対象外: `vendor/` 配下、通信契約・設定仕様の変更、実モデルCUDA推論の再ベンチマーク。

## 実装方針

- `livoice_quantization.py`（量子化仕様・対象選定・層単位GPU転送/量子化）、`livoice_voice_reference.py`（話者見本PCM抽出と `FixedReference`）、`livoice_offload.py`（CUDA Graph/KVキャッシュ破棄と `"cuda"|"cpu"|"partial"` 退避・復帰・ロールバック）を新設し、`livoice_engine.py` はモデル検証・ロード・セッション生成へ絞る。
- `worker.py` に共通の shielded 待機ヘルパーと共通メンテナンス予約・実行処理を導入し、`InputBuffer`・`EventSender`・`Stream`・`_initialize` を `stream.py` へ分離する。

## テスト

- `uv run --group dev ruff check sincromisor-server/speech-translator/src sincromisor-server/speech-translator/tests`: PASS
- `uv run --group dev ruff format --check sincromisor-server/speech-translator/src sincromisor-server/speech-translator/tests`: PASS（15 files）
- `uv run --group dev ty check sincromisor-server/speech-translator/src sincromisor-server/speech-translator/tests`: PASS
- `uv run --group dev pytest sincromisor-server/speech-translator/tests`: PASS（79 passed, 1 skipped — 実モデル CUDA 結合テストはモデル未指定のためスキップ）
- コメント点検: PASS（新設・変更モジュールの docstring と状態遷移・所有権コメントを `source-comments.md` に沿って整備）

## ドキュメント同期の要否

公開API・通信契約・設定項目を変更しない内部構造整理のため、設計文書の更新は不要。
