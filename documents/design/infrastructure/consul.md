# インフラ: Consul

## 要約

- Consulはバックエンドマイクロサービスのサービス発見に使う。
- Goパイプライン調停器とPion RTCは処理担当サービスをConsulから解決し、未解決時は代替処理設定を使う。
- サービス名や公開用の待受設定を変える場合はDocker Composeと設定クラスを同時確認する。

## 対象範囲

- 対象
    - Consulエージェント
    - サービス登録
    - 処理担当サービスの発見
    - 代替処理ホスト / ポート
- 非対象
    - Consulクラスタ運用の詳細
    - 下流サービスの内部処理

## 責務

- 各ホストには1つの共有クライアントエージェント `consul-agent`（`compose/consul-agent.yml`）を配置し、同一ホスト上の全サービスがこのエージェント経由で登録・参照・DNS解決を行う。
- 各サービスは起動時に `consul-agent:8500` へ登録する。
- Pion RTCは `RTCSignalingServer` として同一ホストの `consul-agent` へ、
  `SINCRO_PION_SERVICE_BIND_HOST` で解決したアドレスと `/health/ready` 確認（10秒間隔、5秒時間切れ、重大状態になってから10分後に登録解除）を登録する。`draining` 開始直後に解除する。
- Goパイプライン調停器はSpeechExtractor / SpeechRecognizer / TextProcessor / VoiceSynthesizerの到達先を解決する。
- 既存のサービスはConsulが使えない場合に代替処理ホスト / ポートを使う。CPU認識器は正常なConsul登録を必須とする。

## 認識器の探索

NeMoは`SpeechRecognizer`、CPUは`SpeechRecognizerCPU`として登録する。CPUはモデル検証と読込みを終えてから登録し、
`/api/v1/SpeechRecognizerCPU/statuses`で死活確認する。WebSocketは全認識器とも`/api/v1/SpeechRecognizer/recognize`を使う。
Goは配置と会話モードから選んだサービスを、接続世代ごとに`passing=true`で探索する。
CPUが未登録、異常、またはConsulに到達できない場合は接続失敗とし、既存の回復処理へ渡す。
共通の代替接続先は同じパスをNeMoへ転送するため、CPUでは使わない。
4接続の世代管理で使う認識段階の論理名は`SpeechRecognizer`を維持する。

## VOICEVOXの登録と終了

`start-voicevox.sh`は `SincroVoiceVox`を内部ポート50021で登録する。
非rootユーザーの `/home/voicevox/.local/voicevox-template.json`を原本に、同じディレクトリへ設定済みJSONを生成する。
コンテナのIPは再作成まで固定とし、30秒間隔で同じ登録を更新する。コンテナ再作成時には新しいIPで登録する。
HTTP死活確認は `/version`を使う。

起動シェルはEngineと再登録ループの両方を所有する。TERM / INTでは再登録ループと待機用の子を止め、
Engineを停止・回収してから登録を解除する。Engine異常終了または再登録失敗でも残りの子を回収し、
終了コードをComposeへ伝える。Consul CLIは各呼出し3秒を上限とし、TERM後も終了しなければ1秒後に強制終了する。
登録中の通信停止でEngineの停止や解除処理が無期限に待たされることを防ぐ。他サービスの共通IP監視処理は変更しない。

## 日本語解析の登録と探索

