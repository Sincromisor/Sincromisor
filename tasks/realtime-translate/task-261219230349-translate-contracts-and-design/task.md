# リアルタイム音声翻訳（translate）の通信契約とサービス構成を確定する

## 背景 / 目的

既存の `chat` / `sincro`（および診断用 `echo` / `playback`）を壊さず、並立して選択できる新規機能 `translate` としてリアルタイム音声翻訳を追加する。目標は「音声対音声モデルによるリアルタイム音声翻訳」「自分の声・プリセット・任意音声からの声色選択」「音声に先行しない翻訳後テロップの維持」の3点である。

既存の4段パイプライン（`SpeechExtractor` → `SpeechRecognizer` → `TextProcessor` → `VoiceSynthesizer`）はテキスト会話向けの状態機械であり、Speech-To-Speech 推論を押し込むと遅延・資源浪費・設計の歪みが大きくなる。そこで入口は既存の Pion 実装 `sincro-rtc` を共有しつつ、`translate` だけは4段パイプラインをバイパスして新設の下流サービス `speech-translator` へ直結する方針を採る。後続の Python / Go / フロントエンド / Compose 各実装タスクを並列かつ安全に進められるよう、先に公開・内部の通信契約とサービス責務を文書で確定する。

## 完了条件（受け入れ条件）

- [x] **フロントエンド〜`sincro-rtc` 公開契約の定義**: [フロントエンドのRTC契約](../../../documents/design/contracts/frontend-rtc.md) に `translate` モードの仕様を追記する。
    - `config.json` の `conversationModes` に条件付きで `"translate"` を含める扱いと、未提供配置での HTTP 422 拒否条件を定める。
    - 初回 Offer の `talk_mode: "translate"` および任意オブジェクト `translate`（翻訳方向 `direction`、声色指定 `voice_preset` / `voice_sample` の Base64 形式、16kHz モノラル 16bit PCM、1〜10秒［32,000〜320,000バイト］、Offer 本文 1 MiB 上限内の検証規則）を定める。更新 Offer（ICE 再起動）で設定を維持し見本を再送しない契約を明記する。
    - 翻訳後テロップと状態通知（`ready`、`late`、`done`、`error`、クライアントからの話し終え `finish`）の送受信チャネルと JSON 形式を定める。欠落許容の `telop_ch` ではなく信頼性保証のある `text_ch`（または明確に定義したチャネル）で音声再生に同期した訳文増分を送る契約とする。
    - 公開契約への破壊的変更として、フロントエンドと `sincro-rtc` の同時更新要件を明記する。
- [x] **Go `sincro-rtc` ↔ Python `speech-translator` 内部契約の定義**: 新設する `documents/design/contracts/speech-translator-websocket.md` に WebSocket `/api/v1/SpeechTranslator/translate` の MessagePack 契約を定める。
    - 初期化要求 `SpeechTranslatorInitializeRequest`（`session_id`, `direction`, 任意 `voice_sample`, 音声形式メタデータ）、上りの未加工 PCM バイナリフレーム（16kHz モノラル s16le）および話し終え制御フレーム、下りの `SpeechTranslatorEvent`（`ready`, `text`, `audio`, `late`, `done`, `error`）のスキーマ、サイズ上限、エラー分類、排他制御・切断時の後片付けを定める。
    - 訳音声のサンプルレート（エンジン出力 24kHz から Opus 48kHz への変換責務を Go / Python のどちらが持つか）と、訳文・訳音声を単一順序キューで消化し音声に先走ってテロップを送らない同期規則を確定する。
    - 互換性確認用の固定データ生成（`generate_fixtures.py`）対象へ追加する方針を定める。
