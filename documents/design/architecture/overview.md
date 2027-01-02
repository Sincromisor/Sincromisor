# Sincromisor 全体構成

## 要約

- 利用者にプロジェクトやLLMの知識を求めず、既定の設定と `docker compose up` で起動し、同じホストのブラウザーから使えることを基本原則とする。モデル取得・保存先作成・内部認証はサービス側で準備する。

Sincromisorは、ブラウザー上の3Dキャラクターと音声対話するためのサービス基盤である。

- ローカル／オンプレミス環境での提供を前提とし、外部サービスのAPIの採用を前提としない。既定の `SINCRO_LLM_ENGINE=llama` は AgentServer と同梱 LLM を管理下に置く。任意の [外部推論基盤](../infrastructure/compose.md#チャット用llm)（`external`）では AgentServer を維持し、別途用意した OpenAI 互換 API へ接続する。認証が必要な場合は `SINCRO_AGENT_LLM_API_KEY` を設定し、会話や家族記憶の送信範囲を確認する。
- フロントエンドはVite MPAとReactでアプリの共通枠組みを構成し、Three.js / VRM 1.0で画面とキャラクターを描画する。
- サーバーはPion実装の `sincro-rtc` を入口に、`chat` / `sincro` ではGoパイプライン調停器経由でPythonの音声区間抽出、音声認識、テキスト処理、音声合成へ接続し、`translate` では4段パイプラインをバイパスして `speech-translator` へ直結する。
- 通信契約の正本は `documents/design/contracts/` に置き、サービス設計は契約文書へリンクする。

## 対象範囲

- 対象:
    - 全体アーキテクチャ
    - フロントエンド、RTC サーバー、音声処理サービス、サービス発見、ストレージの責務境界
- 非対象:
    - 個別エンドポイント / 送受信データの詳細
    - 個別 UI コンポーネントや VRM 動作の変換の詳細

## 責務

| 領域             | 責務                                                            | 正本文書                                |
| ---------------- | --------------------------------------------------------------- | --------------------------------------- |
| フロントエンド   | UIの共通枠組み、WebRTC 接続、3D キャラクター描画、設定・診断 UI | `frontend/`                             |
| RTCサーバー      | Pion WebRTC シグナリング、セッション、パイプライン調停器接続    | `backend/services/sincro-rtc.md`        |
| 音声パイプライン | 音声フレームからテキスト / テロップ / 音声フレームへの変換      | `backend/services/sincro-rtc.md`        |
| 音声翻訳         | `translate` モードのリアルタイム音声対音声翻訳                  | `backend/services/speech-translator.md` |
| 契約             | WebRTC、DataChannel、WebSocket、辞書仕様                        | `contracts/`                            |
| インフラ         | Docker Compose、配備設定ツール、Consul、Redis、SeaweedFS        | `infrastructure/`                       |

## システムの処理の流れ

```mermaid
flowchart LR
    Browser["ブラウザーのフロントエンド"] -->|HTTP 接続設定 / offer / candidate| RTC["sincro-rtc"]
    Browser -->|WebRTC 音声トラック| RTC
    RTC --> Broker["Goパイプライン調停器"]
    Broker <-->|音声フレーム / 発話区間| Extractor["SpeechExtractor"]
    Broker <-->|発話区間 / 認識結果| Recognizer["SpeechRecognizer"]
    Broker <-->|認識文と履歴 / 応答| TextProcessor["TextProcessor"]
    Broker <-->|応答テキスト / 合成音声| Synthesizer["VoiceSynthesizer"]
    Broker --> RTC
    RTC <-->|translate 音声・訳文| Translator["SpeechTranslator"]
    RTC -->|WebRTC 合成音声トラック| Browser
    RTC -->|DataChannel text_ch / telop_ch| Browser
```

## 変更時の確認

- フロント/サーバー間のエンドポイント、JSON、DataChannel を変える場合は `contracts/frontend-rtc.md` を先に更新する。
- Goパイプライン調停器と下流サービスの msgpack モデルやパスを変える場合は `contracts/audio-pipeline-websocket.md` を先に更新する。
- `sincro-rtc` と `speech-translator` 間の契約を変える場合は `contracts/speech-translator-websocket.md` を先に更新する。
- Docker Compose / 環境変数 / サービス発見を変える場合は `infrastructure/compose.md`・`infrastructure/config-tool.md`・`infrastructure/consul.md` を同時に確認する。
- UI や 3D 表示の変更は `frontend/app-shell.md` と `frontend/character/*` の該当文書を確認する。

## 参照

- [実行時の処理の流れ](runtime-flow.md)
- [フロントエンドのRTC契約](../contracts/frontend-rtc.md)
- [音声パイプラインのWebSocket契約](../contracts/audio-pipeline-websocket.md)
- [音声翻訳のWebSocket契約](../contracts/speech-translator-websocket.md)
- [SpeechTranslatorサービス設計](../backend/services/speech-translator.md)
