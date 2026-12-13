# バックエンドサービス: JapaneseAnalyzer

## 要約

- JapaneseAnalyzerは、日本語テキストと話者指定から合成にそのまま使える [VoiceVoxQuery](../../../../sincromisor-server/sincro-models/src/sincro_models/VoiceVoxQuery.py) JSONを返す独立HTTPサービスである。
- 初期実装はVOICEVOXの `/audio_query` を使う標準解析（`voicevox`）を提供し、後続のMecari解析とキャッシュ分離・利用側接続の共通契約を定める。
- 応答本文は既存の `VoiceVoxQuery` 契約をそのまま保ち、要求ごとの解析方式・キャッシュ参照用の版識別子・代替有無をHTTP応答ヘッダーで識別する。

## 対象範囲

- 対象
    - `sincromisor-server/japanese-analyzer/` のHTTP API、起動設定、VOICEVOX接続境界、死活確認ログ設定
    - 単体起動と疎通手順
- 非対象
    - Mecariの組込みとクエリ変換（後続タスクで追加する）
    - Docker Compose・Consul登録とVoiceSynthesizerからの呼び出し切替（後続タスクで追加する）
    - 前後無音、休止長、48kHzモノラル変換、口形同期、音声キャッシュ保存（VoiceSynthesizer側が所有する）

## 責務

- [JapaneseAnalyzerProcess.py](../../../../sincromisor-server/japanese-analyzer/JapaneseAnalyzerProcess.py) は単体起動の入口として、引数・環境変数の検証、`SincromisorLoggerConfig`（`probe_service="JapaneseAnalyzer"`）の適用、VOICEVOX接続境界とFastAPIアプリの組み立てを担う。
- [voicevox_client.py](../../../../sincromisor-server/japanese-analyzer/src/japanese_analyzer/voicevox_client.py) は要求ごとに接続先を解決する `VoiceVoxEndpointResolver` 経由でVOICEVOXの `/audio_query` を呼び出し、スレッドごとの `requests.Session` の再利用と終了時解放、待機上限、再試行・リダイレクト抑止を担う。単体起動では設定値の固定リゾルバーを使い、後続のConsul連携では動的な接続先解決へ差し替える。
- [analyzer.py](../../../../sincromisor-server/japanese-analyzer/src/japanese_analyzer/analyzer.py) は解析方式ごとの準備状態、版識別子、解析実行の境界（`QueryAnalyzer`）とVOICEVOX標準解析（`VoiceVoxStandardAnalyzer`）を管理する。
- [query_api.py](../../../../sincromisor-server/japanese-analyzer/src/japanese_analyzer/query_api.py) は入力検証、死活確認応答、応答ヘッダー付与、失敗分類、本文・URLの秘匿を担う。

## インターフェース

### `GET /api/v1/JapaneseAnalyzer/statuses`

選択中の解析方式の準備完了状態と、キャッシュ参照用の版識別子を返す。

- 準備完了時（HTTP `200`）

```json
{
    "worker_type": "JapaneseAnalyzer",
    "ready": true,
    "analyzer_mode": "voicevox",
    "analyzer_version": "voicevox-v1"
}
```

- 準備未完了時（HTTP `503`）

```json
{
    "worker_type": "JapaneseAnalyzer",
    "ready": false,
    "analyzer_mode": "voicevox",
    "analyzer_version": null,
    "error_code": "analyzer_not_ready"
}
```

### `POST /api/v1/JapaneseAnalyzer/voicevox/audio_query`

日本語テキストと話者IDを受け取り、[VoiceVoxQuery](../../../../sincromisor-server/sincro-models/src/sincro_models/VoiceVoxQuery.py) 互換のJSONをそのまま返す。

- 要求JSON

```json
{
    "text": "東京へ行きますか？",
    "style_id": 0
}
```

- 入力制約
    - `text`: 厳密な文字列。空文字または空白のみの文字列はHTTP `422` で拒否する。有効な本文は原文のままVOICEVOXへ渡す。
    - `style_id`: 厳密な整数（`0` 以上 `2147483647` 以下）。`bool` や文字列からの暗黙変換、負数、範囲外はHTTP `422` で拒否する。VOICEVOX呼び出し時はクエリーパラメーター `speaker` として渡す。
    - 定義外の項目を含むJSON、不正なJSON構文もHTTP `422` で拒否する。
