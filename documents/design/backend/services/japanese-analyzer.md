# バックエンドサービス: JapaneseAnalyzer

## 要約

- JapaneseAnalyzerは、日本語テキストと話者指定から合成にそのまま使える [VoiceVoxQuery](../../../../sincromisor-server/sincro-models/src/sincro_models/VoiceVoxQuery.py) JSONを返す独立HTTPサービスである。
- 起動設定（`--analyzer-mode` / `SINCRO_ANALYZER_MODE`）で、VOICEVOX標準解析（`voicevox`）とMecariによる発音・アクセント予測（`mecari`）を、利用側の要求形式を変えずに切り替えられる。
- 応答本文は既存の `VoiceVoxQuery` 契約をそのまま保ち、要求ごとの解析方式・キャッシュ参照用の版識別子・代替有無をHTTP応答ヘッダーで識別する。

## 対象範囲

- 対象
    - `sincromisor-server/japanese-analyzer/` のHTTP API、起動設定、VOICEVOX接続境界、死活確認ログ設定
    - 両方式の読み上げ前処理（固有名詞辞書・数値記号調整）、Mecariのモーラ/アクセント変換、VOICEVOX `/accent_phrases?is_kana=true` からの完全クエリ組立て、標準解析への代替
    - 単体起動と疎通手順
- 非対象
    - Mecariワーカーのビルドとモデル取得・SHA-256検証手順（[JapaneseAnalyzer（Mecari実行環境）](japanese-analyzer-mecari.md) を参照）
    - VoiceSynthesizerからの呼び出し切替
    - 前後無音、休止長、48kHzモノラル変換、口形同期、音声キャッシュ保存（VoiceSynthesizer側が所有する）

## 責務

- [JapaneseAnalyzerProcess.py](../../../../sincromisor-server/japanese-analyzer/JapaneseAnalyzerProcess.py) は単体起動の入口として、引数・環境変数の検証、`SincromisorLoggerConfig`（`probe_service="JapaneseAnalyzer"`）の適用、方式に応じたバックエンドとFastAPIアプリの組み立てを担う。
- [voicevox_client.py](../../../../sincromisor-server/japanese-analyzer/src/japanese_analyzer/voicevox_client.py) は `VoiceVoxEndpointResolver` 経由でVOICEVOXの `/audio_query`、`/accent_phrases`、`/engine_manifest`（接続先ごとに既定サンプリング周波数をキャッシュ）を呼び出し、上限付き `requests.Session` プール、待機上限、再試行・リダイレクト抑止を担う。
- [analyzer.py](../../../../sincromisor-server/japanese-analyzer/src/japanese_analyzer/analyzer.py) は解析バックエンド契約（`QueryAnalyzer`）とVOICEVOX標準解析（`VoiceVoxStandardAnalyzer`）を定義する。
- [reading_dictionary.py](../../../../sincromisor-server/japanese-analyzer/src/japanese_analyzer/reading_dictionary.py) と [text_normalizer.py](../../../../sincromisor-server/japanese-analyzer/src/japanese_analyzer/text_normalizer.py) は原文を表示用に保持したまま、固有名詞辞書の優先適用と数値・記号調整を行い、適用箇所を原文オフセット付きで記録する。
- [voicevox_mora.py](../../../../sincromisor-server/japanese-analyzer/src/japanese_analyzer/voicevox_mora.py) と [kana_converter.py](../../../../sincromisor-server/japanese-analyzer/src/japanese_analyzer/kana_converter.py) はMecari出力をAquesTalk風記法（平板・尾高、拗音、長音、母音無声化、休止、疑問文末）へ変換し、取得済みアクセント句から完全な `VoiceVoxQuery` を組み立てる。
- [mecari_analyzer.py](../../../../sincromisor-server/japanese-analyzer/src/japanese_analyzer/mecari_analyzer.py) はモデル読込み状態管理（未準備時503）、版識別子生成、解析・変換不能時の標準解析への代替、VOICEVOX上流障害との切り分けを担う。
- [query_api.py](../../../../sincromisor-server/japanese-analyzer/src/japanese_analyzer/query_api.py) は入力検証、死活確認応答、応答ヘッダー付与、失敗分類、本文・URLの秘匿を担う。

## インターフェース

### `GET /api/v1/JapaneseAnalyzer/statuses`

