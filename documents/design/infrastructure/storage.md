# インフラ: 保存領域

## 録音と認識結果

`SINCRO_RECOGNIZER_STORAGE` はCPU・GPU共通の設定で、`off` は保存なし、`local` はローカル、`s3` はS3、`both` は両方に保存する。空欄では録音ディレクトリとS3認証情報が揃った保存先をそれぞれ使う。保存先を明示した場合は、必要な設定が足りなければ起動時にエラーを返す。ローカルだけを使う場合はS3を探索しない。既存データと運用ログの本文設定は変更しない。

Compose で `local` または `both` を明示すると、録音専用の名前付きボリューム `recognition-audio` を認識器の録音先にマウントする。初期化処理は新規ボリュームのルートを認識器の UID 1001 に渡す。既存の録音は移動しない。[起動対象の選択](compose.md#録音と合成音声の保存先を選ぶ)はルートの設定で行う。

## 合成音声の保存対象

`SINCRO_SYNTHESIZER_CACHE_POLICY` は、`all`（既定）で全長、`short` で短文だけを対象にする。`off` ではRedisとS3を探索せず、合成音声を保存しない。既存のキャッシュは削除しない。認識結果の保存とは独立して設定できる。

## 要約

- 保存領域はRedisとSeaweedFSを中心に、サービス間の一時状態やファイル保存を支える。
- MinIOは利用対象から除外し、検証用構成も含めSeaweedFSを使う。
- 保存領域を変更する場合はDocker Compose、環境変数、利用サービスを同時に確認する。

## 対象範囲

- 対象
    - Redis
    - SeaweedFS
    - 保存領域関連環境変数 / Docker Compose
- 非対象
    - 各サービスの業務ロジック

## 責務

- Redis
    - 軽量な一時状態やキャッシュ用途を担う。
- SeaweedFS
    - 認識音声・認識結果と音声合成キャッシュを保存する。運用ログはVictoriaLogsへ保存する。

## 既定 VRM モデルの差し替え領域（`volumes/characters`）

サーバー既定のキャラクターモデル（`/characters/default.vrm`）をイメージ再ビルドなしで差し替えるため、`volumes/characters/` を `sincro-frontend` と `sincro-rtc` の `/opt/sincromisor/custom-characters` へ読み取り専用でマウントする。
`volumes/characters/default.vrm` が配置されている場合のみ優先配信し（`Cache-Control: no-cache`）、未配置時はイメージ同梱の `/characters/default.vrm` を配信する。空ディレクトリは `.gitkeep` で追跡し、配置した `.vrm` ファイルは `.gitignore` で除外する。

## 日本語解析のモデルと辞書

[日本語解析サービス](compose.md#日本語解析サービス)は、ビルド時にSHA-256検証済みモデルと静的リンク済みワーカーをイメージ内の `/opt/sincromisor/mecari/` へ同梱する（既定の `SINCRO_ANALYZER_MECARI_WORKER` は `/opt/sincromisor/mecari/mecari_worker`、`SINCRO_ANALYZER_MECARI_MODEL` は `/opt/sincromisor/mecari/mecari_prons_pitch.bin`）。
通常起動ではホスト側 `volumes/mecari/` の事前作成やバインドマウントは不要であり、空ディレクトリで同梱資材を上書きしない。外部ビルドや別モデルへ差し替える場合だけ、任意パスへマウントして環境変数を上書きする。
認識器と共有する `volumes/proper-noun-dictionaries/` は `/opt/sincromisor/proper-noun-dictionaries` へ読み取り専用でマウントする。
UID 1001にディレクトリの通過と辞書の読取りを許可する。辞書を読めない場合は空辞書で続行するため、状態応答の版に辞書の指紋があることも確認する。

## 音声翻訳モデル

[音声翻訳サービス](../backend/services/speech-translator.md)は [tencent/LIVoice-Simul-4B](https://huggingface.co/tencent/LIVoice-Simul-4B) の固定リビジョン `a132ea1882f9787da1471b8dc01e9df801d59fed` を使用する。モデルカードの利用条件に同意してから取得する。配布元ライセンスにはEU域内での利用を意図しない旨の条件が含まれるため、利用者が利用条件を確認する。

モデル一式の保存には約15GBの空き容量を確保する。既定の `bf16` 構成では、本体・補助モデル（CosyVoice Flow/HiFT・話者特徴抽出）・Dual Thinker/Talkerの静的キャッシュ・CUDA Graphを含めて、PyTorch予約VRAMで約14.6 GiB・起動前比の推論ピーク増分で約14.8 GiB（16 GB級GPUで全体約15.9〜16.0 GiB）を占有する。`SINCRO_TRANSLATOR_QUANTIZATION` で weight-only 量子化を有効化すると、`thinker-int8` でPyTorch予約約11.7 GiB（推論ピーク増分約12.1 GiB）、`thinker-int4` でPyTorch予約約9.8 GiB（推論ピーク増分約10.1 GiB、16 GB級GPUでブラウザー描画との併用余力を確保）、`int4` でPyTorch予約約7.8 GiB（推論ピーク増分約8.1 GiB・ロード時ピーク約5.4 GiB、12 GB級GPUでの単独運用目安）まで削減できる。なお `int4` でもチャット構成（Parakeet＋Gemma 4、約9.2 GiB）との合計は約17.3 GiBとなるため、16 GB級GPUでの同時常駐は行わず、`translate` 単独での運用または24 GB級以上のGPU・別GPUホストへの分散配置を前提とする。実際の必要VRAMは導入先でモデルのロードと推論を行って確認する。

既定のホスト側保存先は `volumes/translator-models/`、コンテナ内は `/opt/sincromisor/models/translator` とする。`SINCRO_TRANSLATOR_MODEL_DIR` でホスト側の保存先を変更でき、相対パスは `compose/` 基準で解決する。固定版のモデル一式を事前配置するか、Hugging Faceの利用許可を得たアカウントで取得する。

Hugging Face CLIを使って取得する場合はリポジトリのルートで次を実行する。ログイン時に取得許可のある読取用トークンを入力する。

```sh
uvx --from huggingface-hub hf auth login
uvx --from huggingface-hub hf download tencent/LIVoice-Simul-4B --revision a132ea1882f9787da1471b8dc01e9df801d59fed --local-dir volumes/translator-models
```

配置先の直下に `config.json` とモデル資材一式があることを確認し、コンテナのUID 1001に各ディレクトリの通過とファイルの読取りを許可する。重みや認証トークンはGit・イメージへ含めない。
起動時の自動取得は行わず、モデルが欠損している場合は起動を失敗させる。配置後は [起動確認](compose.md#任意の音声翻訳)を行う。

## CPU認識器のモデル

CPU単独認識器とGPU版のCPU暫定認識器はTinyASRの日本語モデル・付属Silero VADとネイティブライブラリをイメージ内の`/opt/sincromisor/models/tinyasr`へ配置する。
ビルドと起動時にモデルのハッシュを確認し、起動時にはライブラリのAPI版と読込みを確認する。モデル用の永続マウントは不要である。
`SINCRO_CPU_RECOGNIZER_MODEL_DIR`を変更する場合も固定資材一式が必要で、旧Kodama資材の場所を指定している設定は更新が必要になる。
NeMoのキャッシュとは分離し、配置の切替でキャッシュを削除しない。
認識JSONと音声は既存と同じ保存処理・S3バケットを使う。

## モデルキャッシュ

GPU認識器（Parakeet）はNVIDIAの日本語モデルをDeNAが追加学習した重みを使う。取得元・帰属・利用条件（CC BY 4.0）は[固定版のモデルカード](https://huggingface.co/dena-ai/parakeet-tdt_ctc-0.6b-ja-dialogue/blob/839ce2508439c6865394a18f0e0899eec925fe3d/README_JA.md)を参照する。
初回はHubキャッシュに固定版の `parakeet-tdt_ctc-0.6b-ja-dialogue.nemo` を取得し、毎回[固定SHA-256](../../../sincromisor-server/speech-recognizer-nemo/src/speech_recognizer_nemo/parakeet_asset.py)と照合する。取得失敗や不一致・破損では起動を中止し、キャッシュを保持する。取得途中の `.incomplete` ファイルを正常なモデルとして扱わず、独自の完了印やキャッシュ削除は行わない。

保存先はホストの `volumes/sincro-cache`、コンテナ内は `/opt/sincromisor/.cache`であり、
モデルはその下の `huggingface/hub/`にある。実行ユーザーはUID 1001である。
`service-initializer`がComposeの作成した保存先の所有者をUID 1001へ設定してから認識を起動する。
root以外が所有する既存キャッシュと配下のファイルの所有者・権限は変更しない。
モデルの再帰的な所有者変更やキャッシュ削除は行わない。

オフラインで使う場合は、接続可能な環境で同じ版を一度取得し、`huggingface/hub/models--dena-ai--parakeet-tdt_ctc-0.6b-ja-dialogue/` を `blobs/` と `snapshots/` のリンク関係を保って同じ位置へコピーする。事前配置後は外部接続を必要としない。

S3のバケット・認証準備は `s3-bootstrap`が担い、認識と音声合成がその正常終了を待つ。

## S3の認証と保存データ

`SINCRO_S3_SECRET_KEY`が空欄の場合は、`s3-credential-initializer`が
暗号学的乱数32バイトの16進表記をS3専用の `s3-auth`ボリュームの `/auth/secret`へ保存する。
再作成時も同じ値を再利用し、AgentServer用トークンとは別のボリュームにする。
初期化処理・音声認識・音声合成だけに `/run/sincromisor-s3-auth`として読み取り専用で渡す。
`with-s3-secret.sh`が明示値を優先し、空欄なら保存値を既存の環境変数へ読み込む。

`s3-bootstrap`は選択されたキーを `s3.configure`で該当利用者の同じアクセスキーへ反映する。
従来の `ALLOW_SECRET_ROTATION=0`による不一致拒否は廃止し、起動設定を正とする。
別の利用者や保存済みオブジェクトは削除しない。
キーを含む設定JSONをログへ出さず、対象バケットへの署名付き要求の成功と、
不正キーに対する403応答を確認してから正常終了する。
この確認に失敗すれば音声認識・音声合成の起動も止める。

### S3キーの変更

`env/secrets.env`の `SINCRO_S3_SECRET_KEY`を変更し、`docker compose down` →
`docker compose up -d`でS3と利用サービスを再作成する。変更を許可する別フラグは不要である。
手動キーは英数字と `_ . , / + = -`を使える。空白・改行などコマンドの解釈を変える文字は起動前に拒否する。
キーを空欄へ戻した場合は、`s3-auth`に保存済みの自動生成値へ戻る。
分散配置ではS3と利用サービスの全ホストに同じ明示値を設定して再作成する。S3 を別ホストへ分離する場合は、提供側で `SINCRO_S3_PUBLIC_BIND_HOST` に管理 IPv4 を設定し、利用側で `compose/distributed-remote-s3.yml` を重ねる（[ノード別の配置](compose.md#ノード別の配置)）。
ホストごとの自動生成値は共有されないため、分散配置の共通キーには使わない。

キーは接続の認証に使う。キー変更に伴う保存済みオブジェクトの再暗号化は行わない。
標準Composeは本体を `sincro-s3-data`、管理情報を `sincro-s3-master-data`、
ファイル管理情報と認証設定を `sincro-s3-filer-data`へ保存する。
`down`後も名前付きボリュームを保持する。`down -v`は保存データを削除するため変更手順に使わない。

### 以前の匿名ボリュームの引継ぎ

以前の構成はMasterとFilerの `/data`に名前を指定していなかった。
`down`でコンテナを削除すると、その匿名ボリュームは次回起動時に自動で再利用されない。
既存データを引き継ぐ場合は、再作成前に元の `/data`のボリューム名を確認し、
停止状態で新しい名前付きボリュームへ内容をコピーするか、管理用の追加Composeで元のボリュームを明示して使う。
コンテナ削除済みで対応が不明な場合は、匿名ボリュームを推測で選んだり削除したりしない。
本体とFilerのファイル管理情報を揃えて引き継ぐため、バックアップには3領域を含める。

## チャット用GGUF

`llama-model-initializer`は選択したE2B/E4B Q4_0またはQwen3-14B Q4_K_Mを取得・照合する。固定リポジトリ、リビジョン、SHA-256、API別名の対応表は[`model-assets.sh`](../../../Docker/service-initializer/model-assets.sh)に一元化する。ファイル名とAPI別名の組は[Compose設計](compose.md#チャット用llm)を参照する。

返答用モデルの保存先は`SINCRO_LLAMA_MODEL_DIR`（既定`volumes/llama-models`）を使う。相対パスは`compose/`を基準とし、Composeが保存先を作成する。初期化コンテナだけに書込みを許可し、推論サービスには`/models`へ読み取り専用でマウントする。なお旧`gemma-chat`配置で使っていた`volumes/gemma-recognizer-models`は撤去済みのため不要であり、既存ホストに残っている場合は利用者が任意で削除できる。

取得中は`.part`へ保存し、固定SHA-256の一致後だけ最終名へ変更する。既存資産も同じ値で照合し、不一致・通信失敗・未登録ファイル・別名の不一致では起動を拒否する。破損した既存ファイルを上書きせず、途中ファイルは次回取得で置き換える。任意名のファイルの存在だけで起動する旧設定は受け入れない。

`llama-server`は返答用テキストLLM専用とし、`--no-mmproj`でマルチモーダル投影器の自動読込みを無効にする。

## サービス間の認証

`service-initializer`が暗号学的乱数32バイトを16進表記にしたトークンを生成し、
`service-auth`名前付きボリュームの `/auth/token`へ保存する。
一時ファイルから改名して確定し、既存トークンは再生成しない。
AgentServer、TextProcessor、および `sincro-rtc`（家族記憶管理プロキシ用）へ `/run/sincromisor-auth` として読み取り専用で渡す。
各サービスのUIDが異なるためファイルは0444とし、ホストや他サービスへはマウントしない。
管理者が明示した環境変数を優先し、未指定時だけこのファイルを使う。
トークンをログやGitへ出力しない。

## 認証データベース（`sincro-auth-data`）

`sincro-auth-data` 名前付きボリュームを `sincro-rtc` の `/var/lib/sincromisor/auth`（UID 1001、権限 `700`）へマウントし、SQLite（WAL モード、権限 `600`）の `auth.db` を保存する。`SINCRO_AUTH_MODE=disabled`（既定）では初期化を行わず、`passkey` モードまたは `sincro-rtc auth` CLI 実行時に `auth_users`・`auth_passkeys`・`auth_sessions`・`auth_invites` を冪等に初期化する。セッション ID および招待・ブートストラップ・復旧トークンは SHA-256 ハッシュのみを保存し、生トークンは DB やログへ残さない。`agent-data` の `family_members` と不変 `user_id` で紐付くため、バックアップ・復元は両ボリュームを停止中に WAL 補助ファイルを含めて対で保全する（運用手順は [Passkey認証の復旧と運用](../../guides/passkey-recovery.md#2-バックアップと復元) を参照）。

## Mastraの設定と会話

`agent-data`名前付きボリュームをagent-serverの `/data`へ割り当てる。
UID 1000のnodeユーザーが権限700の領域に単一libSQL `mastra.db`を置き、Editor設定と会話履歴、家族キャラクターの4層長期記憶（人格の核、家族共有記憶、メンバー記憶、エピソード・自己成長メモ）、FTS5索引と `family_consolidation_queue` を保存する。SQLiteはWALモードで、同じディレクトリの `mastra.db-wal` と `mastra.db-shm` も稼働中の保存状態に関わる。バックアップは接続を閉じた状態またはSQLiteの整合バックアップで取得する。
管理者だけがバックアップを扱い、秘密を含む設定や会話をGitや公開検証資料へ保存しない。
コンテナの再作成ではボリュームを維持し、初期指示で公開済み設定を上書きしない。
詳細な認証・thread分離は[AgentServer](../backend/services/agent-server.md)を参照する。

## 変更時の確認

- 保存領域エンドポイントや認証情報を変える場合は `examples/env/secrets.env`など該当する `examples/env/*.env` とDocker Composeを同時更新する。
- 保存オブジェクトのスキーマやパスを変える場合は利用サービスの受信処理 / 書き込み処理を同時更新する。
- 検証用構成もSeaweedFSを使い、廃止済みMinIOへの依存を再導入しない。

## ログ基盤

中央の保存・公開先・Consul登録は[ログの保存と検索](logging.md)を参照する。

`victoria-logs-data`は中央保存、`vector-data`は通常ログ・死活確認ログ（各約256MiB）の送信待ちディスクバッファとVectorの収集状態、`observer-data`は配送の前回観測を保持する。ホストのjournalへは依存せず、各コンテナのローカル原本はDockerのデュアルロギングキャッシュ（Vector自身は`local`ドライバー）が保持する。[原本からの回収範囲](logging.md#原本バッファ復旧)は、DockerのメモリバッファとVectorのディスクバッファに残る範囲で決まる。既存環境から移行する際も`victoria-logs-data`、`vector-data`、`observer-data`は維持し、旧`journal-gap.json`が残っていても手動削除は不要である。原本とバッファを同時に失う物理故障には別ホスト保管が必要になる。

中央の整合バックアップは停止中に採取する。操作と隔離復元の確認は[ログ回収・バックアップガイド](../../guides/logging-backup.md#バックアップを取得する)を参照する。バックアップ後の受理済みログをVectorが必ず再送する保証はなく、中央のみの故障でもその区間を失い得る。

## 参照

- `documents/design/infrastructure/compose.md`
- `documents/design/archive/legacy-flat/backend_storage.md`

## Irodoriのモデル

[公式のモデル取得手順と利用条件](https://github.com/nyosegawa/irodori-cpu/tree/v0.2.1#ライセンス)を確認する。[v5-Small-MFのQ8_0](https://huggingface.co/sakasegawa/Irodori-TTS-v5-Small-MF-GGUF)と[Fast Decoder](https://huggingface.co/Aratako/Semantic-DACVAE-Japanese-32dim-Fast-Decoder)はMITライセンスである。[モデルカード](https://huggingface.co/Aratako/Irodori-TTS-v5-Small-MF)に従い、同意のない声の模倣や人を欺く用途には使わない。

ビルドターゲット `irodori` のイメージで、書き込み可能なディレクトリを `/opt/irodori-cache` にマウントして `/opt/irodori/irodori-cpu pull irodori-tts-v5-mf:q8_0 fast-24k` を一度実行する。実行時には同じ場所を読み取り専用にする。起動用の [worker](../../../Docker/voice-synthesizer/irodori-worker.sh) は本体と選択したデコーダーの変換済みファイルをSHA-256で照合する。欠損・不一致時は起動を中止し、会話中に取得しない。

## chibi-ttsのモデルと辞書

[chibi-tts](https://huggingface.co/simulacra-inc/chibi-tts) と [chibi-yomi](https://huggingface.co/simulacra-inc/chibi-yomi) のINT4・INT8、英単語辞書をビルド時に取得する。ランタイムと両モデルの配布元はApache License 2.0を指定している。利用・再配布時には各配布元のライセンスと表示条件を確認する。

[取得処理](../../../Docker/voice-synthesizer/chibi/prepare.mjs)はランタイムのカタログが指定するリビジョンを使う。取得時と[読込み時](../../../Docker/voice-synthesizer/chibi/load.mjs)にサイズとSHA-256を照合する。ファイルが欠けている場合や照合に失敗した場合は起動を中止する。実行時の外部通信や追加のダウンロードは不要である。

## 合成方式別のキャッシュ

ローカル合成はRedisとS3の既存の本文キーに `local-pcm-v1/<方式>/<合成条件のSHA-256>/` を付ける。条件にはランタイムとモデルの版、話者、精度、速度、デコーダーなどを含め、版が特定できない音声は保存しない。VOICEVOXの保存形式は維持する。ローカル合成の内部保存では `query` を明示的にnull、モーラ列を空にし、WAVとともに復元する。配信用MessagePackの形式は変えない。
