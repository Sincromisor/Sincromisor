# 設計ドキュメント

この索引は、変更・調査対象に対応する設計を選ぶための入口である。構造を調べる場合は「構成」、通信を変更する場合は「契約」、画面を変更する場合は「フロントエンド」から必要な文書を読む。文書の作成・分割・廃止には [設計ドキュメント運用ガイド](documentation-guide.md) を使う。

## 構成

- [概要](architecture/overview.md)
    - Sincromisor全体のコンポーネント境界と責務
- [実行時の処理の流れ](architecture/runtime-flow.md)
    - 起動から会話成立までの代表的な処理の流れ
- [Passkey認証とユーザー・ロール管理の統合設計](architecture/passkey-auth-and-roles.md)
    - 標準 WebAuthn ライブラリを用いた `sincro-rtc` 統合認証、ロール権限、識別子伝播契約、`/auth/`・`/admin/` 管理 UI 配置（実装済み）

## 契約

互換性に関わるエンドポイント / チャネル / 送受信データ / 形式の仕様。

- [フロントエンドのRTC](contracts/frontend-rtc.md)
    - フロントエンドと `sincro-rtc`のWebRTCシグナリング、ICE再起動・再試行、DataChannel契約
- [音声パイプラインのWebSocket](contracts/audio-pipeline-websocket.md)
    - Goパイプライン調停器と下流音声処理サービス間のWebSocket / msgpack契約
- [音声翻訳のWebSocket](contracts/speech-translator-websocket.md)
    - `sincro-rtc` と `speech-translator` 間のリアルタイム音声翻訳 WebSocket / msgpack契約
- [固有名詞辞書](contracts/proper-noun-dictionary.md)
    - SpeechRecognizer固有名詞補強で使うCSV辞書仕様

## 開発環境

- [WSL2の開発・動作検証環境](../../utils/setup-devenv/README.md)
    - Ubuntu 26.04への導入スクリプトと確認手順。一括導入は未検証。

## フロントエンド

- [Web UI・UX設計原則](../rules/web-ui-ux.md)
    - サービス全体で満たすべき体験と設計判断の基準。現在の実装仕様とは分けて適用する。
- [アプリの共通枠組み](frontend/app-shell.md)
    - Vite MPA、Reactによるアプリの共通枠組み、制御処理境界
- [ページ構成](frontend/pages.md)
    - 現行 / 試作 / 実験用ページの分類、ビルド、トップページモックと採用画像のプロンプト
- [設定UIとデバッグUI](frontend/setting-and-debug-ui/README.md)
    - 設定UI・デバッグUIの設計と全項目一覧。既定値、入力範囲、表示条件、反映タイミング
- [VAD](frontend/audio/vad.md)
    - フロント側VADと診断Consoleの観測項目
- [背景シーンパッケージ](frontend/scene-packages.md)
- [キャラクター概要](frontend/character/overview.md)
    - VRM描画、会話モード、動作 / 追跡の大枠
- [キャラクター動作](frontend/character/motion.md)
    - 口形、表情、視線、待機 / ジェスチャー、姿勢の変換適用境界
- [キャラクター追跡](frontend/character/tracking.md)
    - CharacterGaze、Face/Pose追跡処理、Worker代替処理

## バックエンドサービス

- [sincro-rtc](backend/services/sincro-rtc.md)
    - WebRTCシグナリング、RTCセッション、パイプライン調停器
- [SpeechExtractor](backend/services/speech-extractor.md)
    - 音声区間抽出
- [SpeechRecognizer](backend/services/speech-recognizer.md)
    - 音声認識と固有名詞補強の接続点
- [TextProcessor](backend/services/text-processor.md)
    - 応答テキスト、チャットメッセージ、テロップ生成
- [AgentServer](backend/services/agent-server.md)
    - Mastra API、管理者用Studio、会話履歴と認証
- [家族長期記憶と3種のチャットバックエンド](backend/services/family-memory-and-chat-backends.md)
    - `specialist` / `family` / `worker` のデプロイ時切替、家族向け4層記憶モデルと非同期統合、管理者メンテナンスおよび Passkey ロール連携境界（実装済み）
- [LLM推論エンジンの分離と軽量チャット構成](backend/services/external-llm-and-lite-chat.md)
    - `SINCRO_LLM_ENGINE` による同梱 `llama-server` と外部 OpenAI 互換 API の分離、`cpu-all` レイアウト、2GB VPS 向け `chat-lite` 構成（実装・ローカル検証済み）
- [VoiceSynthesizer](backend/services/voice-synthesizer.md)
    - 応答テキストから音声フレームへの変換
- [JapaneseAnalyzer](backend/services/japanese-analyzer.md)
    - 日本語テキストからVOICEVOX向けクエリを生成する内部APIと標準解析契約
    - [Mecari実行環境](backend/services/japanese-analyzer-mecari.md): `google/mecari` の固定版取得・ビルド、常駐ワーカー呼出し契約、モデル更新手順
- [SpeechTranslator](backend/services/speech-translator.md)
    - リアルタイム音声翻訳（`translate`）専用サービス、推論エンジン境界、声色参照、配備方針、[利用者向けの導入手順](../guides/realtime-translate.md)

## インフラ