選択中の解析方式の準備完了状態と、キャッシュ参照用の版識別子を返す。`mecari` 方式では常駐ワーカーのモデル読込みがバックグラウンドで完了するまで（または読込み失敗時）HTTP `503` を返し、完了後にHTTP `200` へ遷移する。

- 準備完了時（HTTP `200`）

```json
{
    "worker_type": "JapaneseAnalyzer",
    "ready": true,
    "analyzer_mode": "mecari",
    "analyzer_version": "mecari-q2-m_models-20261212_6ca3ca634323-r_r3-d_none"
}
```

- 準備未完了時（HTTP `503`）

```json
{
    "worker_type": "JapaneseAnalyzer",
    "ready": false,
    "analyzer_mode": "mecari",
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
    - `text`: 厳密な文字列。空文字・空白のみ・単独サロゲートはHTTP `422` で拒否する。原文は保持し、通常は両方式とも前処理後の読み上げ文を解析する。Mecariから標準解析に代替するときは原文を送る。
    - `style_id`: 厳密な整数（`0` 以上 `2147483647` 以下）。`bool` や文字列からの暗黙変換、負数、範囲外はHTTP `422` で拒否する。VOICEVOX呼び出し時はクエリーパラメーター `speaker` として渡す。
    - 定義外の項目を含むJSON、不正なJSON構文もHTTP `422` で拒否する。
- 成功応答（HTTP `200`）
    - 本文は `VoiceVoxQuery` で検証（非有限数値は拒否）したJSONとし、契約外の追加項目は含めない。`mecari` 方式では `/accent_phrases?is_kana=true` で得た指定話者の音素長・音高と、`/engine_manifest` の `default_sampling_rate`（未実装の404/405時のみ24000Hz既定）、標準 `/audio_query` と同じ既定値群（`speedScale=1.0` 等、`kana`）を組み立てて返す。
    - 次のHTTP応答ヘッダーを付与する。

| 応答ヘッダー          | 値と意味                                                        |
| --------------------- | --------------------------------------------------------------- |
| `X-Analyzer-Mode`     | この要求で実際に使用した解析方式（`voicevox` または `mecari`）  |
| `X-Analyzer-Version`  | この要求で実際に使用した解析条件の版識別子                      |
| `X-Analyzer-Fallback` | サービス内で標準解析へ代替した場合に `true`、通常実行は `false` |

### 版識別子と代替の識別

- VOICEVOX自身の `/version` は `latest` を返すためキャッシュ識別に使わず、解析サービス側で明示的な版識別子を管理する。
    - 標準解析（`voicevox`）は `voicevox-v1-r_<規則版またはoff>-d_<辞書フィンガープリント>` を返す。無調整は `voicevox-v1-r_off-d_none` で、旧版 `voicevox-v1` のキャッシュとは分離する。Mecariからの代替も無調整版を返し、代替ヘッダーで通常の無調整実行と区別する。
    - Mecari解析（`mecari`）: `mecari-<変換版>-m_<モデル版>_<モデルSHA256先頭12桁>-r_<規則版またはoff>-d_<辞書フィンガープリント>`
        - 方式、変換ロジック版（`q2`）、モデル版・モデル内容、調整規則の有効/無効および版（`r3` / `off`）、辞書の有無とCSV内容（未設定は `none`、設定時は `csv_<SHA256先頭12桁>_v2`、末尾は辞書照合の版）のいずれが変わっても版識別子が変化する。
- 利用側は `GET /api/v1/JapaneseAnalyzer/statuses` の `analyzer_mode` / `analyzer_version` でキャッシュ参照条件を組み立て、`POST` 応答のヘッダーと照合する。
- `X-Analyzer-Fallback: true` の応答、参照時と応答時の版不一致、ヘッダー欠落時は通常キャッシュキーへの保存対象から外す。

## 読み上げ前処理とMecari変換の調整方針

標準解析では前処理後の文をVOICEVOXの `/audio_query` へ渡す。サービス側のCSVは送信前に表記を読みへ置換する。VOICEVOX側で読みやアクセントを登録する `/user_dict_word` とは独立しており、エンジンのユーザー辞書は更新しない。直接接続（`direct`）にはこの前処理は作用しない。

### 固有名詞辞書の読み上げ適用方針（`surface -> yomi`）

[固有名詞辞書の契約](../../contracts/proper-noun-dictionary.md) のCSV形式（必須列 `surface,yomi`、任意列 `priority,category,enabled,ambiguous`、未知列無視）を変えずに読み込む。

- **辞書未設定・読込失敗**: 未設定時は空辞書（フィンガープリント `none`）で動作する。読込失敗や必須列欠落時は警告ログを出して空辞書で起動を継続し、不正行は行番号と理由を警告してスキップする。
- **`enabled=false` 除外**: 無効行は置換対象から外す（CSV全体のハッシュは版識別子へ反映される）。
- **複数読み・曖昧語の抑止**: `ambiguous=true` の行、および同一表記に異なる複数の読みが登録された表記（同形異音語）は自動置換を抑止し、各解析器の文脈予測へ委ねる。重複する同一表記・同一読みは1件へ統合し、いずれかが `ambiguous=true` なら抑止する。
- **適用優先順とアクセント扱い**: 数値・記号調整より前に最長一致（ASCII表記は大文字小文字無視かつ英数字境界チェック付き）で適用する。全角英数はNFKCで揃え、大小の区別をなくす変換はASCII英字だけに限る。原文1文字の展開結果の一部だけには一致させない。読みをカタカナ列へ正規化して各解析器へ渡す。Mecariではカタカナへ寄せることで「は/へ」の助詞誤読を防ぎつつ、後続助詞・助動詞を含めたアクセント核位置をMecariに自然予測させる（例: `Sincromisorです` → `シンクロミソールです` → `シンクロミソ'オルデ_ス`）。辞書側にアクセント列を追加しない方針のため、固有の特殊アクセント強制には対応しない。

