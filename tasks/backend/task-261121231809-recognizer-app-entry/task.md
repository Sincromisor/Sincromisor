# 音声認識のコマンド起動とアプリ生成を分ける

## 背景

音声認識の接続テストは、本番の経路を取得するためにプロセス引数、サービス発見、Uvicornを差し替え、スクリプトを実行している。

## 変更範囲

[音声認識の入口](../../../sincromisor-server/speech-recognizer-nemo/SpeechRecognizerNemoProcess.py)で、コマンド用の `main()` と、設定・認識処理を受け取るアプリ生成を分ける。認識器と保存処理の生成・終了順序は既存の起動処理が担う。[受信バッファの経路テスト](../../../sincromisor-server/speech-recognizer-nemo/tests/test_receive_buffer.py)と[4サービスの接続診断テスト](../../../sincromisor-server/sincro-config/tests/test_websocket_lifecycle.py)の認識ケースを移す。

## 完了条件

- [x] 読み込み時に引数解析、プロセス名変更、ログ再設定が走らず、実モデルやConsulを起動せずに認識の本番経路を呼べる。
- [x] 既存の開始コマンド、受信上限、認識後の応答を保つ。認識器の初期化失敗時には保存処理を閉じ、通常終了時には認識器を閉じてから保存処理を閉じる。

## 確認方法

リポジトリルートで `uv run --group dev --group full pytest sincromisor-server/sincro-config/tests/test_websocket_lifecycle.py -k speech-recognizer-nemo` を実行する。 併せて `sincromisor-server/speech-recognizer-nemo/tests/test_receive_buffer.py` で実際の経路への入出力とUvicornの受信上限を確認する。

## 確認結果

接続診断4件、受信バッファと起動・終了順の4件が成功した。通常経路で1 MiBの受信上限と認識器→保存処理の終了順、認識器の初期化失敗時の保存処理の終了を確認した。