- [ログの保存と検索](infrastructure/logging.md)
    - VictoriaLogsと共通ログ項目、保持期間、[ログを検索する](../guides/logging-search.md) / [ログ記録のプライバシー設定](../guides/logging-privacy.md) / [障害切り分け](../guides/logging-troubleshooting.md) / [回収とバックアップ](../guides/logging-backup.md)

- [Docker Compose](infrastructure/compose.md)
    - Docker Composeプロファイル、環境変数受け渡し、[別端末・WSL2利用](../guides/remote-access.md) / [複数ホスト分散配置](../guides/distributed-deployment.md)
- [配備設定ツール sincromisor-config](infrastructure/config-tool.md)
    - `sincromisor.yaml` からの設定生成・静的検証、対話初期化・分散参加、起動前チェックおよび稼働診断、ラッパー配布
- [コンテナイメージの公開](infrastructure/image-publishing.md)
    - GHCRへの月次更新、認証、旧構成の整理、失敗時の再開
- [Consul](infrastructure/consul.md)
    - サービス発見と代替処理設定
- [保存領域](infrastructure/storage.md)
    - Redis、SeaweedFS、保存データと認証の扱い

## 設計判断

- [ADR-270102 LLM推論エンジンの分離と2GB VPS向け軽量チャット構成](decisions/ADR-270102-external-llm-separation-and-lite-chat.md)
    - `SINCRO_LLM_ENGINE` で推論基盤を分離し、`agent-server` の汎用 OpenAI 互換接続と 2GB VPS 向け `cpu-all` / `chat-lite` を提供する判断（実装・ローカル検証済み）

- [ADR-261228 Passkey認証とユーザー・ロール管理の統合方式](decisions/ADR-261228-passkey-auth-and-role-management.md)
    - 標準 WebAuthn ライブラリによる `sincro-rtc` 統合認証・サーバー側セッション・既定認証無効との両立・MPA 管理画面配置の判断

- [ADR-261228 3種のチャットバックエンド切替と家族キャラクター長期記憶](decisions/ADR-261228-chat-agent-backends-and-family-memory.md)
    - 既定のスペシャリスト構成を維持しつつ、家族キャラクターの長期記憶層と作業エージェントの任意切替を導入する判断

- [ADR-261214 日本語解析サービスの既定化とMecariの自動準備採用](decisions/ADR-261214-japanese-analyzer.md)
    - 独立 `japanese-analyzer` サービスを自動準備ビルド付き Mecari で標準構成へ既定化し、責務分離と他サービス連携を維持する判断

- [ADR-261107 MediaPipe追跡構成の選択](decisions/ADR-261107-mediapipe-tracking-composition.md)
    - 現行Holistic APIとの比較、個別Landmarkerを維持する理由と見直し条件

- [ADR-260726 Pionコーデックの概念実証](decisions/ADR-260726-pion-codec-poc.md)
- [ADR-260222 React移行](decisions/ADR-260222-react-migration.md)
- [ADR-260430重ねて表示する画面の外枠の責務](decisions/ADR-260430-overlay-frame.md)
- [ADR-260412固有名詞認識の補強方針](decisions/ADR-260412-proper-noun-biasing.md)
- [ADR-260517 Sincroの腕IKソルバーの採用](decisions/ADR-260517-sincro-arm-ik-solver-adoption.md)

## 計画中の移行

- [音声認識と後段モデルの比較、音声直接入力の試作](../migration/multimodal-asr/README.md)
    - 認識器の省メモリ化で後段モデルを強化する比較計画と、音声から直接返答する旧試作の設計。

## 完了済みの移行

- [PionへのWebRTC移行](../migration/pion/README.md)
    - 旧Python RTC実装の削除まで完了した移行の記録。現在の通信仕様は契約とサービス設計を参照する。

## 調査資料

- [キャラクターアニメーションの調査とロードマップ](../research/character_animation/roadmap.md)
    - 調査時点の提案と実装状況。現在の動作・追跡仕様はフロントエンドのキャラクター設計を参照する。

## 取り組み計画

- [React移行](initiatives/react-migration.md)
- [固有名詞認識の補強](initiatives/proper-noun-biasing.md)
    - 各段階の実装は完了済み。導入方針と評価観点を参照する。

## 廃止予定と削除済み

- 音声認識は[GPU版NeMoとCPU版TinyASR](backend/services/speech-recognizer.md)を別サービスとして提供し、入力・保存・表層補正を `sincro-recognizer` で共用する。比較検証用に導入していた `gemma-chat`（`speech-recognizer-gemma` / `llama-transcriber`）は撤去済みである。
- Babylon.jsの旧ページと関連実装・依存は削除済み。現行描画はThree.js + VRM 1.0を使う。
- MinIOは利用対象から除外し、旧Compose・Docker定義も削除済み。S3には検証用構成を含めSeaweedFSを使う。現在の保存領域は[保存領域の設計](infrastructure/storage.md)を参照する。

## 保管領域

- [再編前の設計](archive/legacy-flat/README.md): 履歴参照用。通常の変更は現在設計、契約、ADR、取り組み計画へ反映する。
- [旧15章テンプレート](template.md): 既存文書の参照用。新規文書は[文書種別に応じたテンプレート](documentation-guide.md#3-文書種別とテンプレート)を使う。