### 数値・記号調整規則と切り分け

- 原文は変更せず保持し、`--normalization-rules`（既定 `true`）が有効な場合のみ辞書未適用区間へ次の3規則を適用する。
    - `temperature_unit`: `°C` / `゜C` をMecariでは `℃` へ揃える。標準解析では `℃` も含めて `度` に変換し、「どしー」という読みを避ける。
    - `negative_number`: 文頭、空白、開き括弧、句読点、等号、一部の助詞の直後にある `[-−－]` + 数字（例: `気温は-3℃です。`）を `マイナス` へ置換する（Mecariが文中負号を空発音 `∅` に落とすのを防ぐ。`2026-12-13` や `UTF-8`、`フェーズ-2` は触らない。モデル自身がハイフンを負号と読む場合はある）。
    - `date_slash` / `fraction_slash`: 2要素の整数スラッシュ `m/n` に対し、明確な日付後続文脈（`に`、`から`、`まで`、曜日括弧等）かつ月日範囲内なら `{m}月{n}日`、明確な分数前後文脈（`を`、`約`、`カップ`、`食べ` 等）ならMecariでは `{n}分の{m}`、標準解析では時間の単位との混同を避けて `{n}ぶんの{m}` へ置換する（例: `ケーキを3/4食べた` → `ケーキを4分の3食べた`、`3/4に会議がある` → `3月4日に会議がある`）。
    - 真分数の後に「になる」「に減る」など量の変化を示す表現があれば分数を優先する。「会議は」「日程が」など予定を明示する場合は日付を優先する。「確率は」「割合が」なども分数の手掛かりとする。未知の予定表現や「に」の多義性は完全には解消できない。
- **前処理の切り分け**:
    - 起動設定 `--normalization-rules false` と辞書未指定により、各方式の調整なしの出力をそのままHTTP経由で比較できる。
    - Python APIの `MecariQueryAnalyzer.plan(text)` は `preparation.adjustments`（辞書・調整規則ごとの原文範囲と置換内容）を返すため、品質比較で規則・辞書の寄与とMecari単独予測を機械的に分離できる。
- **残る限界（品質比較への引継ぎ）**:
    - 前後文脈のない裸の `3/4` は日付・分数を判定せず各解析器へ委ねる。整数化の桁数制限を超える組も原文のまま残し、各解析器の入力制限に従う。時刻（`14:30`）や3要素日付（`2026/12/13`）はMecari単独の予測に委ねる。
    - 文脈語彙が規則一覧にない分数・日付や、Mecari自身が複数語を1アクセント句へ統合する例（例: `橋と端と箸` で `端と箸` が1句化）では誤読・アクセント揺れが残り得る。

### モーラ・アクセント変換・無声化の方針と限界

