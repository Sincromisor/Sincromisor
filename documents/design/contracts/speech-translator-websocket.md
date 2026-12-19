# 音声翻訳のWebSocket契約

## 要約

- Go `sincro-rtc` と Python `speech-translator` 間のリアルタイム音声翻訳 WebSocket 契約を定義する。
- 接続直後の初期化要求と下りイベントは MessagePack バイナリ、上り音声は未加工 PCM バイナリ、話し終え制御は JSON テキストフレームで分離して送受信する。
- 訳音声は 24 kHz モノラル s16le で返却し、Go 側が 48 kHz Opus 変換と単一順序キューによる訳文・訳音声同期を担う。
- この契約を変更する場合は、`sincro-models`、`speech-translator`、`sincro-rtc`、互換性固定データを同時に更新する。

## 提供側 / 利用側

- 提供側
    - `speech-translator`（Consul サービス名 `SpeechTranslator`）
- 利用側
    - `sincro-rtc`（`internal/translate` および `internal/rtc`）

## 互換性方針

- WebSocket パス、MessagePack モデルの必須キー・型、制御フレーム形式、音声サンプルレート・量子化形式の変更は破壊的変更として扱う。
- 通信上のすべての MessagePack モデルで必須キーの存在を要求し、Go 側で Pydantic 既定値を補完しない。未知キーは前方互換のため無視する。
- 破壊的変更時は `sincro-models`、`speech-translator`、`sincro-rtc`、および固定データ生成スクリプトを同時に更新する。

## エンドポイント / チャネル

| 種別      | 名前                                 | 用途                                         |
| --------- | ------------------------------------ | -------------------------------------------- |
| WebSocket | `/api/v1/SpeechTranslator/translate` | 1 セッションのリアルタイム音声翻訳ストリーム |
| HTTP GET  | `/api/v1/SpeechTranslator/statuses`  | エンジン準備状態・占有状態の死活確認         |

## 通信フローとフレーム種別

1. `sincro-rtc` はブラウザーとの `text_ch` が確立した後に `/api/v1/SpeechTranslator/translate` へ接続し、最初のフレームとして `SpeechTranslatorInitializeRequest`（MessagePack バイナリ）を 1 件送る。これにより初期化時の `ready` / `error` 通知を `text_ch` へ確実に配送する。
2. `speech-translator` は入力を検証し、推論ワーカーの排他権を取得してセッションを初期化した後、`SpeechTranslatorEvent(event_type="ready")` を返す。
3. 初期化後、`sincro-rtc` は上り音声を未加工 PCM バイナリフレームで連続送信する。
4. `speech-translator` は 0.1 秒単位で推論ワーカーへ音声を投入し、生成された訳文増分（`text`）・訳音声（`audio`）・遅延通知（`late`）を `SpeechTranslatorEvent`（MessagePack バイナリ）で返す。
5. `sincro-rtc` が話し終え制御フレーム（UTF-8 JSON テキスト）を送ると、`speech-translator` は残余音声をフラッシュし、最後の訳文・訳音声を送出した後に `SpeechTranslatorEvent(event_type="done")` を返して接続を正常終了する。

バイナリフレームは初回のみ MessagePack、2 回目以降は常に未加工 PCM とし、話し終え制御はテキストフレームへ分離する。これにより任意 PCM バイト列と制御データの誤認を防ぐ。

## 送受信データ

表の「nil 許容」はキーの存在を必須としつつ値に MessagePack `nil` を許すことを表す。その他の必須項目は `nil` を許さない。すべての整数は Go の符号付き `int64` 範囲で受理する。

### 初期化要求（Go → Python、初回バイナリ MessagePack）

モデル名: `SpeechTranslatorInitializeRequest`

| フィールド                   | 型              | 制約と意味                                                                                                  |
| ---------------------------- | --------------- | ----------------------------------------------------------------------------------------------------------- |
| `session_id`                 | `string`        | 必須、非空。RTC セッション ID（相関ログ用）                                                                 |
| `direction`                  | `string`        | 必須。初期対応は `ja2en`、`en2ja`、`ja2ja`、`en2en`                                                         |
| `input_sampling_rate`        | `int64`         | 必須。`16000` 固定（16 kHz）                                                                                |
| `input_sample_bytes`         | `int64`         | 必須。`2` 固定（16 bit s16le）                                                                              |
| `input_channels`             | `int64`         | 必須。`1` 固定（モノラル）                                                                                  |
| `voice_sample`               | `binary \| nil` | 必須キー・nil 許容。指定時は 16 kHz モノラル s16le 生 PCM、32,000〜320,000 バイト（1〜10 秒）、偶数バイト長 |
| `voice_sample_sampling_rate` | `int64 \| nil`  | 必須キー・nil 許容。`voice_sample` 指定時は `16000`、未指定時は `nil`                                       |

