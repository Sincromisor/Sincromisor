# Python APIの死活確認ログを安全に分類し正常応答を集約する

## 背景と変更範囲

[Python共通ロガー](../../../sincromisor-server/sincro-config/src/sincro_config/SincromisorLoggerConfig.py)は第三者ライブラリの自由文を除去するため、`uvicorn.access` が出力する正常な死活確認ログと業務APIの失敗ログが、どちらも同じ `library_log` になってしまう。音声区間抽出・音声認識（各実装）・テキスト処理・音声合成の4サービスが利用する共通のログ出力経路でこれらを安全に分類し、正常な死活確認ログを集約する。

対象はPython共通ロガーの分類・集約処理と設計文書の同期に限定し、各サービスのAPI仕様やConsulの死活確認設定は変更しない。

## 完了条件

- [ ] 既知の4サービス（`SpeechExtractor`・`SpeechRecognizer`・`TextProcessor`・`VoiceSynthesizer`）の死活確認パス（`GET /api/v1/<サービス名>/statuses`）に対する2xx応答をプロセスごとに集計し、平常時は対象期間と成功件数を定期要約ログとして出力する。死活確認の非2xx応答と、異常から復旧した最初の2xx応答はステータスコード付きで個別に出力する。
- [ ] 業務APIの非2xx応答も、固定の `event` と `http_status` で検索できるようにする。判別できないアクセスログは既存の安全な `library_log` 出力に戻す。URL・クエリ・リクエスト本文・ヘッダー・クライアントアドレス・元のログ引数は出力しない。
- [ ] 標準出力とファイル出力など複数の出力先（ハンドラー）を併用しても、同じリクエストが二重に集計されないこと。[ログ基盤設計](../../../documents/design/infrastructure/logging.md)に、対象パス、集計周期、検索項目を記す。

## 確認方法

[共通ロガーのテスト](../../../sincromisor-server/sincro-config/tests/test_json_logging.py)と採用しているUvicornのアクセスログ形式を使う。正常応答の繰り返しに、死活確認の503応答、復旧後の200応答、別パスの500応答を混ぜ、出力順、要約件数、テスト用の秘密文字列が出力されないことを確認する。
