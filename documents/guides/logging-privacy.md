# ログ記録のプライバシー設定と保持期間

## 目的と前提

音声認識・会話の本文や、音声合成の読み上げ本文を中央ログへ残すかどうか、および中央ログの保持期間を切り替える手順である。対象サーバーのリポジトリルートで操作する。設定キーの定義は [認証・ログ設定例](../../examples/env/auth-logging.env) を参照する。

## 対話・音声合成の本文記録を切り替える

個人利用を前提に、既定では両方の記録が有効（`true`）である。無効にする場合は `env/auth-logging.env` の該当行の `#` を外して `false` に設定する（空欄や `true` / `false` 以外の値は起動エラーになる）。

| 設定                              | 記録する内容                                           | 変更後に再作成するサービス                                                                                     |
| --------------------------------- | ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| `SINCRO_LOG_CONVERSATION_ENABLED` | 音声認識、利用者入力、応答の本文                       | `speech-extractor`、`speech-recognizer`、`text-processor`、`voice-synthesizer`、`agent-server`、`llama-server` |
| `SINCRO_LOG_SYNTHESIS_ENABLED`    | 読み上げ本文、話者・生成条件、キャッシュ結果、処理時間 | `voice-synthesizer`、`vector`                                                                                  |

両方を無効にする例:

```dotenv
SINCRO_LOG_CONVERSATION_ENABLED=false
SINCRO_LOG_SYNTHESIS_ENABLED=false
```

会話を終えてから対象サービスを再作成する（`restart` では環境変数の変更が反映されない）。

```sh
docker compose up -d --no-deps speech-extractor speech-recognizer text-processor voice-synthesizer agent-server llama-server vector
```

片方だけ変更した場合は表の該当サービスのみを指定する。分散配置では各ホストの設定を揃え、配置済みサービスだけを再作成する。

### 記録を止めたときの注意点

- 変更前に保存済みのログ、Mastra の会話履歴、認識音声・結果の S3 保存、Redis/S3 の音声キャッシュは削除されない。
- 処理段階・成否・会話 ID は引き続き記録されるため、基本的な障害切り分けは行える。
- VOICEVOX の要求 URL は中央へ送られる前に Vector で除去されるが、コンテナ削除やローテーションまで Docker のローカルログキャッシュ（`docker compose logs`）に残り得る。

## ログの保持期間を変える

中央ログ（VictoriaLogs）の保持期間は `env/auth-logging.env` の `SINCRO_LOG_RETENTION`（既定 `7d`）で指定する。変更後は中央ホストで `victoria-logs` を再作成する。

```sh
docker compose up -d --no-deps victoria-logs
```

保持期間は容量上限ではないため、ディスク空き容量は別途監視する。期限外のログは投入時にも破棄されるため、必要な記録は期限前に [ログの回収とバックアップ・復元](logging-backup.md) で退避する。