[日本語解析サービス](compose.md#日本語解析サービス)は `SINCRO_ANALYZER_HOST` / `SINCRO_ANALYZER_PORT`（既定 `0.0.0.0:8008`）で待ち受け、
`SINCRO_ANALYZER_PUBLIC_BIND_HOST` / `SINCRO_ANALYZER_PUBLIC_BIND_PORT`（既定 `japanese-analyzer:8008`）を解決して `JapaneseAnalyzer` を登録する。ポートを変えるときは両方を揃える。
Composeの `SINCRO_ANALYZER_CONSUL_AGENT_HOST` / `SINCRO_ANALYZER_CONSUL_AGENT_PORT` を共通設定の `SINCRO_CONSUL_AGENT_HOST` / `SINCRO_CONSUL_AGENT_PORT` に渡す（既定 `consul-agent:8500`）。

共通レポーターは30秒ごとに登録を更新し、エージェントは10秒ごとに `/api/v1/JapaneseAnalyzer/statuses` を確認する。
Compose停止時にはSIGINTでPythonの終了処理を通し登録を解除する。異常終了で解除できない場合はcriticalが10分続くと自動解除の対象になる。
`bandog` の必須監視には含めない。次の一覧で登録先を確認し、停止後は `?passing=true` を外して登録自体が消えたことを確かめる。

```sh
docker compose exec consul-agent wget -qO- 'http://127.0.0.1:8500/v1/health/service/JapaneseAnalyzer?passing=true'
```

解析要求ごとに `SincroVoiceVox` の正常な登録を引き直す。VOICEVOX再作成後の新IPが正常になれば次の要求から利用できる。候補がない間はエラーを返し、固定先への再試行は行わない。

## 音声翻訳の登録と探索

[任意の音声翻訳](compose.md#任意の音声翻訳)は `consul-agent:8500` を使い、`SpeechTranslator` として登録する。
待受先は既定で `0.0.0.0:8009`、登録先は `SINCRO_TRANSLATOR_PUBLIC_BIND_HOST` / `SINCRO_TRANSLATOR_PUBLIC_BIND_PORT`（既定 `speech-translator:8009`）で指定する。
`/api/v1/SpeechTranslator/statuses` の死活確認を行い、RTCは `passing=true` で利用可能な候補を探索する。詳細は[音声翻訳サービスの設計](../backend/services/speech-translator.md#設定と配備)を参照する。

リポジトリのルートで次を実行し、正常な登録と接続先を確認する。

```sh
docker compose --profile translate exec consul-agent wget -qO- 'http://127.0.0.1:8500/v1/health/service/SpeechTranslator?passing=true'
```

停止時はSIGINTで終了処理を通して登録を解除する。共有エージェントを稼働させたまま翻訳サービスを停止し、登録自体が消えたこと（空配列）を確認する。

```sh
docker compose --profile translate stop speech-translator
docker compose --profile translate exec consul-agent wget -qO- 'http://127.0.0.1:8500/v1/health/service/SpeechTranslator'
```

翻訳サービスは任意追加のため、bandogの必須監視には含めない。

## フロントの再起動時の登録

フロントの起動スクリプトは `frontend-template.json`を原本として保持し、
現在のコンテナIPを埋め込んだ `frontend-configured.json`を生成して同一ホストのエージェントへ登録する。
原本を直接書き換えると、コンテナ再起動時に古いIPが残り、死活確認に失敗して登録が消える。
`bandog`が異常を示す場合は、監視対象ごとのConsul DNS応答と登録先IP、実際のコンテナIPを照合する。
フロント自身のHTTP死活確認成功だけではConsul登録の正常性は保証されない。

## 複数ホストのエージェント

AgentServerは `chat` 専用の登録コンテナ `consul-chat-registrar` が設定ファイル
`Docker/agent-server/consul-service.json` から共有 `consul-agent` へ `AgentServer`（ID: `agent-server`）として登録する。
登録先は同じComposeネットワーク内の `agent-server:4111` で、コンテナIP変更時も名前で解決する。
他ホストから生成APIへ接続するための広告ではなく、`compose-internal` タグを持つ内部サービスの稼働監視である。
TCP確認を10秒間隔・5秒時間切れで行い、管理者トークンをConsulへ渡さない。
認証付きAPIの準備確認はDocker側の死活確認が担い、LLMの準備完了までは保証しない。
停止中はcriticalとして登録を維持し、再起動でpassingへ戻す。共有エージェントの再作成時も永続ボリュームと60秒周期の再登録により登録を維持する。
TextProcessorの接続先は従来どおり設定URLを使う。

`SINCRO_LLM_ENGINE=llama`（既定）では同じ `consul-chat-registrar` が `Docker/agent-server/consul-llama-service.json` から
`LlamaServer`（ID: `llama-server`、内部アドレス `llama-server:8080`、タグ `compose-internal`）も登録する。
`http://llama-server:8080/health` を10秒間隔・5秒時間切れで確認し、モデルロード中の503や停止をcriticalとする。
AgentServerと同様に登録を維持し、復旧後はpassingへ戻す。`external` では AgentServer だけを登録し、外部 API に対して課金やレート制限を伴う定期確認は行わない。以前の登録を解除する方法は[推論基盤の切替](compose.md#チャット用llm)を参照する。

## bandogによる全体監視

`Docker/consul/bandog.sh` は既存の音声処理・保存・RTC・フロントと、選択した会話バックエンドの
Consul DNS応答を10秒ごとに確認する。未登録・critical・DNS到達不能を失敗として数え、
`/services.status` が0の場合だけDockerの死活確認が成功する。
これは各サービスのConsul死活確認に基づく判定であり、会話生成そのものの成功を保証しない。
配置ホストのプロファイルによる監視の省略はしない。`full` / `backend` / `external` / `primary` で bandog を起動した場合も、
`SINCRO_CHAT_BACKEND=specialist` / `family` では別配置を含めて `AgentServer` を必須とし、同梱時だけ `LlamaServer` も監視する。`worker` では両サービスを必須監視から外す。未知のバックエンドまたは推論基盤の設定は異常状態を残して監視を終了する。

認識器の監視名は `SINCRO_RECOGNIZER_LAYOUT` に従う。`current` はNeMo、`cpu-chat`、`cpu-sincro`、`cpu-all` はCPUを必須とする。`cpu-sincro` ではAgentServerとLlamaServerを監視しない。
CPU専用ではNeMoの不在を異常に数えず、CPUの不在は異常となる。未知の配置値は異常状態を残して監視を終了する。

登録設定の追加・変更を既存環境へ反映するときは、リポジトリのルートで次を実行する。

```sh
docker compose --profile chat up -d --no-deps consul-chat-registrar
docker compose restart bandog
```

## 複数ホストの接続設定

全メンバーは `SINCRO_CONSUL_ADVERTISE_ADDR` に相互到達可能な管理IPv4を指定する。空欄では従来どおりConsulが広告先を自動選択する。
標準構成はConsulをホストへ公開しない。分散配置では `compose/distributed.yml` を重ね、
`SINCRO_CONSUL_PUBLISH_HOST` に管理IPv4を指定してサーバーRPCとLAN gossipだけを公開する。
この変数は同じ追加ファイル内のRTC・下流API・分散 S3（TCP 8333）の公開先にも使う。
管理UI/APIが必要なら `compose/management.yml` でサーバーHTTP 8500をループバックへ追加する。
選択方法と既存環境の移行は[Compose設計](compose.md#公開ポートの選択)を参照する。

サーバーのRPC TCP 8300とLAN gossip TCP/UDP 8301は管理経路で到達可能にする。各ホストの共有クライアントエージェント `consul-agent` はノード名 `agent-<SINCRO_LOG_HOST>` と固定のLAN gossipポート TCP/UDP 8311を使い、Docker埋め込みDNS `127.0.0.11` へ再帰問い合わせを行う。

| コンポーネント                | ポート       | 用途                   |
| ----------------------------- | ------------ | ---------------------- |
| `sincro-consul-server`        | TCP 8300     | サーバーRPC            |
| `sincro-consul-server`        | TCP/UDP 8301 | サーバーLAN gossip     |
| `consul-agent`（各ホスト1台） | TCP/UDP 8311 | クライアントLAN gossip |

各ホストの `consul-agent` は `SINCRO_CONSUL_SERVER_HOST:8301` へ参加する。DNSの8600と参加先8301は同じサーバーを指す。
`consul-agent` のHTTP 8500とDNS 8600はComposeネットワーク内部専用とし、ホストへ公開しない。

**破壊的変更（旧サービス別エージェントからの移行）**: サービスごとの `consul-agent-*` コンテナおよび `compose/distributed.yml` の TCP/UDP 8312〜8324 公開を廃止し、ホスト単位の `consul-agent`（TCP/UDP 8311）へ統合した。既存環境を更新する場合は、対象のComposeファイルとプロファイルを選んだ状態で旧 `consul-agent-*` コンテナを停止・撤去してから `docker compose up -d` で新構成を反映する。不要になった旧 `consul-agent-*-data` ボリュームは稼働確認後に管理者が明示削除する。

## 長期停止後の起動

Consulは保存データの最終稼働時刻が `server_rejoin_age_max`を超えると起動を拒否する。
標準値は `168h`（7日）で、古いサーバーがクラスタへ再参加することを防ぐ仕組みである。
仕様は[Consul公式設定資料](https://developer.hashicorp.com/consul/docs/reference/agent/configuration-file/general)を2026-09-06に確認した。

このComposeは `-bootstrap-expect=1`の単一サーバー構成であるため、開発休止後も保存データを使って再開できるよう、
`compose/consul-server.yml`で停止許容期間の既定値を `87600h`（365日換算で10年）へ延長する。
`env/distributed.env`の `SINCRO_CONSUL_SERVER_REJOIN_AGE_MAX`をConsulの `-hcl`引数へ渡す。未設定・空欄でも同じ既定値を使う。
Pythonの設定クラスは経由しない。データボリューム、サービス登録、KVは削除しない。
複数サーバー構成へ変更する場合は、この値を標準の `168h`へ戻してクラスタの復旧手順を設計する。

既存環境への反映はリポジトリのルートで行う。

```sh
docker compose --profile full up -d --no-deps sincro-consul-server
docker compose --profile full exec sincro-consul-server consul operator raft list-peers
```

`restart`だけでは変更後の起動引数が反映されないため、`up -d`で再作成する。
起動できない場合は `docker compose --profile full logs --tail=100 sincro-consul-server`で原因を確認する。
設定した期間を超える停止には引き続き起動保護が働く。認証や証明書など別原因の期限切れはこの設定では解消しない。
他の保存領域まで失う `docker compose down -v`を復旧手段にしない。

## 変更時の確認

- サービス名を変える場合は登録側、探索側、Docker Compose、環境変数を同時更新する。
- 公開用の待受ホスト / ポートを変える場合はRTC設定とリバースプロキシの影響を確認する。
- 代替処理設定を変える場合はConsul未起動時の挙動を確認する。

## ログ基盤

中央の保存・公開先・Consul登録は[ログの保存と検索](logging.md)を参照する。

### 状態ログ

`log-observer`はVectorの収集状態と配送指標を確認し、収集・配送の異常と復旧だけをJSONLへ記録する。
DNSを使うbandogはサービス単位の初回と異常・復旧だけをJSONLへ出し、既存の失敗件数による判定を維持する。
補助収集自身は`SincroLogObserver_<host>`で登録し、収集状態または配送の異常時はcriticalにする。
診断の除去規則、配送の限界、各ホストの対象は[ログ設計](logging.md#コンテナ状態とチェック診断)を参照する。

## 参照

- `documents/design/infrastructure/compose.md`
- `documents/design/archive/legacy-flat/service_consul.md`

## Goパイプラインの探索診断

代替接続先の選択は`service_discovery`へ記録し、`peer`を接続対象、`discovery_source=consul`を探索元とする。`reason`は`consul_disabled` / `no_healthy_instance`に加え、`timeout` / `connection_failed` / `http_failure` / `invalid_response`を区別する。応答時だけ`http_status`を付け、`duration_ms`に探索時間を残す。URL・本文・候補アドレスは記録しない。既存の`request_failed`検索はこれらの原因分類へ変更する。