- **平板型と尾高型**: VOICEVOXのAquesTalk風記法（`parse_kana`）は全アクセント句に1始まりのアクセント位置（`1..N`）を1つ要求する。助詞が同一句内に続く場合は尾高型（`ハシ'ト`）と平板型（`ハ_シト'`）を区別できるが、助詞のない句末では平板型（Mecari `accent_type=0`）と尾高型（`accent_type=N`）のいずれも末尾アクセント（`accent=N`、`ハシ'`）へ写像される（VOICEVOX `update_pitch` の `end_accent_list` 表現と同一の制約）。
- **拗音・外来語モーラ・長音**: ひらがなモーラをVOICEVOX受理カタカナへ変換し、長音 `ー` は直前モーラの母音（`ア/イ/ウ/エ/オ`）へ展開する。VOICEVOXの `parse_kana` に未登録の `フャ/フュ/フョ` は `ヒャ/ヒュ/ヒョ`、`ヵ` は `カ` へ写像し、先頭・`ッ`/`ン` 直後の不正長音や未知モーラは変換不能として標準解析へ代替する。
- **母音無声化（`_`）**: Mecariは母音無声化を出力しないため、サービス内で保守的な規則を適用する。無声子音＋狭母音（`i`/`u`）で平板末尾を含むアクセント印の位置以外・非長音直前・非連続無声化の条件を満たすモーラに対し、(1) 同一句内で次に無声子音が続く場合（ただし摩擦音どうしの連続 `s/sh/h/hy/f` は促音様の潰れを防ぐため除外）（「でした」「ました」の `シ` を含む）、および (2) 非疑問文末「デス」「マス」と句末「デスネ」「マスネ」の `ス` を無声化する。疑問文末モーラはpitchが0になるとVOICEVOXの疑問文語尾上昇（upspeak）が無効化されるため無声化しない。
- **休止と疑問文末**: `silence_level` が `medium`/`long`/`generic` の休止は次句がある場合に限り `、` を挿入し、`short`（括弧境界等）は句切れを強制しない。直後の「です」「ます」や一部の助詞は前句へ付け、その他はMecariの句開始予測に従う。末尾句には `、` を付けない。原文または正規化表記に `?`/`？` を含むトークン直前の句へ `？` を付与する。

## 失敗時と代替の扱い

`POST /api/v1/JapaneseAnalyzer/voicevox/audio_query` の失敗応答は固定形式 `{"error_code": "...", "message": "..."}` のみを返し、要求本文、カナ、接続先URL、例外メッセージ文字列を含めない。末尾スラッシュの自動リダイレクトは無効とし、上流VOICEVOXへの接続・読取り全体には待機上限（既定: 接続5秒・読取り30秒）を設け、自動再試行およびリダイレクト追跡を行わない。

- **サービス内での標準解析への代替（HTTP `200`、`X-Analyzer-Mode: voicevox`、`X-Analyzer-Fallback: true`）**:
    - 発音モーラ不在（例: `？！。、`）、未知発音（`*`）、アクセント欠落（`has_accent=false`）、不正長音・非対応モーラ・句長上限超過
    - `MecariUnanalyzableError` / `MecariWorkerError`（入力上限超過、ワーカー異常終了・時間切れ）
    - VOICEVOX `/accent_phrases?is_kana=true` の4xx応答（AquesTalk記法不正等）
    - 代替時は原文のまま標準 `/audio_query` を1回だけ呼び出し、`event="audio_query_fallback"` を警告ログへ記録する。
- **VOICEVOX上流障害との区別（代替しない）**:
    - `/accent_phrases` や `/engine_manifest` におけるVOICEVOXの接続失敗、接続先未解決、タイムアウト、5xx/3xx応答、不正JSON・非有限数値はVOICEVOX自体の障害としてそのままHTTP `502`/`504` を返し、標準 `/audio_query` へ重複要求しない。

