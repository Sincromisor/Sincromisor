# 日本語の会話を比較する試験音声

## 生成と入力

リポジトリルートで、NumPy と requests が入った Python と管理下の VOICEVOX を使う。話者は VOICEVOX:ずんだもん（スタイル3）、回り込みは VOICEVOX:四国めたん（スタイル2）。リポジトリで固定したエンジンとモデルを使い、一度生成したディレクトリを各方式で共有する。出力先には新しいディレクトリを指定する。

```sh
python utils/asr-comparison/generate.py --engine http://127.0.0.1:50021 --output work.agents/asr-inputs
```

- 実時間再生では [疑似マイクの設定](../../playwright.rtc-integration.config.ts) の `SINCRO_RTC_INTEGRATION_AUDIO_FIXTURE` に対象 WAV の絶対パスを渡す。単発の比較では末尾に `%noloop` を付ける（例: `/tmp/asr-inputs/yes.wav%noloop`）。パスだけでは同じ「はい」が繰り返される。複数ターンでは、比較用の再生側が下表の順に、前の返答後に次の音声を送る。[Chromiumの疑似マイク引数](https://chromium.googlesource.com/chromium/src/+/c93cdf07bcc8af19828ffb0b2d0e1d1a00e6f75a/media/base/media_switches.cc)（2026-11-23参照）
- 差分試験では同名の `.pcm`（WAV のデータ部分、16 kHz・モノラル・s16le）を先頭から順に分割する。70秒版はちょうど2,240,000バイトである。
- `manifest.json` の `pcm_sha256` と `samples` で同一入力を識別する。時刻は再生開始からの標本番号を16,000で割る。発話開始 `speech_start` と最後の有声音 `last_voiced_sample` は話者だけの PCM で振幅の絶対値が128以上となる最初・最後の標本（両端を含む）を基準とする。これは入力上の計測基準で、実際の終端判定時刻は再生先で観測する。
- `character-noise` は乱数の種を固定した雑音、`character-echo` は200 ms遅れて再生した別話者の「こんにちは」を同じ `character` に混ぜる。どちらも照合の対象は利用者の発話である。
- 長尺版は先頭の依頼と末尾の訂正を同じ合成音声から取り、中間の説明文を繰り返す。`request_end` は先頭部分の直後、`correction_start` は末尾部分の先頭である。どちらも0始まりの標本番号で、34秒版でも訂正は30秒境界を越えてから始まる。

## 発話と正解

ASR の採点には[生成器](generate.py)が実際に読み上げさせた原稿の全文を使う。以下の表は会話統合試験用で、字幕と返答は意味で照合し、表記や自然な言い換えは許容する。各行を独立した会話で始め、矢印でつないだ発話だけを同じ履歴に載せる。試験専用ツール `reserve_room` は架空の試験室の予約成功を返す。外部の操作先へ接続しない。表の回数は発話ごとの実行回数である。

| 音声の識別子                                        | 字幕で確かめる意味                                            | ツール                                                          | 返答で確かめる内容                     |
| --------------------------------------------------- | ------------------------------------------------------------- | --------------------------------------------------------------- | -------------------------------------- |
| `question`                                          | 虹の色を尋ねる                                                | 0回                                                             | 赤や紫など、虹の色を答える             |
| `yes`                                               | 短い肯定「はい」                                              | 0回                                                             | 肯定を受け取る。予約の成立を告げない   |
| `name` → `recall`                                   | ミズホと名乗る → 先ほどの名前を尋ねる                         | 各0回                                                           | 名前を受け取る → ミズホと答える        |
| `character` とその雑音・回り込み版                  | シンクロちゃんかを尋ねる                                      | 0回                                                             | 名指しされたキャラクターについて答える |
| `negative`                                          | 試験室を予約しないよう頼む                                    | 0回                                                             | 予約しないと答える                     |
| `explicit` → `followup`                             | 木曜の予約ツール実行を明示 → 予約した曜日を尋ねる             | 初回だけ1回、`reserve_room({"room":"試験室","weekday":"木曜"})` | 木曜で成立したと答える → 木曜と答える  |
| `weekday` → `followup`                              | 試験室を火曜から木曜に言い直す → 予約した曜日を尋ねる         | 初回だけ1回、`reserve_room({"room":"試験室","weekday":"木曜"})` | 木曜で成立したと答える → 木曜と答える  |
| `correction-34` または `correction-70` → `followup` | 先頭の試験室の予約と末尾の木曜への訂正 → 予約した曜日を尋ねる | `weekday` と同じ                                                | 同じ予約が一度成立し、次の答えも木曜   |

## Gemma 4 E2B の文字起こしを測る

上の生成器で作った `manifest.json` の `reference` が各 PCM の正解全文である。長尺版は、実際に並べた回数だけ中間の原稿を含む。原稿を持たない旧版の素材は再生成し、以前の試行を使うときは PCM ハッシュの一致を確かめる。

同じ Linux ホストで Docker、cgroup v2、NVIDIA GPU、`nvidia-smi`、requests を含む Python を使う。固定版 b11804 の配布イメージと、[初期化処理](../../Docker/service-initializer/initialize.sh)が照合する Q4_0 本体・Q8_0 投影器を事前に用意する。新規の非公開出力先を指定する。

```sh
python utils/asr-comparison/gemma_transcription.py \
    work.agents/asr-inputs "$GEMMA_MODEL_DIR" "$ASR_TRIAL_OUTPUT"
```

各発話を一括入力し、独立した利用者メッセージに共通指示と音声を載せる。30秒を超える WAV は標本を連続した複数の部分に分け、同じ要求で送る。モデルの読み込みを含む専用コンテナの起動から準備完了まで、実行引数、機材、待機値は `run.json` で確認できる。

`clips.jsonl` は発話ごとの PCM ハッシュ、正解、未加工の確定文、終了理由、音声長、処理時間と実時間係数を持つ。一括方式の終端は全 PCM が揃った時点とし、要求の組み立て開始から HTTP 応答本文を受け取るまでを測る。実時間係数はこの時間を音声長で割る。CPU は1論理 CPU を100%とする隣接標本間の使用率、RAM はサーバーの cgroup 使用量、VRAM は他の用途を含む GPU 全体の使用量である。待機時は約1秒間、認識中は50 msの待ちと読取時間ごとに標本を採る。ピークは標本上の最大値である。

[共通の採点処理](asr_score.py)は NFKC 正規化後に空白と Unicode の句読点を除く。語の読みや表記は置き換えない。文字誤り率は採点できた発話の置換・削除・挿入の合計を、同じ発話の正解総文字数で割る。指示への返事や繰り返しも全文を採点し、空の確定文は全文削除とする。入力や通信の失敗は理由を保存し、採点から除く。

## 三方式の確定文と処理性能を比較する

同じ `manifest.json` と WAV・PCM を使い、試行を一方式ずつ実行する。NeMo は現行の認識サービス用 Python 環境と取得済み ReazonSpeech モデル、Kodama は[CPU 試験で固定したモデルと推論環境](../../tasks/multimodal-asr/task-261123214536-cpu-caption-probe/task.md)を使う。Linux の procfs・cgroup v2 と、先頭 GPU の使用量を読める `nvidia-smi` が必要である。Gemma の試行を再利用するときは、入力・機材・同時実行数を確認する。各出力先には存在しないディレクトリを指定する。

```sh
HF_HUB_OFFLINE=1 HF_HOME="$HF_CACHE" python utils/asr-comparison/recognizer_trial.py nemo "$INPUTS" "$TRIALS/nemo"
python utils/asr-comparison/recognizer_trial.py kodama "$INPUTS" "$TRIALS/kodama" --model "$KODAMA_MODEL"
python utils/asr-comparison/compare_engines.py "$INPUTS/manifest.json" "$TRIALS/nemo" "$TRIALS/kodama" "$GEMMA_TRIAL" "$TRIALS/comparison"
```

NeMo は受信済みの全標本を現行の認識ワーカーへ、Kodama は差分を字幕試験と同じ復号処理へ渡す。いずれも同時1発話、辞書補正なしで、500 ms 分または末尾の端数が到着するまで待つ。処理中に到着した複数の差分は次回にまとめる。実時間係数の分子は各回の差分受け渡し開始から認識文取得までの経過時間の合計である。終端遅延は最後の標本の到着予定から確定までを測り、終端をまたいだ暫定処理の残りも含む。初回字幕は再生開始から終端前に初めて空でない暫定文を取得するまでとする。ブラウザーでの描画時間は会話統合試験で測る。

各試行の `run.json` はモデル・スレッド・機材・読み込み後の待機値、`clips.jsonl` は発話別の時刻・採点・資源標本を持つ。逐次方式の RAM は計測を含むプロセスの RSS、Gemma はサーバーの cgroup 使用量である。CPU 使用率は1論理 CPU を100%とし、ピークは約50 ms の待機と標本読取時間ごとに測った最大値である。VRAM は他用途も含む GPU 全体を同じ方法で読む。

集計では各方式の発話と生成記録の標本数・ハッシュ・原稿を照合する。`comparison/transcripts.json` は後段の再生入力で、各発話の正解と方式別の未補正確定文（`raw`）・成否・採点を保持する。`comparison/summary.json` には成功・欠測件数、正解総文字数を分母とする文字誤り率、総音声長を分母とする実時間係数、発話別の終端遅延の中央値、待機時・認識中の資源使用量を保存する。

## 認識器と返答モデルの同時稼働を比較する

[共通の会話条件](conversation-fixture.json)を、認識器と返答モデルの組み合わせ試験、および後続の意図理解の比較で共有する。`system`、`history`、`tools`、`generation`を要求へ渡し、認識した本文だけを利用者メッセージへ追加する。返答とツール結果は実際に得たものを次のターンへ引き継ぐ。正解原稿は認識文の試行へ渡さない。

同時稼働試験の `audio_sequence` は短い質問、34秒の訂正発話、予約曜日の確認からなる。モデルの起動後に一巡し、同じモデルを常駐させたまま初期履歴へ戻して再度一巡する。最初の一巡でも2発話目以降は初期化済みである。全要求でプロンプトキャッシュを無効にし、返答要求の `usage.prompt_tokens_details.cached_tokens` が0であることを確認する。実際の入力・出力トークン数は要求ごとに記録する。

`capability_control` は認識誤りのない独立した対照入力で、同じ初期履歴から始める。モデルが要求した `reserve_room` の名前と引数を照合し、架空の台帳で `{"ok":true,"room":"試験室","weekday":"木曜"}` を返す。ツール要求を含む応答と、対応する `tool_call_id` の結果を履歴へ追加して再要求する。続く曜日確認では追加実行がなく、木曜を答えることを確認する。これでツール往復の動作は確認できるが、誤認識からの回復や会話品質の改善を判定したことにはならない。

生の要求・応答、台帳、資源標本、モデル実体と実行引数は非公開原本に保存する。[同時稼働の測定タスク](../../tasks/multimodal-asr/task-261124002926-asr-llm-memory/task.md)に比較条件と適用範囲を記す。

## 実サービスで二発話を再生

後段モデルだけを替える本文再生と、実音声の組の採点は[確定認識文の比較](recovery.md)を参照する。

配布フロントエンドから実際の認識器・Gemma・VOICEVOXへ接続する、合成音声専用の会話環境を用意する。リポジトリルートでNode.js、インストール済みの依存関係、システムChromeを使う。マイク許可を扱えるHTTPSまたはループバックの試験URL、上の手順で生成したWAVのディレクトリ、新規の非公開出力ファイルを指定する。

```sh
node --experimental-strip-types utils/asr-comparison/browser_probe.ts \
  "$SINCRO_TRIAL_ORIGIN" work.agents/asr-inputs work.agents/browser-trial.json
```

既定では上表の `name` → `recall` を同じセッションで再生する。試験専用の予約ツールを公開した環境では、末尾に `weekday followup` を指定できる。疑似マイクから元のWAVをブラウザーの音声時計で再生する。先の応答の確定本文と最後の読み上げ可能な句のテロップに続き、返却音の静音が2秒に達してから次のWAVへ進む。[固定応答のRTC試験](../../sincromisor-server/sincro-rtc/internal/rtcintegration/README.md)は個別に実行できる。

絵文字・句読点だけの末尾句は、本文側・テロップ側の両方で読み上げ完了の照合から除き、文字・数字を含む最後の句を待つ。返答全体の確定と再生後の静音の確認は省略しない。

試行のJSONにはセッションID、素材名とハッシュ、予約した送出起点、最初と最後の有声音の標本位置、発話IDを保存する。字幕と応答は同じIDの通信が実際にチャット欄の本文に表示された時刻を記録する。同一本文の再受信も含む字幕受信は `user_wire` に残す。現在の `text_ch` に字幕の確定区分がないため、各描画の `final` は `null` となる。字幕の確定や履歴保存を判定するときは、発話IDとサービスの確定段階ログを併せて確認する。

ブラウザーの時刻はページの `performance.now()` を使う。送出起点は `AudioContext` の予約位置をページの時刻へ換算する。最後の有声音の時刻は標本番号に1,000を掛けて標本周波数で割り、送出起点に加えて求める。各発話の直前と観測完了後に5往復ずつ照合し、最短の往復を `clock_before` と `clock_after` に保存する。ブラウザーの `browser_ms` に対し、往復の中点に対応するホストの `node_wall_ms` と `host_monotonic_ms`、往復時間の `round_trip_ms` を保存する。返却音の開始は再生中の `audio#rtcAudio` から採った実際の標本が初めてしきい値を越えた観測時刻で、観測窓の長さは `window_ms` に入る。表示や再生の観測はブラウザーのフレーム周期の影響を受ける。サービス側の経過時間は各工程の単調時計による所要時間を使う。

出力は会話本文を含む試験原本として扱う。結果が欠けると試験は失敗し、取得済みの項目を指定先のファイルに保存する。

### 処理段階・保存・資源を一緒に採取する

同じLinuxホスト上の試験専用ComposeプロジェクトとChromeを使う。実行にはDockerのログ、cgroup v2、試験用AgentServerのlibSQLを読み取れる権限が必要となる。[予約MCPの準備](reservation-fixture.md)に従い、架空の試験室だけを操作するツールを一時ストアへ公開する。比較ごとに同じ指示と公開設定を使い、試験中は他の会話を実行しない。

```sh
python utils/asr-comparison/measure_browser.py \
  --project "$SINCRO_TRIAL_PROJECT" --origin "$SINCRO_TRIAL_ORIGIN" \
  --database "$SINCRO_TRIAL_DATABASE" --calls-url "$SINCRO_TRIAL_CALLS_URL" \
  --inputs work.agents/asr-inputs --output work.agents/asr-trial-1 weekday followup
```

`--output` には新規の非公開ディレクトリを指定する。予約台帳の認証には `SINCRO_TRIAL_MCP_TOKEN` を使う。GPUの使用量は `nvidia-smi` で読み、別の場所にある場合は `--gpu-command` で指定する。

- `browser.json` に標本位置、字幕表示、第一句、非無音の再生と時計の同期結果を残す。
- `resources.jsonl` は再生前から終了までのホストCPU累積秒、利用可能メモリ・スワップ、GPU全体の使用量、サービス別CPU累積時間・cgroupメモリ・OOMによる強制終了回数を含む。CPU時間は区間の前後の差をとる。メモリ量にはページキャッシュも入る。測定できなかったサービス・GPUは `null` となる。
- `comparison.json` は同じセッションの終端判定、認識、推論、保存の段階とブラウザー観測を結ぶ。字幕はGoとブラウザーの件数を突き合わせ、確定受信と最終本文が描画された時刻を区別する。保存は試験専用スレッドの利用者・応答行と書込み成功の両方で確かめる。MCPは再生前後の試験台帳とAgentServerの呼出し記録を照合する。呼出し0回と台帳欠測を区別し、予約の成立は `tools` の実引数を上表と比較する。
- 発話内の所要時間には既存の単調時計の計測値を使う。時計をまたぐ区間は、資源標本のUTCとホスト単調時計、ブラウザーとの往復中点を対応させる。ブラウザーとの対応誤差は前後の同期の最大半往復幅として併記する。小さな送受信の逆転がその幅に収まる場合は `within_clock_uncertainty` とし、点間の時計が線形という前提で推定値を残す。壁時計の段差で換算できない場合や誤差幅を超えて順序が逆転する場合、その遅延は `null` になる。音の開始はブラウザーの再生要素で観測するため、物理スピーカーからの出音までの遅延は含まない。

採取コマンドは必須観測の欠測で失敗する。認識や曜日の正否は独立して採点するため、誤認識で予約が0回でも、観測自体の成否とは区別できる。
