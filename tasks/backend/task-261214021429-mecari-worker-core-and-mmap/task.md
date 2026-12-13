# Mecariワーカーのweb_demo依存を除去しmmap読込みと並列性を整理する

## 目的

[mecari_worker](../../../sincromisor-server/japanese-analyzer/native/mecari_worker/mecari_worker_main.cc) と [MecariRuntime](../../../sincromisor-server/japanese-analyzer/src/japanese_analyzer/mecari/runtime.py) について、上流デモ内部APIへの依存・全量コピー読込み・単一プロセス直列化という制約を解消または実測で裏付け、Mecariの性能特性（mmap・スレッドセーフ・低メモリ）を活かせる実装へ整える。

### 解決する問題

1. **上流デモ内部実装への依存**: [mecari_analyzer.cc](../../../sincromisor-server/japanese-analyzer/native/mecari_worker/mecari_analyzer.cc) と [BUILD.bazel](../../../sincromisor-server/japanese-analyzer/native/mecari_worker/BUILD.bazel) が `//mecari/web_demo:mecari_web_demo_core` と `//mecari/web_demo:wasm_icu_init` に直接依存しており、上流のデモUI都合の変更で壊れやすい。
2. **mmap未使用によるコピーと起動時間増**: [model_loader.cc](../../../sincromisor-server/japanese-analyzer/native/mecari_worker/model_loader.cc) が29 MiBのモデルをヒープへ全量読込して整列バッファへ `memcpy` しているため、複数ワーカー化してもOSのページキャッシュを共有できず、起動時のモデル準備にも約320 msかかる。
3. **並列実行方針が机上のまま未検証**: `JapaneseAnalyzerLinear::Analyze` / `PredictAccents` は `const` でスレッドセーフだが、現行の `MecariRuntime` は単一ワーカーのstdin/stdoutパイプを `threading.Lock` で完全直列化しており、「将来拡張できる」と記しただけで同時要求時の実測や並列設計の確認がない。

## 変更範囲

- 対象
    - `sincromisor-server/japanese-analyzer/native/mecari_worker/`（`BUILD.bazel`, `model_loader.*`, `mecari_analyzer.*`, `mecari_worker_main.cc`, `worker_protocol.*`）
    - `sincromisor-server/japanese-analyzer/src/japanese_analyzer/mecari/runtime.py`（並列実行またはワーカープール対応が必要な場合）
    - `sincromisor-server/japanese-analyzer/tests/test_mecari_runtime.py`
    - [JapaneseAnalyzer（Mecari実行環境）設計](../../../documents/design/backend/services/japanese-analyzer-mecari.md)
- 今回行わないこと
    - 上流 `google/mecari` のコミット更新やモデル学習（AROW+FOBOS再学習）
    - Docker Compose配備形態の変更や `voice-synthesizer` 同居化（後続タスク（`task-261214021436-analyzer-deployment-and-cost-eval`）で比較・検討する）

## 完了条件

- [x] **`//mecari/web_demo` 依存の除去**:
    - `mecari_analyzer.cc` から `//mecari/web_demo:mecari_web_demo_core` への依存を除去し、上流コアAPI（`JapaneseLatticeMecari`、`JapaneseNodeMecari`、`icu::Edits` 等）を使って同等のトークン・原文バイト範囲・発音・句開始・核位置抽出を `sincromisor_worker` 側で実装する。
    - ICUデータ初期化（`wasm_icu_init`）についても、デモ外の上流ターゲットまたは組込みICU初期化へ置き換えられるか確認して置き換える。上流Bazel定義の制約で最小限の依存が残る場合は、対象ターゲットを1つに限定し具体的根拠を設計文書へ明記する（「調査した結果そのまま残した」だけの未対応にしない）。
    - 置き換え前後の出力一致（日本語文、`14:30に集合です。`、`東京へ行きますか？`、`？！。、`、長文、境界入力）を実モデル試験で確認する。
- [x] **モデルの `mmap` 読込み化**:
    - `model_loader.cc` でモデルファイルを読取専用の `mmap`（`MAP_PRIVATE` / `PROT_READ` 等）でマッピングし、終了時に `munmap` で解放するRAII所有クラスへ置き換える（ファイルサイズ0や8バイトアライメント・FlatBuffer検証・必須テーブル検証・破損ファイル拒否の既存契約をすべて維持する）。
    - 変更前後で、ワーカー起動〜`ready` までの時間および常駐RSS（プライベートRSS / 共有マッピングの違いを含む）を実測し、結果を `task.md` に記録する。
- [x] **並列要求への対応と実測裏付け**:
    - 単一ワーカー直列化の限界を実測（1並列・4並列・8並列で複数文を同時投入したスループット・中央値・p95待ち時間）し、同時セッション運用で並列化が必要ならワーカー内マルチスレッドまたは複数ワーカープール（あるいはIPC並行処理）を実装して前後差を実測する。直列化を維持する判断を採る場合でも、根拠となる8並列時のp95実測値と上限を提示し、未測定のまま「将来拡張できる」で済ませない。
- [x] **実ビルドと回帰確認・設計同期**:
    - `bash sincromisor-server/japanese-analyzer/native/mecari_worker/build_worker.sh work.agents/mecari-build` で単体バイナリを再ビルドし、動的依存が増えていないこと（`ldd`）とDocker管理ルールに沿った容量・後片付けを確認する。
    - [JapaneseAnalyzer（Mecari実行環境）設計](../../../documents/design/backend/services/japanese-analyzer-mecari.md) を最新実装・実測結果へ同期する。

## 確認方法