| 条件                                                                   | HTTP | `error_code`                | 備考                                                 |
| ---------------------------------------------------------------------- | ---- | --------------------------- | ---------------------------------------------------- |
| 不正UTF-8などのHTTPレベル要求不正、経路不一致                          | 4xx  | `http_error`                | 400/404等。URL・入力値を応答へ反映しない             |
| 空文字、単独サロゲート、型・範囲不正、未知項目、不正JSON               | 422  | `invalid_request`           | VOICEVOXへ要求しない                                 |
| 解析サービス・モデル未準備                                             | 503  | `analyzer_not_ready`        | 起動準備中・モデル読込み失敗時。VOICEVOXへ要求しない |
| 解析サービス利用不能                                                   | 503  | `analyzer_unavailable`      | 終了済み・再起動時モデル読込み失敗など               |
| VOICEVOXの非200応答（`mecari` の `/accent_phrases` 4xx代替成功を除く） | 502  | `upstream_error`            | 5xxでは `/audio_query` へ重複要求しない              |
| VOICEVOXの接続失敗または接続先未解決                                   | 502  | `upstream_unavailable`      | 自動再試行・代替を行わない                           |
| VOICEVOXの200応答が契約違反（不正JSON・非有限数値・空句列）            | 502  | `upstream_invalid_response` | スキーマ不整合・破損応答を上流障害として扱う         |
| VOICEVOXの接続・応答読取りタイムアウト（ヘッダー後・分割送信を含む）   | 504  | `upstream_timeout`          | 自動再試行・代替を行わない                           |
| 予期せぬ内部エラー                                                     | 500  | `internal_error`            | 例外詳細を応答へ返さない                             |

## 設定と単体起動

