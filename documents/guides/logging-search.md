# ログを検索する

## 目的と前提

VictoriaLogs の検索画面（VMUI）から、各サービスの稼働ログや会話ごとの処理履歴を検索する手順である。

既定の `full,chat` 構成では、同一 Compose プロジェクトのコンテナの標準出力・標準エラーを自動で収集・保存する（既定保持期間 `7d`）。収集の仕組みは [ログ基盤設計](../design/infrastructure/logging.md) を参照する。

## 検索画面を開く

中央ログを動かす PC のブラウザーで [http://127.0.0.1:9428/select/vmui/](http://127.0.0.1:9428/select/vmui/) を開く。

- 既定の公開先は `127.0.0.1` のみである。一般利用者向けの画面公開に合わせて外部へ公開しない。
- ヘッドレス Linux サーバーや別 PC から確認する場合は、SSH ポートフォワードで接続する。

```sh
ssh -L 9428:127.0.0.1:9428 <ユーザー>@<サーバー>
```

## 基本的な LogsQL 検索例

期間はまず直近 1 時間（`_time:1h`）とし、見つからなければ広げる。ログの時刻は UTC で記録されるため、タイムゾーンの差に注意する。

| 調べたいこと          | 検索例                                                                        |
| --------------------- | ----------------------------------------------------------------------------- |
| 直近 1 時間すべて     | `_time:1h`                                                                    |
| 音声認識サービス      | `_time:1h service:="speech-recognizer"`                                       |
| エラーのみ            | `_time:1h level:="error"`                                                     |
| 特定の会話            | `_time:1h session_id:="example-session"`                                      |
| 同じ会話の RTC エラー | `_time:1h service:="sincro-rtc" level:="error" session_id:="example-session"` |
| サービス別の行数集計  | `_time:1h \| stats by (service, event, level) count() as rows`                |

- `example-session` は架空の例である。見つけたログの実際の `session_id` へ置き換える。
- 起動前の失敗は会話 ID を持たないため、期間と `service` で探す。分散配置では `host:="rtc01"` のようにホスト識別子を加える。

## 関連ガイド

- 会話本文や音声合成の記録 ON/OFF・保持期間の変更: [ログ記録のプライバシー設定](logging-privacy.md)
- 字幕・音声・サービス探索・収集途切れの調査: [ログを使った障害切り分け](logging-troubleshooting.md)
- 停止中ログの回収・バックアップと復元: [ログの回収とバックアップ・復元](logging-backup.md)