- 成功応答（HTTP `200`）
    - 本文はVOICEVOXの `/audio_query` 応答を `VoiceVoxQuery` で検証（非有限数値を含む応答は拒否）したJSONとし、契約外の追加項目は含めない。
    - 次のHTTP応答ヘッダーを付与する。

| 応答ヘッダー          | 値と意味                                                               |
| --------------------- | ---------------------------------------------------------------------- |
| `X-Analyzer-Mode`     | この要求で実際に使用した解析方式（標準解析は `voicevox`）              |
| `X-Analyzer-Version`  | この要求で実際に使用した解析条件の版識別子（標準解析は `voicevox-v1`） |
| `X-Analyzer-Fallback` | サービス内で別方式へ代替した場合に `true`、通常実行は `false`          |

### 版識別子と代替の識別

- VOICEVOX自身の `/version` は `latest` を返すためキャッシュ識別に使わず、解析サービス側で明示的な版識別子（標準解析は `voicevox-v1`）を管理する。
- 利用側は `GET /api/v1/JapaneseAnalyzer/statuses` の `analyzer_mode` / `analyzer_version` でキャッシュ参照条件を組み立て、`POST` 応答のヘッダーと照合する。
- `X-Analyzer-Fallback: true` の応答や、参照時と応答時の版が一致しない場合、およびヘッダー欠落時は、通常キャッシュキーへの保存対象から外す。

### 失敗時の扱い

`POST /api/v1/JapaneseAnalyzer/voicevox/audio_query` の失敗応答は固定形式 `{"error_code": "...", "message": "..."}` のみを返し、要求本文、カナ、接続先URL、例外メッセージ文字列を含めない（`GET /api/v1/JapaneseAnalyzer/statuses` のHTTP `503` は前述の診断項目に `error_code: "analyzer_not_ready"` を添えて返す）。末尾スラッシュの自動リダイレクト（`redirect_slashes`）は無効とし、経路不一致は固定の404応答とする。上流VOICEVOXへの接続・応答読取り全体には待機上限（既定: 接続5秒・読取り30秒）を設け、自動再試行およびリダイレクト追跡を行わない。

| 条件                                                                 | HTTP | `error_code`                | 備考                                                      |
| -------------------------------------------------------------------- | ---- | --------------------------- | --------------------------------------------------------- |
| 不正UTF-8などのHTTPレベル要求不正、経路不一致                        | 4xx  | `http_error`                | 400/404等。URL・入力値を応答へ反映しない                  |
| 空文字、単独サロゲート、型・範囲不正、未知項目、不正JSON             | 422  | `invalid_request`           | VOICEVOXへ要求しない                                      |
| 解析サービス未準備                                                   | 503  | `analyzer_not_ready`        | 起動準備中など。利用側で直接接続への代替判断に使う        |
| 解析サービス利用不能                                                 | 503  | `analyzer_unavailable`      | バックエンド利用不能。利用側で直接接続への代替判断に使う  |
| VOICEVOXの非200応答（VOICEVOX自身が返した503を含む）                 | 502  | `upstream_error`            | 解析サービス未準備（503）と区別し、利用側の重複要求を防ぐ |
| VOICEVOXの接続失敗または接続先未解決                                 | 502  | `upstream_unavailable`      | 自動再試行しない                                          |
| VOICEVOXの200応答が `VoiceVoxQuery` として不正（非有限数値を含む）   | 502  | `upstream_invalid_response` | スキーマ不整合・破損応答を上流障害として扱う              |
| VOICEVOXの接続・応答読取りタイムアウト（ヘッダー後・分割送信を含む） | 504  | `upstream_timeout`          | 自動再試行しない                                          |
| 予期せぬ内部エラー                                                   | 500  | `internal_error`            | 例外詳細を応答へ返さない                                  |

## 設定と単体起動

設定の正本は [process_argument.py](../../../../sincromisor-server/japanese-analyzer/src/japanese_analyzer/models/process_argument.py) である。環境変数または同名のCLI引数で指定する。Consul設定は単体起動では不要である。

