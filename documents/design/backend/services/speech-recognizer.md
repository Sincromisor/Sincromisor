# バックエンドサービス: SpeechRecognizer

## 要約

- SpeechRecognizerは抽出済み音声区間をテキストへ変換する下流サービスである。
- GPUのParakeet（NeMo基盤）とCPUのTinyASRを別サービスとして提供する。
- 固有名詞補強は取り組み計画と辞書契約に分離する。

NeMoコンテナはCUDA 13.5.1を使う。ホスト側の条件は[Compose設計](../../infrastructure/compose.md#nemoのgpu基盤)を参照する。

## 対象範囲

- 対象
    - SpeechRecognizerサービス境界
    - GPU / CPU音声認識処理の認識結果
    - 確定 / 暫定の扱い
    - 固有名詞補強との接続点
- 非対象
    - 音声抽出
    - TextProcessorの応答生成

## 責務

- Goパイプライン調停器から音声区間を受け取る。
- 音声区間を暫定 / 確定結果へ変換する。
- 必要に応じて確定結果に後処理を適用する。
- 結果をTextProcessorへ渡せるmsgpackモデルとして返す。

Parakeetは固定重みをCPU経由で復元してからGPU上へ配置し、要求ごとの累積PCMをTDTで全文認識する。TDT専用運用で未使用となるCTCヘッド（`ctc_decoder`等）はCPU上に留めてVRAM消費を抑える。空文を含め本文のスコアは `nil` とし、辞書補正は確定時だけ適用する。仮説の数値スコアは候補の採否にだけ使う。サービス登録名と保存経路はGPU版Parakeet専用の現行構成に従う。
通常復号はCUDA Graphを無効にしてGPU上で実行する。採用版のNeMoによるグラフ初期化が、認識後のWebSocket接続の受付に影響するためである。辞書候補の再探索後も同じ設定に戻す。

GPU認識器（Parakeet）の推論精度は `SINCRO_RECOGNIZER_PRECISION`（CLI `--precision`）で `bf16`（既定）・`fp32`・`int8`（オプトイン）を選ぶ。`bf16` では特徴量前処理（`preprocessor`）をFP32のまま維持し、`encoder`・`decoder`・`joint` をBF16重みとCUDA autocastで推論する。`int8` はLLMや音声翻訳との常駐同居VRAMをさらに抑えたい場合の選択肢であり、`encoder`（Conformer）の全線形層を層単位でGPU転送しつつ `torchao` weight-only INT8 へ量子化する（`decoder`・`joint` はBF16、`preprocessor` はFP32、未使用CTCはCPU維持）。実測では `bf16` 比で割当VRAMを約1.2 GiBから約0.7 GiB（約505 MiB削減）へ圧縮しつつ、通常認識・文脈補強・N-best再デコード・アイドルCPU退避復帰のいずれも `bf16` と同一出力を維持する。未対応の値、`torchao` 欠如、ネイティブBF16非対応環境では暗黙に `bf16` や `fp32` へ戻さず起動エラーとする。コンテナは `PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True` を既定設定し、10秒以上の長い確定発話や辞書再デコードの終了時に未使用のCUDA予約キャッシュが128 MiB以上ある場合だけ `torch.cuda.empty_cache()` で回収する（暫定発話と通常の短い確定発話ではキャッシュを再利用する）。

GPU認識器の暫定処理（`confirmed=False`）は `SINCRO_RECOGNIZER_PARTIAL_MODE`（CLI `--partial-mode`）で `throttled`（既定）・`cpu`・`gpu` から選ぶ。確定要求（`confirmed=True`）はモードにかかわらず常にGPU認識器と既存の固有名詞補正・再デコードで確定し、接続を跨いで暫定状態（前回本文・前回推論時刻・TinyASR状態・確定再利用スナップショット）を共有しない。

- `throttled`（既定）: 直前のGPU暫定推論完了から実効間隔以内に実行順が回ってきた未確定要求はGPU推論をスキップし、同じ接続の直前暫定本文（初回は空文）で応答を返す。実効間隔は `SINCRO_RECOGNIZER_PARTIAL_MIN_INTERVAL_MS`（CLI `--partial-min-interval-ms`、正の整数、既定 `600` ms）を基準に累積音声長に応じて段階拡張する（5秒未満は1.0倍、5秒以上15秒未満は1.5倍、15秒以上は2.5倍）。スロットルで未認識の有音末尾が残った状態で 200ms 追加入力が途絶えた休止入り時、主実行スレッドに待機・実行中ジョブがなく GPU モデルが退避中でない場合だけ、現在の累積 PCM を1回だけ先行認識（`execution_lane=primary_preconfirm`）して単一発話内スナップショットを更新する。過負荷・キュー滞留・退避中は先行認識を行わず通常確定へ縮退する。
- `cpu`: 未確定要求だけを接続ごとの `speech-recognizer-cpu`（TinyASR、CPU実行、辞書補正なし）へ委譲し、CPU暫定専用の単一スレッドで処理する。発話中のGPU推論および先行認識は行わない。アイドル時CPU退避（`SINCRO_RECOGNIZER_IDLE_OFFLOAD_SECONDS > 0`）を併用している場合は、発話の1回目のCPU暫定字幕を返し終えた直後に共有GPUモデルが退避中であれば主実行スレッドへ先読みGPU復帰を非同期予約し（発話中の再退避時は再予約する）、確定到着前の復帰待ちを抑える（先読み後に無通信が続けばアイドルタイマーを再武装して再退避する）。確定要求ではCPU状態を解放してからGPUで確定認識する。`SINCRO_CPU_RECOGNIZER_MODEL_DIR`（CLI `--cpu-model-dir`、既定 `/opt/sincromisor/models/tinyasr`）の固定ハッシュ資材を起動時に検証し、欠如時は起動エラーとする。`cpu` 以外ではTinyASRモデルやライブラリを読み込まない。
- `gpu`: 従来どおり全ての未確定要求をGPUで認識し、単一発話内スナップショットを更新する。

確定時のテール遅延を抑えるため、`throttled` / `gpu` モードでは直近の GPU 認識結果（内部数値スコア付き仮説と、文脈補強・N-best 有効時のみ CPU へ切り離したエンコード表現）を単一接続・単一発話内でのみ保持する。確定要求が直前の認識済み接頭辞（BLAKE2b 一致）に厳格無音（20ms 窓ごとに `peak <= 256` かつ `rms <= 64`、上限 4 秒）だけを付加した状態なら再エンコードを省いて確定昇格し、保留語がある場合だけ CPU 退避エンコードを一時的に GPU へ載せて既存の文脈補強・N-best 再デコードを実行する。発話再開で新しい有音 PCM が追加された場合はスナップショットを直ちに無効化して通常確定認識へフォールバックする。また通常確定認識（`cpu` モードを含むキャッシュ未利用経路）では、300ms の安全マージンを残して 200ms 以上短縮できる過剰な末尾無音だけをモデル入力から削り、保存サービス（`RecognitionStorage`）へは従来どおり完全な累積 PCM を 1 回だけ渡す。GPU テンソル自体は要求終了・確定・例外・切断時に必ず解放し、要求間で保持しない。

環境別の選択指針として、CPU余力がある環境では `SINCRO_RECOGNIZER_PARTIAL_MODE=cpu`、CPUが限られる環境や暫定字幕もGPU品質を保ちたい環境では既定の `throttled`、最大追従が必要な環境では `gpu` を使う。GPU認識器を使わずに運用する場合は、[認識器の配置](../../infrastructure/compose.md#認識器の配置)から用途に合う CPU 配置（`cpu-chat`・`cpu-sincro`・`cpu-all`）を選ぶ。

GPU認識器の待機中VRAM消費を抑えるため、`SINCRO_RECOGNIZER_IDLE_OFFLOAD_SECONDS`（CLI `--idle-offload-seconds`、非負整数、既定 `300` 秒、`0` で無効）でアイドル時のCPU退避を制御する。起動完了または最後の主実行スレッドでの認識完了から設定秒数のあいだ主実行器に実行中・待機中の要求がない場合だけ、共有の単一推論スレッド上でモデル重みを精度を維持したままホストメモリ（CPU RAM）へ移し `torch.cuda.empty_cache()` を実行する。退避中も `/api/v1/SpeechRecognizer/statuses` はHTTP 200を返し続け、Consul登録を維持する。さらに内部制御ヒントとして `POST /api/v1/{worker_type}/prewarm`（退避中モデルの非同期先読み復帰と完了後のアイドルタイマー再武装）と `POST /api/v1/{worker_type}/offload`（接続数 0 かつ非稼働時のみ即時退避、使用中は中断せず `busy`、退避無効や非対応サービスでは `noop`）を提供する。次のGPU認識要求が到着すると推論前に元の精度・デバイス配置（`preprocessor` はFP32、Parakeet未使用CTCはCPU維持）でCUDAへ自動復帰させ、退避・復帰の所要時間を本文・音声を含まない `recognizer_model_offload` イベントで記録する。なお、PyTorchプロセスのCUDAコンテキスト自体（数百MiB）は残存し、ホストRAMへモデル重み分（BF16のParakeetで約1.2 GiB）を保持するトレードオフがあるため、ホストRAMが厳しい環境や初回復帰遅延を避けたい環境では `0` を指定して常駐維持する。

## 差分音声の受信

Goは接続あたり未応答要求を1件とし、応答待ちの間の同一発話の未送信PCMだけを順序どおり結合する。結合要求は末尾の通番・確定状態・`start_at`を持ち、送信済み音声を再送しない。Recognizerは通番の連続性を要求せず、受けた差分を発話ごとに累積するため、従来の個別差分と結合差分の両方を処理できる。確定時の累積PCMと補正条件は同じである。

Goの `recognition_request_sent`は送信要求数、代表した抽出入力数、最初の未送信差分から送信開始までの `pending_ms`を本文なしで記録する。これはRecognizer内部の `queue_wait_ms`、`execution_ms`と別の区間であり、表示更新間隔や確定待ちの比較ではGo側の保留も含める。

Recognizerでも16kHz・モノラル・int16・2バイトと配列の整合、非負のID、有限の開始時刻を検証する。接続内の会話IDは固定し、通番は増加を要求する。発話IDの増加は前の発話の確定後だけ許可し、確定済み発話への追加や再利用を拒否する。

累積PCMは保存側の単独上限と同じ64MiBまでとし、倍増する確保容量も上限内に収める。確定要求の処理終了後は確保した音声を解放する。これらは資源保護の上限であり、GPUで処理可能な長さや認識品質を保証しない。長い音声を黙って切り捨てたり、途中で別発話へ分割したりしない。

受信と認識は同じ接続のTaskGroupで進め、推論待ち中も相手の切断を検出する。受信フレームはGoと同じ1MiB、先読みは1件まで、送信待ちは5秒を上限とする。形式・順序違反と上限超過は接続異常として記録し、Goの既存の世代回復へ渡す。正常なGo経路の差分結合とMessagePack形式は維持する。

## CPU認識と共通処理

`SpeechRecognizerCPU`はTinyASRのCPUサービスであり、状態確認は `/api/v1/SpeechRecognizerCPU/statuses`、認識WebSocketは既存と同じ `/api/v1/SpeechRecognizer/recognize` を使う。Consulの登録名をNeMoの `SpeechRecognizer` と分ける。起動対象とGoの探索先は[認識器の配置](../../infrastructure/compose.md#認識器の配置)に従う。

入力の累積・接続管理・推論実行器・辞書の表層補正・保存担当は `sincro-recognizer` パッケージに置き、NeMoやTorchを依存に含めない。CPU専用パッケージは `speech-recognizer-cpu`、イメージは `Docker/speech-recognizer-cpu/Dockerfile` から作る。NeMo専用の文脈補強・N-best再デコードはNeMoパッケージに残す。

TinyASRは [日本語INT4モデルと付属Silero VAD](https://huggingface.co/TelegramMessenger/TinyASR/tree/688bb321efd4609a4ff1378647faba0a6ce4e48e)（2027-01-01参照）をAPI v10のネイティブライブラリで実行する。言語を `ja` に固定し、省CPUモード、既定1スレッド・確定時の貪欲復号で動作する。`SINCRO_CPU_RECOGNIZER_THREADS` と `SINCRO_CPU_RECOGNIZER_BEAM_SIZE` で調整できる。モデルとライブラリの配置・照合は[保存領域](../../infrastructure/storage.md#cpu認識器のモデル)に従う。CPU単独・GPU版CPU暫定は同じモデルと設定を利用する。

接続ごとに発話の処理済み標本数と復号状態を保持し、共通入力が貸す累積PCMの未処理末尾だけを16 kHzモノラルfloat32へ変換して投入する。TinyASRが内部で確定した語を接頭辞に追加し、未確定語を差し替えて全文仮説を返す。発話終端はSpeechExtractorが決定し、確定要求の残りの音声を投入してからネイティブセッションを確定・解放する。

暫定は全文仮説で、空でも同じ識別情報の応答を返す。確定時だけ辞書の表層補正を適用し、完全なPCMと補正後の結果を共通保存担当へ一回渡す。スコアは[欠測契約](../../contracts/audio-pipeline-websocket.md#認識スコアの欠測)に従う。推論例外を最後の暫定文へ置き換えず、接続失敗としてGoへ伝える。確定後は発話状態を初期化し、切断時は実行中推論の回収後に接続固有のPCM・復号状態を閉じる。サービス終了時はCPU暫定・主実行器の使用が終了した後に共有TinyASRモデルを解放する。同じ会話IDの再接続でも状態を共有しない。

CPUで辞書を有効にした場合はCSVの設定・読込み失敗を起動エラーとする。Sudachi初期化失敗時の補正無効化と診断は共通の既存契約に従う。NeMo固有の再デコード設定はCPU側で使わない。

## 固有名詞認識の補強

- 辞書仕様
    - `documents/design/contracts/proper-noun-dictionary.md`
- 導入計画
    - `documents/design/initiatives/proper-noun-biasing.md`
- 基本方針
    - 暫定の低遅延経路を保つ。
    - 確定時の読み一致補正、文脈による認識候補の補強、上位N候補の再順位付けは実装済みである。辞書と各機能の設定に応じて適用する。
    - 未補正の音声認識結果と補正の追跡記録はデバッグ可能に残す。

Parakeetは、保留した読みの辞書候補から補強木を作り、TDTの `malsd_batch` で探索する。再順位付けでは同じ符号化結果を補強木なしで復号し、指定した探索幅の上位候補を比較する。

文脈補強の再デコードは文章全体の代替候補を返すため、先頭候補だけを元の文章と比較する。候補同士を連結しない。空候補なら元の認識を保持する。上位N候補の再順位付けでは候補ごとに比較する。空辞書ではSudachiを生成せず、初期化失敗時も診断して辞書補正を無効にし、通常認識を継続する。

## 変更時の確認

- `SpeechRecognizerResult`を変える場合はWebSocket契約とTextProcessorを同時に確認する。
- 辞書列を変える場合は固有名詞辞書の契約を更新する。
- 確定専用の重い処理を入れる場合は遅延と代替処理を確認する。

## 辞書の追加手順

CSVの作成・配置・設定・読込み確認は[固有名詞辞書の利用ガイド](../../../guides/proper-noun-dictionary.md)を参照する。列と補正の仕様は[辞書契約](../../contracts/proper-noun-dictionary.md)に定める。

## 運用ログ

GPU版Parakeetの運用ログは`recognition_result`へ本文と会話・発話・シーケンスID、確定状態を記録する。`SINCRO_LOG_CONVERSATION_ENABLED=false`では本文イベントを出さず、処理時間と結果だけを残す。補正追跡の運用ログへの重複出力はしない。認識音声・結果ファイルとS3保存はこの設定の対象外である。
書式・例外情報・設定反映は[ログ基盤](../../infrastructure/logging.md#pythonのjsonl出力)を参照する。

## 参照

- `documents/design/contracts/audio-pipeline-websocket.md`
- `documents/design/contracts/proper-noun-dictionary.md`
- `documents/design/initiatives/proper-noun-biasing.md`
- `documents/design/archive/legacy-flat/backend_speech_recognizer.md`
- `documents/design/archive/legacy-flat/backend_speech_recognizer_proper_noun_biasing.md`

## 共有モデルの実行と終了

`recognition_execution`は実行した要求ごとに、専用スレッドへの投入から開始までの `queue_wait_ms`と、推論・補正の `execution_ms`を記録する。時刻差は単調時計で測り、会話・発話・通番と確定状態、成功・失敗、実行レーン（`execution_lane=primary` / `cpu_partial` / `primary_preconfirm`）、および確定再利用診断（`confirmed_reuse=none` / `reused` / `reused_redecode` / `trimmed`、`preconfirmed`、`trimmed_samples`）を添える。保存分離前の `execution_ms`にはローカル保存・S3保存が含まれていたため、過去ログと同じ意味の値として比較しない。`recognition_processing.query_time`も推論・補正の秒数であり、WebSocketの受信待ちや送信時間は含まない。

未開始で取り消された要求は実行記録を出さない。開始済み要求の実行結果は、呼出元が取消済みでも回収後に記録するため、`outcome=success`はブラウザーへの配送成功を意味しない。本文・音声・保存先・例外の自由文は追加しない。

サービス所有の主実行器（単一ThreadPoolExecutor）でWorkerを生成し、GPU認識・候補再試行・退避・復帰を直列実行する。CPU暫定要求だけは専用の単一スレッドへ投入し、GPU稼働カウントから除外する。両実行器は実行中と待機中を合わせて32件の受付枠を共有する。接続固有の状態は接続ロックで保護し、先読み予約はロック外で行う。接続は完了を非同期に待ち、その間も状態確認を受け付ける。未開始の取消要求は実行しない。実行中の取消はモデル設定の復元と入力参照の解放まで回収する。全接続の終了後、受付を停止し、CPU暫定実行器を回収してから主実行スレッドでWorkerを解放する。CPU単独サービスは主実行器だけを使用する。

共有推論の受付枠は実行中・未開始の合計32件とし、満杯なら即時失敗する。未開始の取消では音声参照を直ちに外すが、実行器が待ち項目を取り出すまで枠を保持する。Futureの取消だけで内部キューに音声が残ったり、取消と再投入で待ち項目が増え続けたりすることを防ぐ。保存受渡し待ちはこの推論枠を占有しない。

S3は接続5秒・読取り30秒・1試行、認識と合成で共有する外部符号化は30秒を上限とする。符号化の時間切れは子プロセスを回収して伝播する。GPU推論の強制停止や自動再試行は追加しない。

## 認識記録の保存

CPU・GPU共通で[保存先の指定](../../infrastructure/storage.md#録音と認識結果)に従う。保存先がないときは実行器に保存サービスを渡さず、保存枠の予約、コピー、符号化と書き込みを省く。辞書補正と認識結果の返却は変えない。

保存を有効にした場合、確定時のローカルJSON・補正追跡・音声とS3のJSON・音声を、モデルから独立した保存サービスへ引き渡す。`RecognitionStorage`は受理前に件数・音声バイト数を予約し、その後にCPU音声・認識結果・補正情報を所有コピーする。保存専用の単一スレッドとS3クライアントをサービスが所有し、接続切断後も受理済みの保存を続ける。GPUテンソルや接続固有クライアントは渡さない。

予約中・待機中・実行中を合計して32件、PCM 64MiBまでとする。満杯時は枠が空くまで非同期に待つため、当該結果の返却は遅れるが、共有モデルは他接続の推論を実行できる。枠予約前の取消は未保存として診断し、予約後のコピー・投入失敗では枠を解放する。単独で64MiBを超える音声は永久待機せず、`audio_exceeds_capacity`として保存失敗を明示し認識結果を返す。上限を超える音声の分割保存は行わない。

受理後は保存完了を待たずに認識結果を返す。保存先、キー、JSONの形式、ローカルのOpus優先・未配置時のWAV、S3のOpus未配置時の音声保存省略を維持する。Opusが必要な場合は一度だけ圧縮し、両保存先で同じ生成物を使う。保存例外は独立した `recognition_storage`診断にし、認識成功の条件から外す。従来のローカル保存例外が認識要求も失敗させていた動作から変わる。

S3準備の失敗でもローカル保存を続け、次のジョブで再び準備する。Opus圧縮失敗時はJSON・補正追跡を残し、ローカル音声はWAVへ退避する。S3ではJSONを保存し、音声の省略理由を記録する。予約後のコピー・投入失敗でも枠を解放し、診断して認識結果を返す。取消やプロセス終了要求は握り潰さない。

ローカル保存の会話IDは単一のディレクトリ名として検証する。会話ディレクトリと全出力ファイルの既存シンボリックリンク、設定した保存ルート外への逸脱を最初の書込み前に拒否する。保存領域を同時に書き換えるローカル利用者との競合を防ぐ仕組みは持たないため、保存ルートはサービスが管理する。

保存の受渡し待ちは `recognition_storage.stage=handoff`の `elapsed_ms`、専用スレッドの待ちは `stage=execution`の `queue_wait_ms`、保存実行は同イベントの `elapsed_ms`で区別する。保存先ごとの成功・失敗は既存の `peer=local/s3`のイベントで確認する。正常終了では新規受付を止め、受理済みジョブを回収した後にS3クライアントと保存実行器を閉じる。強制終了時の永続化保証は追加しない。

## 認識の段階

GPU認識器（Parakeet）の `ParakeetDecoder` は、16kHz音声の正規化と前後0.5秒の余白追加、特徴量前処理・エンコード、候補のデコードを分ける。encodeが返すテンソルと有効長をdecodeへ渡し、音声からの符号化・復号を行う。入力のdtype・最小長・バッチ化、dither・pad_to・eval・凍結状態の準備と復元は採用NeMoの処理を使い、推論はtorch.inference_mode内で実行する。

通信から受けたint16のPCMは、余白追加の前に `float32` へ変換して32,768で割り、振幅を `[-1, 1)` へ揃える。内部呼出しの浮動小数点音声は正規化済みとして扱う。NeMoの配列入力は、この整数PCMの振幅変換を代行しない。

NeMoの非公開の準備・入力処理・復元メソッドに依存するため、NeMo更新時には一括transcribeとの実モデル比較が必要である。ライブラリ内部の処理は複製しない。

一回のWorker.recognizeがエンコード結果と有効長を所有し、通常認識のdecode_with_scoreと必要な補強・N-bestのdecode_candidatesへ同じ値を渡す。再試行はデコードだけを行い、補強採用後のN-best省略や候補の順位付けは維持する。内部のtranscribe_candidatesはdecode_candidatesへ置換し、呼出元もエンコード済み入力へ揃えた。WebSocket契約は変更しない。

各再デコードは設定をfinallyで復元し、Workerは通常認識と全再試行の終了後、保存処理より前にGPUテンソル参照を解放する。GPUテンソル参照はWorkerのフィールドや結果・追跡情報へ保持せず、別発話・別接続・要求間への持越しを行わない（確定再利用用のエンコード表現は再デコード有効時だけCPUメモリへ切り離して単一発話内でのみ保持し、確定・発話切替・例外・切断時に破棄する）。取消は共有実行器がWorkerの終了まで回収するため、設定復元と要求内参照の解放を飛ばさない。失敗をログやFutureが保持してもGPUテンソルを残さないよう、完了した例外フレームの局所変数と呼出元のエンコード参照を解放する。例外の型・メッセージ・行情報は維持する。
