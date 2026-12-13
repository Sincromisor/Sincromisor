# Mecariを日本語解析サービス内で実行できるようにする

## 目的

[google/mecari](https://github.com/google/mecari) の発音とアクセント予測をローカルで実行し、モデルやビルド環境への依存を日本語解析サービス内に閉じ込める。

## 変更範囲

`sincromisor-server/japanese-analyzer/` のMecari専用モジュールと取得・ビルド手順を担当する。[HTTPサービス本体](../task-261213154711-analyzer-query-api/task.md)とは独立して単体実行できるようにし、Mecari固有のビルド・実行依存を他サービスの依存グループやイメージへ混入させない。VOICEVOX向けの変換、コンテナ化、利用側の変更は含めない。

## 完了条件と確認

- [x] [公開モデル](https://github.com/google/mecari/releases/tag/models-20261212) の `mecari_prons_pitch.bin` を使う（公式説明・配布物は2026-12-13参照）。実装とモデルの版、SHA-256による配布物の検証方法、ライセンス・帰属表記の配置（`sincromisor-server/assets/3rd_party/mecari/` 等）、採用したPython 3.14環境からの呼出し方式と取得・ビルド・実行手順を残す。モデル本体をGitに追加しない。
- [x] 準備済みのモデルを再利用し、外部APIに接続せず複数の文を解析できる。「東京へ行きますか？」「14:30に集合です。」などを実モデルに通し、原文との対応、発音、句開始、核の位置と単位、休止・無音を後続の変換処理で区別できることを確認する。
- [x] 読込み失敗と解析不能を呼出元で識別でき、空文字・記号のみ・長文などの境界入力でプロセス全体が異常終了しないこと、および複数要求の同時呼出しに対する並列実行方針（スレッド安全性の確認または排他制御）を確認する。[クエリ変換](../task-261213154712-mecari-query/task.md)に渡す出力例と、モデル更新時に必要な作業を記録する。

## 確認結果

- 固定版・検証・帰属
    - 上流 `google/mecari` コミット `5faf9a60aa70ca7433ed476d7a0a80c22f476b5a`、モデルリリース `models-20261212`（`mecari_prons_pitch.bin.xz` SHA-256 `43c1a804539430e2551fcabe7b6f5ee8f5de0052d3d44602797afbee0a3f27f3`、展開後 `mecari_prons_pitch.bin` SHA-256 `6ca3ca6343233bf4b853f37ec88de5b331ce6fd71e36b84e30372cb6b6e88281`）を [assets.py](../../../sincromisor-server/japanese-analyzer/src/japanese_analyzer/mecari/assets.py) と [Dockerfile.builder](../../../sincromisor-server/japanese-analyzer/native/mecari_worker/Dockerfile.builder) に固定し、[assets/3rd_party/mecari/](../../../sincromisor-server/assets/3rd_party/mecari/README.md) に `LICENSE`（Apache 2.0）・`README.md`・`THIRD_PARTY_NOTICES` を配置した。モデル本体およびビルド済みバイナリはGit管理外（`work.agents/`）とし未追跡であることを確認した。
- ネイティブワーカービルドとDocker容量確認
    - `bash sincromisor-server/japanese-analyzer/native/mecari_worker/build_worker.sh work.agents/mecari-build` でUbuntu 24.04 + Clang 22 / libc++ 22 + Bazel 9により単体バイナリ `mecari_worker`（6.6 MiB、組込みICUデータ内蔵、動的依存は `libc.so.6` / `libm.so.6` / `libgcc_s.so.1` のみ）をビルドした。
    - `docker buildx build --target export --output type=local` を用いたため新規Dockerイメージ・コンテナの残存は0件（`default` ビルダー、ビルド前後で Images 34件 / 70.44 GB・Containers 0件不変、Build Cache は 47.17 GB → 51.02 GB で +3.85 GB 増加、作業領域の空き容量 186 GiB）。Bazelキャッシュは後続のComposeビルド（`task-261213154712-analyzer-compose`）で再利用するため保持した。
- 静的検査・型検査・単体および実モデル試験
    - `uv run --no-config --offline --group dev ruff check` / `ruff format --check` / `ty check`: 通過
    - `SINCRO_MECARI_WORKER_BIN=work.agents/mecari-build/mecari_worker SINCRO_MECARI_MODEL_PATH=work.agents/mecari-models/mecari_prons_pitch.bin uv run --no-config --offline --group dev --group japanese-analyzer pytest -v sincromisor-server/japanese-analyzer/tests`: 26件通過（モデルSHA-256・並行展開、破損/途中切断モデルのFlatBuffer構造検証拒否、「東京へ行きますか？」「14:30に集合です。」「？！。、」・約2,000文字長文・境界入力・4スレッド並列呼出し、非ブロッキング書込み時間切れ、例外・トレースバック秘匿、厳密フレーム長・余剰フレーム拒否、`auto_restart=False`・起動失敗時の子プロセス回収）
    - `python -W error -m japanese_analyzer.mecari.assets --verify-only` および `python -W error -m japanese_analyzer.mecari` 単体CLI: 警告0件で通過
    - Prettier・`npm run tasks:fixlinks -- --check`: 通過
- コードレビュー（Codex `gpt-6.3-astra`）
    - ブロッキングstdin書込みと終了時デッドロック、ロック外の応答検証による後続ワーカー誤終了、Pydantic検証例外と未知コード経由の秘匿値漏えい、起動途中失敗時の子プロセス残存、応答サイズ境界と余剰フレーム、並行モデル展開の一時ファイル競合、`auto_restart=False` 判定と `is_ready` ロック競合、破損モデルオフセットと核位置検証、ログ/CLI/文書・引き継ぎ詳細の9件を検出し、すべて修正・回帰試験を追加して再検証済み。
- 後続への引き継ぎ
    - 出力契約、実モデル出力例（「ケーキを3/4食べた」の分数誤読、`has_accent=false` と平板型の区別、母音無声化非出力を含む）、モデル更新手順、およびCompose配備時の注意点を [japanese-analyzer-mecari.md](../../../documents/design/backend/services/japanese-analyzer-mecari.md) に記録し、[設計索引](../../../documents/design/index.md) へ接続した。

全体の目的と分担は[総合評価タスク](../task-261213154441-japanese-analyzer-mecari/task.md)を参照する。