| CLI引数                      | 環境変数                                   | 既定値      | 用途                         |
| ---------------------------- | ------------------------------------------ | ----------- | ---------------------------- |
| `--host`                     | `SINCRO_ANALYZER_HOST`                     | `127.0.0.1` | 待受ホスト                   |
| `--port`                     | `SINCRO_ANALYZER_PORT`                     | `8008`      | 待受ポート                   |
| `--voicevox-host`            | `SINCRO_ANALYZER_VOICEVOX_HOST`            | `127.0.0.1` | VOICEVOX接続先ホスト         |
| `--voicevox-port`            | `SINCRO_ANALYZER_VOICEVOX_PORT`            | `50021`     | VOICEVOX接続先ポート         |
| `--voicevox-connect-timeout` | `SINCRO_ANALYZER_VOICEVOX_CONNECT_TIMEOUT` | `5.0`       | VOICEVOX接続待機上限（秒）   |
| `--voicevox-read-timeout`    | `SINCRO_ANALYZER_VOICEVOX_READ_TIMEOUT`    | `30.0`      | VOICEVOX読取り待機上限（秒） |

### 単体起動と疎通手順

リポジトリルートでVOICEVOX（例: `127.0.0.1:50021`）を起動した状態で、独立グループ `japanese-analyzer` を使って起動する。

```sh
uv run --group japanese-analyzer sincromisor-server/japanese-analyzer/JapaneseAnalyzerProcess.py \
  --host 127.0.0.1 \
  --port 8008 \
  --voicevox-host 127.0.0.1 \
  --voicevox-port 50021
```

死活確認とクエリ取得の疎通例（別端末から実行する）。

```sh
curl -fsS http://127.0.0.1:8008/api/v1/JapaneseAnalyzer/statuses

curl -i -sS -X POST http://127.0.0.1:8008/api/v1/JapaneseAnalyzer/voicevox/audio_query \
  -H "Content-Type: application/json" \
  -d '{"text":"東京へ行きますか？","style_id":0}'
```

返却されたJSONをそのままVOICEVOXの `/synthesis?speaker=0` へ渡すことで、追加の解析処理なしでWAVを合成できる。

## 可観測性

- 共通JSONLログ（[SincromisorLoggerConfig.py](../../../../sincromisor-server/sincro-config/src/sincro_config/SincromisorLoggerConfig.py)）を使用し、`probe_service="JapaneseAnalyzer"` を指定する。
- [probe_logging.py](../../../../sincromisor-server/sincro-config/src/sincro_config/probe_logging.py) に `JapaneseAnalyzer` を登録しており、`GET /api/v1/JapaneseAnalyzer/statuses` の成功要約と異常・復旧を他サービスと同じ形式で記録する。
- 要求処理ログ（`event="audio_query_request"`）には `style_id`、`text_length`、`outcome`、`http_status`、`duration_ms`、解析方式・版・代替有無、失敗時の `peer`・`reason`・`upstream_status`・`timeout_phase` のみを記録し、入力本文・カナ・VOICEVOX URLは出力しない。

## 変更時の確認

- 同時に確認するファイル
    - `pyproject.toml`（独立グループ `japanese-analyzer` を `full` や他サービス依存へ混ぜない）と `uv.lock`
    - `sincromisor-server/sincro-config/src/sincro_config/probe_logging.py`
    - `sincromisor-server/sincro-models/src/sincro_models/VoiceVoxQuery.py`
- 確認コマンド（リポジトリルート）

```sh
uv run --group dev ruff check sincromisor-server/japanese-analyzer sincromisor-server/sincro-config/src/sincro_config/probe_logging.py
uv run --group dev ruff format --check sincromisor-server/japanese-analyzer sincromisor-server/sincro-config/src/sincro_config/probe_logging.py
uv run --group dev --group japanese-analyzer ty check sincromisor-server/japanese-analyzer sincromisor-server/sincro-config/src/sincro_config/probe_logging.py
uv run --group dev --group japanese-analyzer pytest sincromisor-server/japanese-analyzer/tests sincromisor-server/sincro-config/tests/test_json_logging.py
```

## 参照

- [JapaneseAnalyzer（Mecari実行環境）](japanese-analyzer-mecari.md)
- [VoiceSynthesizer設計](voice-synthesizer.md)
- [ログの保存と検索](../../infrastructure/logging.md)
- [VoiceVoxQueryモデル](../../../../sincromisor-server/sincro-models/src/sincro_models/VoiceVoxQuery.py)
