# バックエンドサービス: JapaneseAnalyzer（Mecari実行環境）

## 要約

- [google/mecari](https://github.com/google/mecari) の発音・アクセント予測モデル（`mecari_prons_pitch.bin`）をローカルで再利用実行するための取得・ビルド・呼出し境界を定める（公式説明・配布物は2026-12-13参照）。
- Python 3.14からの呼出しには、モデルを常駐保持するC++20ワーカーバイナリ（`mecari_worker`）との標準入出力プロトコル（`subprocess.Popen` + `threading.Lock`）を採用し、C++内部の `-fno-exceptions` や境界異常からHTTPプロセスを隔離する。
- ビルド依存（Clang 22 / libc++ 22 / Bazel 9）は専用ビルダーに閉じ込め、`mecari_worker` は組込みICUデータと静的リンクした `libc++` により Ubuntu 26.04 の標準環境で追加ランタイムなしに動作する。

## 対象範囲

- 対象
    - `sincromisor-server/japanese-analyzer/native/mecari_worker/` のC++20常駐ワーカーとビルダー定義
    - `sincromisor-server/japanese-analyzer/src/japanese_analyzer/mecari/` のモデル取得・SHA-256検証・実行モジュール
    - `sincromisor-server/assets/3rd_party/mecari/` のライセンス・帰属表記
- 非対象
    - Mecari出力からVOICEVOXクエリへの変換・辞書適用・標準解析への代替統合（[JapaneseAnalyzer設計](japanese-analyzer.md) を参照）
    - [Docker Compose配備](../../infrastructure/compose.md#日本語解析サービス)と[Consul登録](../../infrastructure/consul.md#日本語解析の登録と探索)

## 採用した版・検証・帰属

| 項目                 | 固定値                                                                                       |
| -------------------- | -------------------------------------------------------------------------------------------- |
| 上流ソース           | `https://github.com/google/mecari`                                                           |
| 固定コミット         | `5faf9a60aa70ca7433ed476d7a0a80c22f476b5a`                                                   |
| 公開モデルリリース   | `models-20261212`                                                                            |
| 配布アーカイブ       | `mecari_prons_pitch.bin.xz`（25,876,900 bytes）                                              |
| アーカイブ SHA-256   | `43c1a804539430e2551fcabe7b6f5ee8f5de0052d3d44602797afbee0a3f27f3`                           |
| 展開後モデル         | `mecari_prons_pitch.bin`（29,374,808 bytes、識別子 `MJLL`）                                  |
| 展開後モデル SHA-256 | `6ca3ca6343233bf4b853f37ec88de5b331ce6fd71e36b84e30372cb6b6e88281`                           |
| ライセンス・帰属配置 | [assets/3rd_party/mecari/](../../../../sincromisor-server/assets/3rd_party/mecari/README.md) |

- モデル本体はGitへ追加しない。取得時は [assets.py](../../../../sincromisor-server/japanese-analyzer/src/japanese_analyzer/mecari/assets.py) で圧縮アーカイブと展開後ファイルの双方をSHA-256照合し、起動時はオフライン検証のみを行う。
- モデルの学習データは非公開であるが、公開モデルは公式リリースのとおり Apache License 2.0 で配布されている。

## Python 3.14からの呼出し方式と並列実行方針

- **採用方式: 専用C++20常駐ワーカー（`mecari_worker`）**
    - ワーカーは責務ごとに4モジュールへ分割している: モデル読込み・FlatBuffer検証と読取専用マッピングの所有（[model_loader.h](../../../../sincromisor-server/japanese-analyzer/native/mecari_worker/model_loader.h)）、UTF-8検証・発音分類・Mecari解析（[mecari_analyzer.h](../../../../sincromisor-server/japanese-analyzer/native/mecari_worker/mecari_analyzer.h)）、行単位フレーム解析とJSON直列化（[worker_protocol.h](../../../../sincromisor-server/japanese-analyzer/native/mecari_worker/worker_protocol.h)）、およびCLI引数解析・組込みICU初期化・入出力ループ（[mecari_worker_main.cc](../../../../sincromisor-server/japanese-analyzer/native/mecari_worker/mecari_worker_main.cc)）。
    - 上流の `//mecari/bazel:icu_wasm_data.bzl` で抽出したICUデータを組み込む。`InitializeIcu()` は起動時に一度だけXZを16バイト整列の静的領域（2 MiB）へ展開し、外部ファイル参照を無効化して登録する。データが収まらない場合は起動に失敗する。
    - `MappedModel` が通常ファイルを `mmap`（`PROT_READ`、`MAP_PRIVATE`）による読取専用マッピングで保持する。大きさ、8バイト整列、識別子、FlatBuffer構造と必須テーブルを検査し、`JapaneseAnalyzerLinear<JapaneseLatticeMecari>` の状態と発音種別を確認する。ファイル記述子はマップ後に閉じ、領域は解析器の破棄後に `munmap` する。マップ中のファイルを直接上書き・切り詰めると参照時に異常終了し得るため、更新は別ファイルを検証してから置き換え、ワーカーを再起動する。
    - `JapaneseLatticeMecari` の最良経路から発音部分とアクセントを取り出す。正規化した表記の先頭と最終バイトを `icu::Edits` で原文へ戻し、同じ文字から展開したノードを統合する。ノード間の空白と末尾空白は原文から保持する。トークン抽出とICU初期化のいずれも上流のデモに依存しない。
    - 要求は `<request_id>\t<base64_utf8_text>\n` で送り、応答は1行のJSON（`stdout` 即時flush）で受け取る。
    - `pybind11` / `ctypes` による同一プロセス実行ではなく常駐ワーカーを選んだ理由は、Mecariが `-fno-exceptions` かつ一部経路に `QCHECK` / `DCHECK` と `uint16_t` 発音長制約を持つためである。別プロセスへ分離することで、想定外の異常終了でもPythonプロセス全体を落とさず回収・再起動でき、Python 3.14のC-API依存や他サービスへの依存混入も防げる。
- **並列実行方針**
    - Python側の [MecariRuntime](../../../../sincromisor-server/japanese-analyzer/src/japanese_analyzer/mecari/runtime.py) は単一常駐ワーカーの標準入出力パイプに対する送受信・応答検証・障害回収を `threading.Lock`（I/Oロック）で1トランザクションとして直列化し、複数スレッドからの同時呼出しでも行境界の混線や後続ワーカーの誤終了を防ぐ。
    - 死活確認（`is_ready` / `worker_pid`）は別の軽量ロックで参照し、解析中もFastAPIのヘルスチェックをブロックしない。
    - [短文8種類の測定](../../../../tasks/backend/task-261214021429-mecari-worker-core-and-mmap/task.md#並列要求)で、8並列時のロック待ちp95は約13.4 ms、解析全体のp95は約15.3 ms。会話用短文では単一ワーカーを維持する。処理中は1件であり、長文を含む場合や8並列を超える場合の待ち時間は保証しない。既定10秒の通信期限はロック取得後に始まり、ロック待ちには適用されない。
    - 上流C++の `JapaneseAnalyzerLinear::Analyze` / `PredictAccents` は `const` メソッドとして実装され公式CLIでも並列呼出しされているが、本サービスでの並列安全性はPython側の直列化によって保証する。

## 取得・ビルド・単体実行手順

Ubuntu 26.04 の標準パッケージから Clang 22、libc++ 22、libc++abi 22、LLD 22 を導入する。生成した単体バイナリが要求する glibc のシンボル版は最大で `GLIBC_2.38` である。別環境で実行する場合は `readelf --version-info` と `ldd` で実際のバイナリと実行先の依存関係を確認する。

通常のDocker Compose利用では `Docker/japanese-analyzer/Dockerfile` のマルチステージビルドがワーカーのビルド、モデルのSHA-256検証付き取得、帰属資料の同梱を自動で行うため、以下の手動手順は不要である。ローカル単体開発・回帰試験で個別に資材を用意する場合のみ、リポジトリルートで一時先（例: `work.agents/`）へ配置する。

```sh
# 1. モデル取得とSHA-256検証・XZ展開
uv run --no-config --group japanese-analyzer python -m japanese_analyzer.mecari.assets work.agents/mecari-models

# 2. Ubuntu 26.04 + Clang 22 + Bazel 9ビルダーで単一バイナリをビルド
bash sincromisor-server/japanese-analyzer/native/mecari_worker/build_worker.sh work.agents/mecari-build

# 3. HTTPサービスとは独立した単体実行（オフライン、モデル再利用）
uv run --no-config --offline --group japanese-analyzer python -m japanese_analyzer.mecari \
  --worker work.agents/mecari-build/mecari_worker \
  --model work.agents/mecari-models/mecari_prons_pitch.bin \
  "東京へ行きますか？" "14:30に集合です。"
```

## 後続のクエリ変換へ渡す出力契約と例

出力モデルは [models.py](../../../../sincromisor-server/japanese-analyzer/src/japanese_analyzer/mecari/models.py) の `MecariAnalysisResult` である。

- **原文対応**: 各 `MecariToken` の `orig_byte_begin`〜`orig_byte_end` は `input_text.encode("utf-8")` 上のバイト範囲 `[begin, end)` であり、正規化後の `normalized_surface`（例: `？` → `?`）と原文 `surface` を両方保持する。
- **発音・句開始・核の位置と単位**: 各 `MecariPronPart` はひらがな発音 `pronunciation`、`SplitIntoMoras()` によるモーラ列 `moras`、句開始 `phrase_start`、部分内下げ核位置 `accent_type`（モーラ単位。`0` は当該部分に核なし、`N>=1` は当該部分の先頭から第Nモーラ直後で下降）を持つ。`has_accent=false` はアクセント予測の欠落を表し、平板型予測（`has_accent=true, accent_type=0`）とは区別する。母音の無声化はMecari出力に含まれないため、後続のクエリ変換側で方針を定める。アクセント句全体の核位置は、`phrase_start=true` から連続する発音部分の `len(moras)` を累積して求める。
- **休止・無音・未知の区別**: `kind` が `"speech"` / `"silence"` / `"empty"` / `"unknown"` を区別する。休止は `silence_level`（`sil-s`→`short`、`sil-m`→`medium`、`sil-l`→`long`、`sil`→`generic`）、発音なし記号は `empty`（`∅`）、未知発音は `unknown`（`*`）となる。
- **関連タスクとの接続点**
    - クエリ変換（[JapaneseAnalyzer設計](japanese-analyzer.md)）: 実モデルで「ケーキを3/4食べた」の `3/4` が「さんがつよっか」と誤読され、「気温は-3℃です。」で負号が `∅` に落ちる事象を前処理規則と辞書優先で扱い、調整規則の有効/無効でMecari単独予測と切り分けられる。キャッシュ版識別子（`X-Analyzer-Version`）には方式・変換版・モデル版/SHA-256・調整規則・辞書フィンガープリントを含める。
    - Compose配備（[Compose設計](../../infrastructure/compose.md#日本語解析サービス)）: 現行ビルダーは `linux-amd64` 向けBazeliskを使い、マルチステージビルドで実行イメージ（Ubuntu 26.04・UID 1001・`/opt/sincromisor/mecari/`）へワーカー・検証済みモデル・帰属資料を同梱する。バイナリ再配布時は `THIRD_PARTY_NOTICES` の依存ライブラリ個別ライセンス本文の要否も確認する。

### 実モデル出力例（`mecari_prons_pitch.bin` / `models-20261212`）

- **入力: `東京へ行きますか？`**（正規化後: `東京へ行きますか?`）

| 原文 | UTF-8範囲 | 発音       | モーラ             | 種別      | 句開始  | 部分核 |
| ---- | --------- | ---------- | ------------------ | --------- | ------- | ------ |
| 東京 | `0..6`    | とーきょー | `と, ー, きょ, ー` | `speech`  | `true`  | `0`    |
| へ   | `6..9`    | え         | `え`               | `speech`  | `false` | `0`    |
| 行き | `9..15`   | いき       | `い, き`           | `speech`  | `true`  | `0`    |
| ます | `15..21`  | ます       | `ま, す`           | `speech`  | `false` | `1`    |
| か   | `21..24`  | か         | `か`               | `speech`  | `false` | `0`    |
| ？   | `24..27`  | `sil-m`    | `[]`               | `silence` | `false` | `0`    |

句単位では「とーきょーえ」（核0・平板）と「いきますか」（核3）および末尾の中休止（`sil-m`、原文 `？` で疑問文判定可）に分かれる。

- **入力: `14:30に集合です。`**
    - `14:30`（`0..5`, `is_semiotic=true`）は1トークン内に6つの `pron_parts` を持ち、2つのアクセント句に分かれる。
        - 第1句: `じゅー`（`phrase_start=true`, `accent_type=1`）→ `よ`（`0`）→ `じ`（`0`）
        - 第2句: `さん`（`phrase_start=true`, `accent_type=0`）→ `じゅっ`（`1`）→ `ぷん`（`0`）→ 後続トークン `に`（`5..8`, `phrase_start=false`, `0`）
    - 第3句: `集合`（`8..14`, `しゅーごー`, `phrase_start=true`, `0`）→ `です`（`14..20`, `です`, `phrase_start=false`, `1`）
    - 末尾: `。`（`20..23`, `sil-m`, `kind=silence`, `silence_level=medium`）
- **入力: `？！。、`**
    - `has_speech_moras=false`。`？`/`。` は `kind=silence`（`medium`）、`！`/`、` は `kind=empty`（`∅`）として返り、プロセスは異常終了しない。

## 障害・境界入力の識別

| 例外クラス                | 発生条件                                                                                                                    |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `MecariModelLoadError`    | バイナリ・モデル不在、SHA-256不一致、FlatBuffer破損、非 `kProns` モデル、起動時間切れ                                       |
| `MecariUnanalyzableError` | 空文字・空白のみ、NUL文字、不正UTF-8（単独サロゲート）、UTF-8 16 KiB超、NFKC正規化後の連続英数字1,024文字超、Mecari解析拒否 |
| `MecariWorkerError`       | ワーカー異常終了、1要求あたりの送信・受信合計待機上限超過（既定10秒）、応答JSON 4 MiB超、余剰フレーム・ID不一致、終了後利用 |

`MecariWorkerError` 発生時は `quit` 送信を省いて子プロセスを有限時間内で強制終了・回収し、`auto_restart=True`（既定）では次回要求時に自動再起動する。例外メッセージ、原因連鎖（トレースバック）、および運用ログには入力本文や発音を含めない。C++ワーカー側の `std::getline` 自体にはフレーム長上限がないため、入力長上限の強制はPython側（`MecariRuntime`）の責務とする。

## モデル・実装更新時の手順

1. 上流 [google/mecari](https://github.com/google/mecari) の新コミットとリリース（`SHA256SUMS.txt`）を確認し、`.bin.xz` および展開後 `.bin` のSHA-256を算出する。
2. 次の箇所を同時に更新する。
    - `sincromisor-server/japanese-analyzer/src/japanese_analyzer/mecari/assets.py`（コミット・リリース・SHA-256）
    - `sincromisor-server/japanese-analyzer/native/mecari_worker/Dockerfile.builder` と `Docker/japanese-analyzer/Dockerfile`（`MECARI_COMMIT`、必要ならBazelisk/LLVM版）
    - `sincromisor-server/assets/3rd_party/mecari/README.md`・`THIRD_PARTY_NOTICES`（依存変更時はライセンスも再確認）
    - 本書（固定値と実モデル出力例）
3. `build_worker.sh` でワーカーを再ビルドし、`SINCRO_MECARI_WORKER_BIN` と `SINCRO_MECARI_MODEL_PATH` を指定して `pytest sincromisor-server/japanese-analyzer/tests` を実行して実モデル回帰を確認する。
4. 後続の `japanese-analyzer` キャッシュ版識別子（`X-Analyzer-Version`）へモデル版更新が反映されることを確認する。

## 変更時の確認

```sh
uv run --no-config --offline --group dev ruff check sincromisor-server/japanese-analyzer
uv run --no-config --offline --group dev ruff format --check sincromisor-server/japanese-analyzer
uv run --no-config --offline --group dev --group japanese-analyzer ty check sincromisor-server/japanese-analyzer
SINCRO_MECARI_WORKER_BIN=work.agents/mecari-build/mecari_worker \
  SINCRO_MECARI_MODEL_PATH=work.agents/mecari-models/mecari_prons_pitch.bin \
  uv run --no-config --offline --group dev --group japanese-analyzer pytest sincromisor-server/japanese-analyzer/tests
```

## 参照

- [JapaneseAnalyzer設計](japanese-analyzer.md)
- [Mecariライセンスと配布元情報](../../../../sincromisor-server/assets/3rd_party/mecari/README.md)
