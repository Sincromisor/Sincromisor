# 配備時に合成エンジンを選び音声合成サービスへ接続する

## 背景と目的

[合成サービス](../../../sincromisor-server/voice-synthesizer/VoiceSynthesizerProcess.py)は接続時に必ずVOICEVOXを探索する。配備側が選択した合成方式だけで同じWebSocketを提供する。

## 完了条件

- [x] `SINCRO_SYNTHESIZER_ENGINE=voicevox|irodori|chibi` を起動時に検証し、未指定はVOICEVOXとする。選択した方式の設定・モデルだけを必要とし、他方式へ暗黙に戻さない。新方式はVOICEVOXやJapaneseAnalyzerを探索しない。
- [x] サービスが子プロセスを共有し、初期化失敗時は利用可能として登録せず終了時に回収する。個別の接続終了で他接続の処理を壊さない。キャッシュ方針・識別、取消、診断時間を実際の逐次配信につなぐ。

## 変更範囲

[設定とワーカー](../../../sincromisor-server/voice-synthesizer/src/voice_synthesizer/)、Consul登録、[合成設計](../../../documents/design/backend/services/voice-synthesizer.md)を同期する。既存の完全音声用APIはVOICEVOXの範囲に保つ。配布設定・コンテナ選択は [選択した合成エンジンだけをComposeで起動する](../../infrastructure/task-270102025521-tts-compose-selection/task.md)。

## 確認方法

選択別の生成・未選択依存への非接続を対象テストで確認する。実際の `/api/v1/VoiceSynthesizer/synthesize` で各追加方式の短文を流し、Goが解釈できる先頭・PCM・終端と取消を確認する。

## 確認結果

合成テスト256件成功、1件スキップ。Ruff・ty・全体の gate も成功。両方式で実モデルを使った WebSocket 2接続、片方の切断、短文の正常終端・取消・再合成と先頭メタデータを確認。終了処理中の切断による待機を修正し、回帰試験を加えた。
