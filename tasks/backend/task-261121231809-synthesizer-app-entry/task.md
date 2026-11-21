# 音声合成のコマンド起動とアプリ生成を分ける

## 背景

音声合成のテストは、引数解析とログ設定を置き換えて起動スクリプトを実行し、起動関数の `__globals__` を通してワーカーと保存処理を差し替えている。[音声合成の接続診断テストで保存スレッドを終了する](../../backend/task-261121231807-synthesis-test-lifespan/task.md)で修正した終了経路を引き続き使う。

## 変更範囲

[音声合成の入口](../../../sincromisor-server/voice-synthesizer/VoiceSynthesizerProcess.py)のコマンド用初期化を `main()` にまとめ、設定とサービス発見・ワーカー・保存処理の代役を渡してアプリを生成できるようにする。[保存処理の共有・終了テスト](../../../sincromisor-server/voice-synthesizer/tests/test_cache_writer.py)と[4サービスの接続診断テスト](../../../sincromisor-server/sincro-config/tests/test_websocket_lifecycle.py)の合成ケースから本番の経路を呼ぶ。

## 完了条件

- [x] 読み込み時に引数解析、プロセス名変更、ログ再設定が走らず、テストから実サービスへの接続や待受を伴わずにアプリを生成できる。
- [x] 同一アプリの複数接続は1つの保存処理を共有し、接続ごとの後始末を経てアプリ終了時にそれを閉じる。通常起動では既存のWebSocketプロトコルを使う。

## 確認方法

リポジトリルートで `uv run --group dev --group full pytest sincromisor-server/sincro-config/tests/test_websocket_lifecycle.py -k voice-synthesizer` を実行する。 併せて `sincromisor-server/voice-synthesizer/tests/test_cache_writer.py::test_process_shares_writer_and_closes_it_after_connections` で共有・終了順を確認する。いずれもpytestの自然終了まで確認する。

## 確認結果

4サービスの接続診断16件、合成の保存・起動テスト14件が成功した。合成診断4件は単独でも自然終了し、共有する保存処理を接続終了後に1回だけ閉じることと通常起動のWebSocketプロトコルを確認した。4入口の型検査に合わせて認識経路テストの代役と経路型を明示し、同テストの4件も成功した。保存テスト内の今回触れていないケースに既存の型指摘5件が残る。
