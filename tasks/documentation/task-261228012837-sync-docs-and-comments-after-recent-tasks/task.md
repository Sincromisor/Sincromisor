# 直近10日間の変更に伴う設計文書・ガイド・コードコメントの陳腐化と不整合を同期する

## 背景 / 目的

直近 10 日間（2026-12-19〜2026-12-28）の 70 タスクにわたる機能追加・撤去・リファクタリング・依存更新の横断監査により、実装や現行方針と食い違った設計文書・利用者ガイド・コードコメントが複数見つかった。これらを一括して現行実装と同期する。

## 完了条件（受け入れ条件）

- [x] `documents/guides/realtime-translate.md` と `documents/design/frontend/pages.md` を同期し、現行の 2 択トップページ（`/` は `chat`/`sincro`）を維持しつつ、リアルタイム音声翻訳は `/simple-vrm/?talkMode=translate` または `/simple-vrm/` の設定画面（「リアルタイム音声翻訳」）から開始する手順・名称へ統一する（分散配置の翻訳専用ホスト起動時の注記も含む）。
- [x] `documents/design/frontend/setting-and-debug-ui/settings-items.md` へ欠落している `vrmQualityMode`（「キャラクター」表）と `mediaPipeDelegate`（「カメラ・動き」表）を追記し、17〜20 行目の分断された Markdown テーブル空行を修正し、「全設定の初期化」へカスタム声色見本・個人背景を追記する。
- [x] `documents/design/backend/services/speech-recognizer.md` と `sincromisor-server/speech-recognizer-nemo/src/speech_recognizer_nemo/recognition_log.py` から、CUDA 旧版記載（`13.0系` → `13.5.1`）および ReazonSpeech 撤去後の「両モデル / 両GPUモデル」表現を現行 Parakeet 単体構成へ修正する。
- [x] `documents/design/backend/services/agent-server.md` と `documents/migration/multimodal-asr/README.md` の旧「専用Consulエージェント」記述を共有 `consul-agent` 構成へ同期する。
- [x] `documents/design/infrastructure/logging.md` で VOICEVOX `0.26.0` → `0.26.2` へ更新し、`ttft_ms`（「Mastra以外の処理ではnull」→ `worker` バックエンドでも計測）、`agent_speculative_control` 属性一覧（`backend`・`committed`・`discarded`）、家族記憶イベント（`family_memory_inject`・`family_memory_queue`・`family_memory_admin`）、2xx 死活確認集約サービス一覧（`SpeechTranslator`）を実装と同期する。
- [x] `documents/design/infrastructure/storage.md` の `mastra.db` 記述へ 4 層家族長期記憶・FTS5・`family_consolidation_queue` および SQLite WAL ファイル（`-wal`/`-shm`）を追記する。
- [x] `documents/design/decisions/ADR-261228-chat-agent-backends-and-family-memory.md`・`documents/design/backend/services/family-memory-and-chat-backends.md`・`documents/design/index.md` のステータス・表現を更新し、実装済みの 3 バックエンド切替・家族記憶と、未実装の Passkey 認証後続部分を明確に区別する。
- [x] 以下の軽微な陳腐化を同期する: `documents/design/frontend/character/motion.md`（`motionDebugDerivedLayerStore.ts`・`motionDebugReplayRawNormalizer.ts` 追記）、`documents/design/infrastructure/image-publishing.md`（Python 4→7 サービス）、`documents/design/infrastructure/compose.md`（`japanese-analyzer` の `CMD` 例外補記）、`sincromisor-server/sincro-recognizer/README.md`（単体テスト実行手順追記）、`sincromisor-server/japanese-analyzer/src/japanese_analyzer/models/process_argument.py`（ポート範囲コメント 8001〜8006）。

## 変更範囲

- 上記完了条件に記載した設計文書・ガイド・README・コメント行のみ。
- 今回は行わないこと: 挙動変更を伴う実装変更（先行 8 タスクで完了済み）。

## 確認方法

- `npm run check:md`
- `npm run tasks:fixlinks -- --check`
- `npm run tasks:check`
- `npm run tasks:index:check`
- `uv run --group dev ruff check sincromisor-server/speech-recognizer-nemo/src/speech_recognizer_nemo/recognition_log.py sincromisor-server/japanese-analyzer/src/japanese_analyzer/models/process_argument.py`

## 確認結果

- `npm run check:md`: PASS（対象 215 件すべて Prettier 準拠）
- `npm run tasks:fixlinks -- --check`: PASS（壊れリンク・未解決アンカー 0 件）
- `npm run tasks:check`: PASS（982 タスク整合・公開範囲 OK）
- `npm run tasks:index:check`: PASS（全 26 カテゴリ索引最新）
- `uv run --group dev ruff check sincromisor-server/speech-recognizer-nemo/src/speech_recognizer_nemo/recognition_log.py sincromisor-server/japanese-analyzer/src/japanese_analyzer/models/process_argument.py`: PASS
- `npm run tasks:check:structure`: PASS（`backend-structure: strict=2, warnings=0, failures=0`）
- `uv run --group dev --group sincro-recognizer pytest sincromisor-server/sincro-recognizer/tests`: PASS（68 passed、README 追記コマンドの実動作を確認）
- コメント点検: PASS（変更対象の Python 2 ファイルのコメント・docstring を `documents/rules/source-comments.md` に照合済み）

## 関連

- 依存タスク: 先行する監査対応 8 タスクすべて