- [x] **`speech-translator` サービス設計の新設**: `documents/design/backend/services/speech-translator.md` を作成し、以下を定める。
    - サービス責務、Consul サービス名 `SpeechTranslator`、死活確認 `/api/v1/SpeechTranslator/statuses`、独立 Compose プロファイル `translate`（既定 `full,chat` や `SINCRO_RECOGNIZER_LAYOUT` へ波及させない配置）。
    - 推論エンジン境界（本番 `livoice`［Linux + NVIDIA CUDA、公式 [Tencent/LIVoice-Simul](https://github.com/Tencent/LIVoice-Simul) と固定リビジョンの [tencent/LIVoice-Simul-4B](https://huggingface.co/tencent/LIVoice-Simul-4B) を利用］と開発・CI用 `fake` エンジンの切替）および声色参照（自分の声と固定見本の切替）。
    - モデル配布元の利用条件（EU 域内利用非意図、利用規約同意・事前配置またはトークン取得、ライセンス保持）と運用ログにおける訳文・音声・見本データの秘匿規則。
- [x] **設計索引の同期**: [設計索引](../../../documents/design/index.md) および [全体構成](../../../documents/design/architecture/overview.md) から新設文書へ辿れることを確認する。

## 設計判断

- **入口の共有と処理系の分離**: WebRTC シグナリング・ICE・Pion セッション・OBS 対応は `sincro-rtc` を共有し、4段パイプライン（[coordinator.go](../../../sincromisor-server/sincro-rtc/internal/pipeline/coordinator.go)）は `chat` / `sincro` 専用に保つ。`translate` は `echo` / `playback` と同様に `Session` 境界で分岐する。
- **初期対応の翻訳方向**: まずは `ja2en`、`en2ja`、`ja2ja`、`en2en` の4方向を対象とし、方向文字列の列挙を拡張可能な構造にする。
- **口形同期の責務分離**: `translate` には VOICEVOX 由来のモーラ列が存在しないため、サーバーからモーラを送らず、フロントエンド側で受信音声トラックからリアルタイム母音推定（`wLipSync`、MIT）を行う。カメラ有効時は `sincro` 相当の顔・姿勢追従と両立させ、口形は翻訳音声側を優先する。
- **作業経路**: 公開通信契約と複数所有者の境界を新設するため、本タスクの文書確定時点で必要に応じ `task-reviewer` によるレビューを行う。

## スコープ境界

- 対象
    - `documents/design/contracts/frontend-rtc.md`
    - `documents/design/contracts/speech-translator-websocket.md`（新設）
    - `documents/design/backend/services/speech-translator.md`（新設）
    - `documents/design/architecture/overview.md`
    - `documents/design/index.md`
- 今回行わないこと
    - Go / Python / TypeScript / Docker Compose の実装変更（後続タスクで実施）
    - 既存の `chat` / `sincro` モードの削除・仕様変更
    - プレゼンテーション画面共有や別ウィンドウ配信など、翻訳本体の基盤外の追加画面機能

## 実装方針

- 既存の [フロントエンドのRTC契約](../../../documents/design/contracts/frontend-rtc.md)、[音声パイプラインのWebSocket契約](../../../documents/design/contracts/audio-pipeline-websocket.md)、[sincro-rtc設計](../../../documents/design/backend/services/sincro-rtc.md)、[JapaneseAnalyzer設計](../../../documents/design/backend/services/japanese-analyzer.md) の記述形式に合わせる。
- 設定値・ポート・環境変数・Consul サービス名の正本と供給先を本文で明確にし、複数文書へ一覧を手動複製しない。
- [文書運用ガイド](../../../documents/design/documentation-guide.md) と [Markdown規約](../../../documents/rules/coding-md.md) に従う。

## テスト

- 変更・新設した Markdown を Prettier で確認する。
    - `node_modules/.bin/prettier --check documents/design/contracts/frontend-rtc.md documents/design/contracts/speech-translator-websocket.md documents/design/backend/services/speech-translator.md documents/design/architecture/overview.md documents/design/index.md`（通過）
- 相対リンクと見出しアンカーを確認する。
    - `npm run tasks:fixlinks -- --check`（通過、0 件）
- 独立レビュー（Codex サブエージェント）で指摘された 13 項目（同期規則・20 ms 未満端数・再生排出待ち・Offer 冪等性指紋整合・設定優先順位・`text_ch` 確立後接続・エラー分類・相対リンク等）をすべて反映した。

## ドキュメント同期の要否

要（本タスク自体が契約・設計文書の確定であり、同期先は上記「完了条件」に列挙した5文書）。後続タスクでは本タスクで確定した契約を正本として参照する。

## 関連

- 後続タスク:
    - [speech-translator サービスの骨格・WebSocket契約・疑似エンジンを実装する](../task-261219230358-translator-service-skeleton/task.md)
    - [受信音声トラック駆動のリアルタイム口形同期（wLipSync）をキャラクター層へ追加する](../task-261219230414-frontend-audio-lipsync/task.md)
    - [フロントエンドに声色見本生成・プリセット音声と translate RTC契約を実装する](../task-261219230419-frontend-translate-voice-and-rtc/task.md)
