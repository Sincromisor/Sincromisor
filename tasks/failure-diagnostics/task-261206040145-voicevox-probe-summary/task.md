# VOICEVOXの死活確認ログを音声生成の記録設定に合わせて集約する

## 背景と変更範囲

[VOICEVOXのConsul監視設定](../../../Docker/voicevox/voicevox-template.json)は `GET /version` で死活確認を行う。一方、[Vectorの正規化設定](../../../configs/vector.toml)は音声生成の詳細記録（`SINCRO_LOG_SYNTHESIS_ENABLED`）を無効にすると、アクセスログからパス情報を除去する。先行の[フロントエンド死活確認ログ集約](../task-261206040145-frontend-probe-summary/task.md)で作る集約処理に、VOICEVOXの死活確認ログを接続する。

対象はVectorの設定・テストと設計文書に限定し、VOICEVOX ENGINE本体の設定やDockerのjournal原本の保持方法は変更しない。

## 完了条件

- [x] 収集元が `sincro-voicevox` であり、HTTPメソッド・パス・ステータスコードを正確に識別できたクエリ文字列なしの `GET /version` のアクセスログだけを集約対象とする。`/version` は固定の死活確認対象名に変換し、集約処理に生のログ行を渡さない。
- [x] `SINCRO_LOG_SYNTHESIS_ENABLED` の有効・無効にかかわらず、正常な2xx応答の対象期間・成功件数、非2xx応答、異常から復旧した最初の2xx応答を中央ログで検索できる。通常の音声合成リクエストや判別不能なログ行には、設定に応じた既存の正規化処理を適用する。
- [x] 記録無効時（`SINCRO_LOG_SYNTHESIS_ENABLED=false`）は、中央ログへ送る全属性からリクエストURLやURLエンコードされた読み上げ本文を除外する。Dockerのjournal原本と中央ログそれぞれに残る範囲を[音声生成のログ設計](../../../documents/design/infrastructure/logging.md#音声生成)に反映する。

## 確認方法

[Vectorのテスト](../../../configs/vector-tests.toml)に採用しているVOICEVOX ENGINEのアクセスログ形式を入力する。死活確認の200応答の反復、503応答、復旧後の200応答、テスト用の読み上げ本文を含む音声合成APIの500応答を、記録有効・無効の両設定で流し、集約結果と通常APIの失敗ログが残ること、および記録無効時の全出力にテスト用の本文が含まれないことを確認する。

## 確認結果

Vector 0.60.0の固定入力15件を音声生成の記録有効・無効の両方で実行し通過した。死活確認の集約・個別出力、通常APIの500とクエリ付き要求の分離、無効時に自由文とURLエンコード本文が残らないことを確認した。