設定の正本は [process_argument.py](../../../../sincromisor-server/japanese-analyzer/src/japanese_analyzer/models/process_argument.py) である。環境変数または同名のCLI引数で指定する。単体起動ではConsulホストを省略し固定のVOICEVOX接続先と既定方式 `voicevox` を使う。[Compose起動](../../infrastructure/compose.md#日本語解析サービス)と配布イメージでは同梱Mecari資材を用いた `SINCRO_ANALYZER_MODE=mecari` を既定とし、[Consulによる探索と登録](../../infrastructure/consul.md#日本語解析の登録と探索)を行う。

| CLI引数                      | 環境変数                                   | 既定値      | 用途                                                |
| ---------------------------- | ------------------------------------------ | ----------- | --------------------------------------------------- |
| `--host`                     | `SINCRO_ANALYZER_HOST`                     | `127.0.0.1` | 待受ホスト                                          |
| `--port`                     | `SINCRO_ANALYZER_PORT`                     | `8008`      | 待受ポート                                          |
| `--public-bind-host`         | `SINCRO_ANALYZER_PUBLIC_BIND_HOST`         | 未設定      | Consul利用時に必須の登録先                          |
| `--public-bind-port`         | `SINCRO_ANALYZER_PUBLIC_BIND_PORT`         | 待受ポート  | Consul登録ポート                                    |
| `--consul-agent-host`        | `SINCRO_CONSUL_AGENT_HOST`                 | 未設定      | 指定時に登録と探索を有効化                          |
| `--consul-agent-port`        | `SINCRO_CONSUL_AGENT_PORT`                 | `8500`      | Consul接続ポート                                    |
| `--analyzer-mode`            | `SINCRO_ANALYZER_MODE`                     | `voicevox`  | 解析方式（`voicevox` または `mecari`）              |
| `--voicevox-host`            | `SINCRO_ANALYZER_VOICEVOX_HOST`            | `127.0.0.1` | VOICEVOX接続先ホスト                                |
| `--voicevox-port`            | `SINCRO_ANALYZER_VOICEVOX_PORT`            | `50021`     | VOICEVOX接続先ポート                                |
| `--voicevox-connect-timeout` | `SINCRO_ANALYZER_VOICEVOX_CONNECT_TIMEOUT` | `5.0`       | VOICEVOX接続待機上限（秒）                          |
| `--voicevox-read-timeout`    | `SINCRO_ANALYZER_VOICEVOX_READ_TIMEOUT`    | `30.0`      | VOICEVOX読取り待機上限（秒）                        |
| `--mecari-worker`            | `SINCRO_ANALYZER_MECARI_WORKER`            | 未設定      | `mecari` 方式で必須の `mecari_worker` パス          |
| `--mecari-model`             | `SINCRO_ANALYZER_MECARI_MODEL`             | 未設定      | `mecari` 方式で必須の `mecari_prons_pitch.bin` パス |
| `--mecari-startup-timeout`   | `SINCRO_ANALYZER_MECARI_STARTUP_TIMEOUT`   | `30.0`      | Mecariワーカー起動待機上限（秒）                    |
| `--mecari-request-timeout`   | `SINCRO_ANALYZER_MECARI_REQUEST_TIMEOUT`   | `10.0`      | Mecari 1要求あたり待機上限（秒）                    |
| `--proper-noun-dictionary`   | `SINCRO_ANALYZER_PROPER_NOUN_DICTIONARY`   | 未設定      | 読み上げ用固有名詞辞書CSVパス（任意）               |
| `--normalization-rules`      | `SINCRO_ANALYZER_NORMALIZATION_RULES`      | `true`      | 両方式の数値・記号調整規則の有効/無効               |

### 単体起動と疎通手順

リポジトリルートでVOICEVOX（例: `127.0.0.1:50021`）を起動した状態で、独立グループ `japanese-analyzer` を使って起動する。

```sh
# 標準解析（voicevox）
uv run --group japanese-analyzer sincromisor-server/japanese-analyzer/JapaneseAnalyzerProcess.py \
  --host 127.0.0.1 --port 8008 --voicevox-host 127.0.0.1 --voicevox-port 50021

# Mecari解析（mecari、辞書あり）
uv run --group japanese-analyzer sincromisor-server/japanese-analyzer/JapaneseAnalyzerProcess.py \
  --host 127.0.0.1 --port 8008 --analyzer-mode mecari \
  --voicevox-host 127.0.0.1 --voicevox-port 50021 \
  --mecari-worker work.agents/mecari-build/mecari_worker \
  --mecari-model work.agents/mecari-models/mecari_prons_pitch.bin \
  --proper-noun-dictionary sincromisor-server/speech-recognizer-nemo/tests/fixtures/proper_nouns.csv
```

死活確認とクエリ取得の疎通例（別端末から実行する）。返却JSONはそのままVOICEVOXの `/synthesis?speaker=0` へ渡してWAVを合成できる。

```sh
curl -fsS http://127.0.0.1:8008/api/v1/JapaneseAnalyzer/statuses

curl -i -sS -X POST http://127.0.0.1:8008/api/v1/JapaneseAnalyzer/voicevox/audio_query \
  -H "Content-Type: application/json" \
  -d '{"text":"東京へ行きますか？","style_id":0}'
```

## 可観測性

- 共通JSONLログ（[SincromisorLoggerConfig.py](../../../../sincromisor-server/sincro-config/src/sincro_config/SincromisorLoggerConfig.py)）を使用し、`probe_service="JapaneseAnalyzer"` を指定する。
- [probe_logging.py](../../../../sincromisor-server/sincro-config/src/sincro_config/probe_logging.py) に `JapaneseAnalyzer` を登録しており、`GET /api/v1/JapaneseAnalyzer/statuses` の成功要約と異常・復旧を他サービスと同じ形式で記録する。
- 要求処理ログ（`event="audio_query_request"`）には `style_id`、`text_length`、`outcome`、`http_status`、`duration_ms`、解析方式・版・代替有無、辞書・調整規則の適用件数（`dictionary_applied_count` / `normalization_applied_count`）、失敗時の `peer`・`reason`・`upstream_status`・`timeout_phase` のみを記録し、入力本文・カナ・VOICEVOX URLは出力しない。

## 変更時の確認

- 同時に確認するファイル
    - `pyproject.toml`（独立グループ `japanese-analyzer` を `full` や他サービス依存へ混ぜない）と `uv.lock`
    - `sincromisor-server/sincro-config/src/sincro_config/probe_logging.py`
    - `sincromisor-server/sincro-models/src/sincro_models/VoiceVoxQuery.py`
- 確認コマンド（リポジトリルート）

```sh
uv run --group dev ruff check sincromisor-server/japanese-analyzer
uv run --group dev ruff format --check sincromisor-server/japanese-analyzer
uv run --group dev --group japanese-analyzer ty check sincromisor-server/japanese-analyzer
SINCRO_MECARI_WORKER_BIN=work.agents/mecari-build/mecari_worker \
  SINCRO_MECARI_MODEL_PATH=work.agents/mecari-models/mecari_prons_pitch.bin \
  uv run --group dev --group japanese-analyzer pytest sincromisor-server/japanese-analyzer/tests
```

## 参照

- [JapaneseAnalyzer（Mecari実行環境）](japanese-analyzer-mecari.md)
- [固有名詞辞書の契約](../../contracts/proper-noun-dictionary.md)
- [VoiceSynthesizer設計](voice-synthesizer.md)
- [ログの保存と検索](../../infrastructure/logging.md)
- [VoiceVoxQueryモデル](../../../../sincromisor-server/sincro-models/src/sincro_models/VoiceVoxQuery.py)
