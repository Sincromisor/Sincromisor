# 文章処理のコマンド起動とアプリ生成を分ける

## 背景

文章処理の入口をテストから読み込むだけで、呼出元の引数解析、プロセス名の変更、ログ設定が走る。接続監視のテストは、本番の設定を取得するためにPythonの構文木を検索している。

## 変更範囲

[文章処理の入口](../../../sincromisor-server/text-processor/TextProcessorProcess.py)のコマンド用初期化を `main()` にまとめ、設定とワーカーを指定してFastAPIアプリを組み立てられるようにする。[接続監視テスト](../../../sincromisor-server/text-processor/tests/test_playback_keepalive.py)からも本番と同じUvicornの設定を取得できる形にする。[4サービスの接続診断テスト](../../../sincromisor-server/sincro-config/tests/test_websocket_lifecycle.py)の文章処理ケースを新しい入口に合わせる。

## 完了条件

- [x] 呼出元独自の引数があっても入口を読み込める。偽のワーカーと設定でアプリを生成し、Consulへの登録やHTTP待受を始めずに接続処理を確認できる。
- [x] 通常起動は従来のコマンドと設定を使い、状態確認、`chat` と `sincro` の経路、Pingの期限設定を維持する。接続監視テストは構文木の解析を必要としない。

## 確認方法

リポジトリルートで `uv run --group dev --group full pytest sincromisor-server/sincro-config/tests/test_websocket_lifecycle.py -k text-processor` を実行する。 併せて `sincromisor-server/text-processor/tests/test_playback_keepalive.py` でPong遅延時の既存ケースを確認する。

## 確認結果

呼出元のpytest引数を保持した状態でアプリを生成して接続診断4件が成功した。実際のPing期限設定を使ったPong遅延テスト2件、変更ファイルのRuff検査も成功した。
