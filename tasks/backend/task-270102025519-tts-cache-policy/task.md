# 合成音声キャッシュの無効化と短文限定に対応する

## 背景と目的

RedisとS3を毎回参照し、再利用の少ない長文でも完成音声を蓄積している。高速な合成では保存を省きたい。

## 完了条件

- [x] `SINCRO_SYNTHESIZER_CACHE_POLICY=off|short|all` を追加する。標準は従来相当の `all`。`short` は合成要求の `message` の文字数が `SINCRO_SYNTHESIZER_CACHE_MAX_CHARS` 以下の場合だけ対象とする。正の整数で調整でき、初期値は16文字とする。
- [x] `off` はRedis・S3の探索、接続、認証要求、保存スレッドを省く。対象外の要求はキー生成、参照、昇格、保存用PCM蓄積・WAV構築を通らず、合成・再生・取消が成立する。逐次と完全音声の両方に適用する。
- [x] 対象の要求は既存の解析版照合、障害時の保存抑止、Redis期限とS3からの昇格を維持する。既存データは削除しない。

## 変更範囲

[プロセス](../../../sincromisor-server/voice-synthesizer/VoiceSynthesizerProcess.py)、[キャッシュ管理](../../../sincromisor-server/voice-synthesizer/src/voice_synthesizer/VoiceSynthesizer/VoiceCacheManager.py)、[逐次配信](../../../sincromisor-server/voice-synthesizer/src/voice_synthesizer/voice_stream.py)と設定引数。`examples/env/advanced.env`、`compose/voice-synthesizer.yml`、[合成設計](../../../documents/design/backend/services/voice-synthesizer.md)と[保存設計](../../../documents/design/infrastructure/storage.md)を同期する。起動依存の解除は [認識保存と合成キャッシュを使わない構成の起動依存を外す](../../infrastructure/task-270102025521-optional-speech-storage/task.md)。

## 確認方法

日本語の境界長と超過、`all` の命中、`off` で保存先のない接続と正常終端を対象テストで確認する。配布設定でComposeの変数展開を確認する。

## 確認結果

音声合成テスト237件成功、1件スキップ。日本語16・17文字の境界、対象外の逐次・完全音声と取消、保存先を探索しない接続を確認した。Ruff、本番コードと新規テストの型検査、構造検査、配布設定の展開を確認した。既存の保存テストに型エラーが残る。