- リポジトリルートで以下を実行し、すべて通過すること。
    - `bash sincromisor-server/japanese-analyzer/native/mecari_worker/build_worker.sh work.agents/mecari-build`
    - `uv run --no-config --offline --group dev ruff check sincromisor-server/japanese-analyzer`
    - `uv run --no-config --offline --group dev ruff format --check sincromisor-server/japanese-analyzer`
    - `uv run --no-config --offline --group dev --group japanese-analyzer ty check sincromisor-server/japanese-analyzer`
    - `SINCRO_MECARI_WORKER_BIN=work.agents/mecari-build/mecari_worker SINCRO_MECARI_MODEL_PATH=work.agents/mecari-models/mecari_prons_pitch.bin uv run --no-config --offline --group dev --group japanese-analyzer pytest -v sincromisor-server/japanese-analyzer/tests`
- 変更したMarkdownを Prettier と `npm run tasks:fixlinks -- --check` で確認する。

## 関連

- 先行タスク: [Mecariの実行環境](../task-261213154711-mecari-runtime/task.md)
- 後続タスク: 配置形態とコスト比較（`task-261214021436-analyzer-deployment-and-cost-eval`）

## 確認結果

### 依存と回帰

- 固定版のコアから直接トークンを抽出し、上流のデータ生成規則と既存のliblzmaでICUを初期化した。`//mecari/web_demo` への依存は残っていない。旧版 `be2037474aa2` と新版 `8d95853cb8bc`（バイナリのSHA-256先頭12桁）で同一モデルを使った。
- 日本語文、時刻、疑問文、記号のみ、約2,000文字、空白、展開文字、外国語、連続英字、空文字、NUL、不正UTF-8など21入力について、標準入出力の応答行をエラーも含めてバイト単位で比較し、すべて一致した。実モデル回帰試験に原文の再構築、正規化範囲、外国語判定、空ファイル拒否、読取専用マッピングを追加した。
- 単体ビルドは成功し、新規警告はなかった。`ldd` の動的依存は引き続きlibm、libgcc_s、libc。clang-format、Ruffの検査・整形、ty、実モデルを含むpytest 81件、Prettier、リンク検査を確認した。マッピングの寿命と原文への対応付けをコメントに記した。
- ローカル出力のみで新規イメージ・コンテナの残存はない。ビルダーのキャッシュは51.63 GBから51.68 GBに増え、空きは前後とも182 GiB。共有のBazelキャッシュは再利用のため保持し、既存のビルダーの回収対象とした。

### 起動とメモリ

子プロセス生成直前から `ready` の読取りまでを測り、初回を除く5回の中央値を採った。Python側のハッシュ検査は含まない。旧→新、新→旧の順で測定し、起動時間は旧302.1 / 283.0 ms、新83.5 / 88.5 ms。ICU初期化や依存構成も変わっており、差のすべてをマッピングの効果とはみなせない。

初回の比較で準備完了直後の `smaps_rollup` を取得した。2プロセス時は同じバイナリとモデルで2個目を起動後、1個目を再測定した。単位はKiB。専用・共有はそれぞれクリーンとダーティーの合計。単独ではファイル由来のページも専用に計上され得る。

| ワーカー |   RSS |  専用 / 共有 |   PSS |
| -------- | ----: | -----------: | ----: |
| 旧・単独 | 48660 | 47004 / 1656 | 47046 |
| 新・単独 | 28400 | 26744 / 1656 | 26787 |
| 旧・2個  | 48660 | 42740 / 5920 | 44913 |
| 新・2個  | 28400 | 4840 / 23560 | 15833 |

### 並列要求

同一の `MecariRuntime` に1・4・8スレッドから同時に要求した。「東京へ行きますか？」「14:30に集合です。」「今日はいい天気ですね。」「価格は1,280円（税込）です。」「明日は晴れるといいですね。」「気温は-3℃です。」「Sincromisorです。」「ケーキを3/4食べた」を各1回準備実行後、開始位置をずらし、各条件で計1,600件を連続投入した。測定用のロックで取得待ちを計時し、全体はPythonの `analyze` 呼出しから返却までを測った。HTTPと音声合成は含まない。時間は中央値 / p95 / 最大（ms）、p95は昇順の1,520番目。

| 版・並列数 | 件/秒 | ロック待ち               | 解析全体                 |
| ---------- | ----: | ------------------------ | ------------------------ |
| 旧・1      | 753.1 | 0.001 / 0.001 / 0.039    | 1.207 / 2.184 / 8.113    |
| 旧・4      | 755.0 | 3.844 / 5.203 / 6.183    | 5.122 / 6.792 / 8.428    |
| 旧・8      | 717.7 | 9.700 / 11.588 / 13.762  | 11.060 / 13.121 / 15.273 |
| 新・1      | 698.3 | 0.001 / 0.001 / 0.002    | 1.321 / 2.339 / 2.862    |
| 新・4      | 607.5 | 4.838 / 6.739 / 9.335    | 6.433 / 8.750 / 11.712   |
| 新・8      | 648.1 | 10.617 / 13.432 / 16.682 | 12.073 / 15.262 / 18.759 |

逆順でも8並列は新649.8件/秒、旧682.7件/秒で、新版の処理量は低下した。新版のロック待ちは中央値10.523、p95 13.415、最大20.093 ms、解析全体は12.033 / 15.286 / 22.544 ms。実行は常に1件で、並列数を増やしても処理量は伸びない。

[先行測定](../task-261213154713-analyzer-latency/task.md)の最初のPCMまで約200 msに対し、今回の短文8並列でも待ちのp95は約13.4 msに収まった。会話の要求頻度に対して毎秒600件以上の処理量があるため、追加ワーカーの起動・メモリ・障害回収の負担を避け単一ワーカーを維持する。検証上限は短文8並列。実測最大は保証値ではなく、長文による後続の待ちや、ロック取得前の待機時間には上限がない。