### 上り音声フレーム（Go → Python、2 回目以降のバイナリ）

- モデルを持たない未加工 PCM バイナリフレーム。
- 形式は 16 kHz・モノラル・符号付き 16 bit リトルエンディアン（s16le）。
- 非空かつ偶数バイト長とする。1 フレーム上限は 64 KiB（`sincro-rtc` の通常送信単位は 20 ms = 640 バイト）。
- 長さ 0 または奇数バイトのバイナリフレームは `protocol_error` として接続を終了する。

### 話し終え制御フレーム（Go → Python、UTF-8 JSON テキスト）

モデル名: `SpeechTranslatorControlRequest`

```json
{
    "type": "finish"
}
```

- 上限は 1 KiB。未知キーおよび `type != "finish"` は `invalid_request` として拒否する。
- 2 回目以降の `finish` は冪等に無視する。`finish` 受信後に届いた上り PCM フレームは無視し、フラッシュ完了後に `done` を返す。

### 下りイベント（Python → Go、バイナリ MessagePack）

モデル名: `SpeechTranslatorEvent`

| フィールド            | 型              | 制約と意味                                                                                 |
| --------------------- | --------------- | ------------------------------------------------------------------------------------------ |
| `event_type`          | `string`        | 必須。`ready` / `text` / `audio` / `late` / `done` / `error`                               |
| `sequence`            | `int64`         | 必須。接続ごとに `1` から厳密単調増加する通番                                              |
| `text`                | `string \| nil` | 必須キー・nil 許容。`text` 時のみ非空 UTF-8 訳文増分（空白保持）、他は `nil`               |
| `audio_pcm`           | `binary \| nil` | 必須キー・nil 許容。`audio` 時のみ非空・偶数バイトの 24 kHz モノラル s16le PCM、他は `nil` |
| `audio_sampling_rate` | `int64 \| nil`  | 必須キー・nil 許容。`audio` 時のみ `24000`、他は `nil`                                     |
| `late`                | `bool \| nil`   | 必須キー・nil 許容。`late` 時のみ真偽値、他は `nil`                                        |
| `error_code`          | `string \| nil` | 必須キー・nil 許容。`error` 時のみ固定エラーコード、他は `nil`                             |

- `text` イベントはエンジン全文出力から既送出接頭辞を除いた増分のみを送る。英語等の語間空白は削除せずそのまま送る。
- `late` イベントは未処理入力遅延が 5.0 秒を超えた時点で `late: true` を 1 回送り、2.0 秒未満へ回復した時点で `late: false` を 1 回送るヒステリシスを適用する。

### サイズ上限

| 対象                                 | 上限    | 超過時の扱い             |
| ------------------------------------ | ------- | ------------------------ |
| `SpeechTranslatorInitializeRequest`  | 512 KiB | 検証拒否・切断           |
| 上り未加工 PCM フレーム              | 64 KiB  | `protocol_error`・切断   |
| 話し終え制御フレーム                 | 1 KiB   | `protocol_error`・切断   |
| 下り `SpeechTranslatorEvent` 全体    | 512 KiB | Go 側で `protocol_error` |
| 下り `audio_pcm`（1 イベントあたり） | 256 KiB | Go 側で `protocol_error` |
| 下り `text`（1 イベントあたり）      | 16 KiB  | Go 側で `protocol_error` |

## 音声サンプルレート変換と訳文同期規則

- **変換責務と 20 ms 未満端数の扱い**:
    - `speech-translator` は推論エンジン本来の 24 kHz モノラル s16le PCM をそのまま返却する。`sincro-rtc` がセッション単位でフィルタ状態を保ちつつ 48 kHz モノラル s16le へ連続リサンプルし、20 ms（960 サンプル / 1,920 バイト）単位で Opus 符号化する。
    - 1 件の `audio` を 20 ms 枠へ分割した際に残る 20 ms 未満の端数は破棄せず次の `audio` へ継ぎ目なく持ち越す。`text` の境界で 20 ms 未満の端数だけが残った場合は端数を保持したまま `text` を直ちに配送し、キューを停止させない。`done` 到達時に端数が残っていれば、その最終 1 枠のみ無音で埋めて RTP へ書き出した後に `done` を送出する。
