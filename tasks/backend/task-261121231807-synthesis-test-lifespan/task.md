# 音声合成の接続診断テストで保存スレッドを終了する

## 背景

音声合成の接続診断テストは成功を表示した後も終了しない。テスト用の `uvicorn.run` が接続処理だけを直接呼び、アプリ終了時に閉じるはずの `voice-cache-writer` が残る。

## 変更範囲

[4サービスの接続診断テスト](../../../sincromisor-server/sincro-config/tests/test_websocket_lifecycle.py)の模擬サーバーで、接続開始から終了までをFastAPIの `lifespan_context(app)` 内で実行する。[保存処理の既存テスト](../../../sincromisor-server/voice-synthesizer/tests/test_cache_writer.py)に同じ使い方がある。修正箇所はテスト側とする。

## 完了条件

- [x] 音声合成の正常切断ケースだけを別プロセスで実行し、成功表示の後にpytestが自力で終了コード0を返す。
- [x] 音声合成の異常切断、送信失敗、取消の既存ケースも同じ終了処理を通り、診断内容の検査に通る。

## 確認方法

リポジトリルートで `uv run --group dev --group full pytest sincromisor-server/sincro-config/tests/test_websocket_lifecycle.py -k voice-synthesizer` を実行する。 正常切断だけを選ぶ場合は `-k 'voice-synthesizer and normal and not abnormal'` を使う。終了待ちの再現時は外側に時間制限を設ける。

## 確認結果

正常切断を単独のpytestプロセスで実行し、1件成功後に自然終了した。異常切断・送信失敗・取消を含む合成の4件も成功し、終了コード0を確認した。
