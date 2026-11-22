# 音声合成サービス

文章処理の結果からVOICEVOXで音声を合成し、音声区間と読み上げのタイミングをRTCへ返す。[WebSocketの入口](VoiceSynthesizerProcess.py)で接続ごとの処理を組み立てる。音声の分割やキャッシュの扱いは[音声合成の設計](../../documents/design/backend/services/voice-synthesizer.md)を参照する。

## テスト

リポジトリのルートで[音声合成のテスト](tests/)を実行する。

```sh
uv run --group dev --group voice-synthesizer pytest sincromisor-server/voice-synthesizer/tests
```