- **エンジン出力順と単一順序キューによる同期**:
    - 1 回の推論ステップで訳文増分と訳音声が両方生成された場合、`speech-translator` は同じ句の音声開始と表示を合わせるため `text` を送り、直後にその句の `audio` を送る。音声を伴わない先行 `text` のみが連続する場合でも、`speech-translator` は前回送出した `audio` が未消化の間に後続ステップの出力を順序どおり送る。
    - `sincro-rtc` は受信した `audio`、`text`、`done` を 1 本のセッション所有 FIFO キューへ格納する。20 ms 出力時計はキュー先頭の音声フレームをすべて RTP 送信トラックへ書き出し終えるまで後続の `text` を保留する。これにより、未再生音声がキューに滞留している間に後続句のテロップだけが先走る現象を防ぐ。
    - `done` も同一キュー末尾で消化し、すべての残音声と残訳文を送出した後にフロントエンドへ `done` を通知する。
    - `ready`、`late`、`error` は再生キューを経由せず即時 `text_ch` へ配送する。

## エラー時の挙動と排他制御

### 固定エラーコード

| `error_code`             | 発生元 | 意味                                                                                           |
| ------------------------ | ------ | ---------------------------------------------------------------------------------------------- |
| `invalid_request`        | Python | 上限内の初期化要求・方向・見本形式・制御フレーム内容（JSON 構文や未知キー・`type` 不正）の不正 |
| `translator_busy`        | Python | 先行セッションの推論または後片付けが待機上限を超え排他権を取得できない                         |
| `engine_error`           | Python | 推論実行・声色特徴抽出の内部失敗                                                               |
| `protocol_error`         | 双方向 | 復号失敗、フレーム種別不正、サイズ上限超過、通番逆行                                           |
| `translator_unavailable` | Go     | Consul 探索失敗・接続失敗・未準備応答                                                          |
| `session_timeout`        | 双方向 | 初期化・話し終えフラッシュ・送信詰まりの時間切れ                                               |

エラーイベントには例外原文、訳文、音声、見本データを含めない。

下流 WebSocket が明示的な `error` イベントや `done` を送らず予期せず切断された場合、`sincro-rtc` は `ready` 受信前であれば `translator_unavailable`、`ready` 受信後であれば `engine_error` へ変換してフロントエンドへ通知し、セッションを終了する。

### 排他制御と切断時の後片付け

- `speech-translator` は単一の専用推論ワーカースレッドと排他ロックでセッションを直列化する。
- 先行セッションが終了処理中の場合、後続接続は待機上限（既定 3.0 秒）まで後片付け完了を待つ。上限内に解放されなければ `error_code="translator_busy"` を送出して WebSocket 終了コード `1013` で閉じる。
- 正常終端（`done`）、クライアント途中切断、検証失敗、推論例外、プロセス停止のいずれの経路でも、推論セッションの `close()` を確実に 1 回だけ実行してから排他ロックを解放する。

## 時間切れ / 再試行

- `sincro-rtc` は接続・書き込み期限（既定 5 秒）と初期化 `ready` 待機期限（既定 10 秒）を持つ。
- `finish` 送信後はグレース期間（既定 15 秒）内に残余出力と `done` の完了を待ち、超過時は `session_timeout` を通知してセッションを終了する。
- `translate` 接続は 4 段パイプラインのような自動再接続を行わず、切断・異常時はフロントエンドへ `error` を通知して当該セッションを終了する。

## 互換性確認用の固定データ

- 既存の [音声パイプラインのWebSocket契約](audio-pipeline-websocket.md#互換性確認用の固定データ) と同じ方針で、`sincro-models` の実シリアライズ結果から固定データを生成し、`--check` によるバイト単位の再現性検査と Go 側の復号・符号化テストで互換性を検証する。
- 対象は `SpeechTranslatorInitializeRequest`（見本あり・見本なし）、`SpeechTranslatorControlRequest`（`finish`）、`SpeechTranslatorEvent`（`ready` / `text` / `audio` / `late` / `done` / `error`）とする。固定データは手編集しない。生成スクリプトは [generate_fixtures.py](../../../sincromisor-server/sincro-rtc/internal/translate/protocol/testdata/generate_fixtures.py) に置く。

## 確認項目

| 観点       | 確認内容                                                                           |
| ---------- | ---------------------------------------------------------------------------------- |
| 初期化     | 見本なし・見本あり（1〜10 秒）が受理され、範囲外・奇数バイト・未知方向が拒否される |
| 排他制御   | 同時接続時に待機上限超過で `translator_busy` が返り、切断後に再接続できる          |
| 同期出力   | 音声滞留中に後続 `text` が先行送出されず、全音声後に `done` が送出される           |
| 遅延通知   | 5 秒超過で `late: true`、2 秒未満回復で `late: false` が送出される                 |
| 互換データ | 固定データ生成の `--check` と Go/Python 双方向の検証が通る                         |

## 参照

- [フロントエンドのRTC契約](frontend-rtc.md)
- [SpeechTranslatorサービス設計](../backend/services/speech-translator.md)
- [音声パイプラインのWebSocket契約](audio-pipeline-websocket.md)
