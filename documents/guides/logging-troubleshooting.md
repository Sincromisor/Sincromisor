# ログを使った障害切り分け

## 目的と前提

会話中に字幕が出ない、音声が再生されない、サービスが見つからない、中央ログが途切れたといった症状を [ログ検索画面](logging-search.md) と `docker compose logs` で切り分ける手順である。

## 字幕が出ないとき

会話 ID（`session_id`）が分かれば、RTC の処理段階を時系列で並べる。会話 ID がまだ無い場合は `_time:1h event:="browser_diagnostic"` で対象端末の記録を探す。記録自体がなければ、端末のマイク許可・HTTPS 接続・フロント到達性を確認する。

```logsql
_time:1h service:="sincro-rtc" session_id:="example-session" | sort by (_time)
```

| 最後に確認できた段階               | 次に確認すること                                                                                                                                                           |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 接続試行                           | `pipeline_connect_failed` の `peer`・`connect_stage`・`reason` と再試行後の `pipeline_connect_result` を見る。                                                             |
| `stage=recognition_request_sent`   | 同じ `session_id`・`speech_id` の `recognizer_result_received` を探す。無ければ認識器側の処理や WebSocket 終了を調べる。要求自体が無ければマイク入力と区間抽出を確認する。 |
| `stage=recognizer_result_received` | 認識結果は RTC に届いている。利用者字幕が出なければ RTC の `operation=publish_text` 失敗と DataChannel を調べる。暫定認識のみの間は応答処理へ進まない。                    |
| `stage=processor_request_sent`     | 同じ `sequence_id` の `conversation_processing` と `processor_result_received`、AgentServer の `agent_request_*` を確認する。                                              |
| `stage=processor_result_received`  | `end_of_response=true` なら返答受信済み。字幕が出なければ RTC の出力・DataChannel・端末描画を確認する。                                                                    |

段階によって付与される ID（`session_id` / `speech_id` / `sequence_id` / `generation`）が異なるため、4 つすべてを同時に絞り込まない。

## 返答字幕は出るが音が出ないとき

合成要求から RTC 受信までを並べる。

```logsql
_time:1h session_id:="example-session" (stage:="processor_result_received" OR event:="synthesis_received" OR event:="synthesis_processing" OR event:="synthesis_generated" OR event:="synthesis_delivery" OR stage:="synthesizer_result_received" OR event:="pipeline_interrupted") | sort by (_time)
```

1. `processor_result_received` の `voice_text_present` が `true` なのに `synthesis_received` が無ければ、RTC の `operation=send_synthesis` 失敗と合成サービスへの接続を確認する。
2. 合成側では `synthesis_processing`・`synthesis_operation` で生成・キャッシュ・VOICEVOX の失敗を、`synthesis_delivery` で RTC 向け送信失敗を調べる。
3. RTC に `stage=synthesizer_result_received` が届いていれば、`operation=encode_opus` / `write_rtp` の失敗と、端末側のミュート・音量・出力デバイス・再生許可を確認する。

## サービスが見つからないとき

探索・登録・DNS 監視をまとめて時系列確認する。

```logsql
_time:1h (event:="service_discovery" OR event:="service_registration" OR event:="bandog_dns") | sort by (_time)
```

| 最初に見つかった異常                                           | 次に確認すること                                                                                             |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Python の `no_passing_instances`、RTC の `no_healthy_instance` | Consul から応答はあるが正常候補が 0 件。登録元の `stage=register` と対象コンテナのヘルスチェックを確認する。 |
| 探索の `connection_failed` / `timeout`                         | 呼び出し元から共有 `consul-agent` への接続が失敗している。`consul-agent` の稼働状態を確認する。              |
| `bandog_dns` の異常                                            | 対象サービスの登録状態と `bandog` の DNS 接続先を確認する。                                                  |

## 中央ログが途切れたとき

中央で異常を調べられる場合は次を検索する。

```logsql
_time:1h event:="observer_query" status:="critical"
```

- `delivery_retrying`: 送信先（`log-router` / `victoria-logs`）の到達性・バッファ滞留を確認する。
- `delivery_discarded`: 同期間の `event:="logging_discarded"` の件数を確認する。
- `collector_unavailable` / `collector_state_stale`: Vector の稼働と Fluent 受信ポートを確認する。

中央自体へ繋がらない場合は、出力元ホストのリポジトリルートでローカルログを確認する（Docker のデュアルロギングキャッシュにより、中央停止中も `docker compose logs` で確認できる）。

```sh
docker compose ps --all vector log-observer log-router consul-agent consul-logging-registrar
docker compose logs --tail 100 vector log-observer log-router
docker compose logs --tail 100 <対象サービス名>
```

ループバックの `24224` 番ポートがホスト上の他サービスと競合する場合は、`env/advanced.env` の `SINCRO_LOG_COLLECTOR_PORT` を空きポートへ変更し、全サービスを再作成する。
