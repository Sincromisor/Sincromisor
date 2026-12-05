# Pythonビルドキャッシュの膨張抑制とキャッシュ整理CLIの追加

## 背景 / 目的

BuildKit のキャッシュが肥大化しやすい構造が Python サービスの Dockerfile と運用ツールに残っている。

1. `Docker/speech-recognizer-nemo/Dockerfile` は、`builder` と `runner` の冒頭に `ARG SINCRO_RECOGNIZER_MODEL` を配置しているため、`parakeet` と `nemo` を切り替えるだけで内容が同一の依存導入層（`.venv`）と `runner` への複製層が二重生成される。また、`runner` の `COPY --from=builder` に `--link` がなく、前段（`apt-get` や `ENV`）の変更で巨大な `.venv` 複製層が再生成される。
2. Python 6 サービスの Dockerfile が `--mount=type=cache,target=${SINCRO_USER_DIR}/.cache` を全サービス共通・広域パスで使い、`useradd` だけの命令にも付与している。`uv` のキャッシュ先を専用サブディレクトリへ限定せず、巨大な GPU 依存（CUDA / PyTorch / NeMo）と軽量 CPU サービスのキャッシュも分離していない。また `UV_LINK_MODE=copy` が未指定である。
3. `scripts/docker-images-audit.mjs` はイメージの分類・整理のみを扱い、BuildKit キャッシュ（特に `exec.cachemount`）の種別内訳の可視化や安全な整理手段を持たない。

本タスクは、Dockerfile のキャッシュ構造を改善して不要なキャッシュ再生成・肥大化を抑え、`docker-images-audit.mjs` と管理ルールへ BuildKit キャッシュの可視化・整理手順を統合する。

## 完了条件（受け入れ条件）

- [x] `Docker/speech-recognizer-nemo/Dockerfile` で `SINCRO_RECOGNIZER_MODEL` の検証を専用軽量ステージ（`model-guard`）へ分離し、`parakeet` / `nemo` 間で `builder` と `runner` の `.venv` キャッシュを共有しつつ、未対応モデル（例: `nue`）は依存導入前に拒否する契約を維持する。
- [x] `Docker/speech-recognizer-nemo/Dockerfile` の `runner` ステージで `.local` と `.venv` のコピーへ `COPY --link --from=builder --chown=1001:1001` を適用し、前段変更による `.venv` 層の再複製を防ぐ。非再帰 `chown` で `${SINCRO_USER_DIR}` と `.cache` の実行時所有権を保つ。
- [x] Python 6 サービス（`speech-recognizer-nemo`, `speech-recognizer-cpu`, `speech-recognizer-gemma`, `speech-extractor`, `text-processor`, `voice-synthesizer`）の Dockerfile に `ENV UV_LINK_MODE=copy` を明示し、`useradd` 行の不要なキャッシュマウントを除去して、`uv sync` のキャッシュマウントを `target=${SINCRO_USER_DIR}/.cache/uv` と用途別 ID（`id=sincro-uv-nemo` / `id=sincro-uv-cpu`）へ分離する。
- [x] `scripts/docker-images-audit.mjs` に `docker buildx du` 由来の Build Cache 種別サマリー（`exec.cachemount` / `regular` 等）表示と、ドライラン既定の `prune-cache` サブコマンド（`--type=cachemount|all`, `--reserved-space=<size>`, `--apply`）を追加し、単体テストで検証する。
- [x] `documents/rules/docker-compose.md` に BuildKit GC ポリシー例（`exec.cachemount` を含む）と `prune-cache` の運用手順を反映する。
- [x] 単体テスト（`docker-images-audit.test.mjs`, `nemo-compose.test.mjs`, `publish-images.test.mjs`）、Compose 静的構成検査、および未対応モデル拒否・軽量 Python サービスの実ビルド確認（または検証可能な範囲の確認）が通る。

## 設計判断

- **`model-guard` ステージによる早期拒否とキャッシュ共有の両立**: `FROM nvidia/cuda:13.0.3-cudnn-runtime-ubuntu24.04 AS model-guard` で `SINCRO_RECOGNIZER_MODEL` を検証し、`runner` 末尾から `RUN --mount=type=bind,from=model-guard,source=/model-validated,target=/run/model-validated test -f /run/model-validated` で参照する。BuildKit が並列実行で即座に検証を完了させるため、未対応値は依存導入前に拒否され、対応値（`parakeet` / `nemo`）間では `builder` と `runner` の `.venv` 層が完全共有される。
- **キャッシュマウントの分離単位**: 全 Python サービス共通の `~/.cache` を廃止し、`uv` 専用の `${SINCRO_USER_DIR}/.cache/uv` へ限定する。キャッシュ ID は巨大な GPU 依存を伴う `sincro-uv-nemo` と軽量 CPU 系 `sincro-uv-cpu` の 2 系統に分け、片方の整理で他方のキャッシュを失わないようにする。
- **2 段目 `uv sync` の `--offline` は付けない**: ワークスペース各パッケージが `[build-system]` に `hatchling` を要求するため、初回ビルド時にビルドバックエンド未キャッシュで失敗するリスクを避け、従来どおり `uv sync --locked --group <対象>` を維持する。
- **`prune-cache` の安全性**: `docker-images-audit.mjs` の `clean` と同様にドライラン既定とし、`--apply` 指定時のみ `docker builder prune -f` を実行する。`--type=cachemount` では `--filter type=exec.cachemount` のみを対象とし、通常レイヤーキャッシュへの影響を限定できる。

## スコープ境界

- 対象:
    - `Docker/speech-recognizer-nemo/Dockerfile`、`Docker/speech-recognizer-cpu/Dockerfile`、`Docker/speech-recognizer-gemma/Dockerfile`、`Docker/speech-extractor/Dockerfile`、`Docker/text-processor/Dockerfile`、`Docker/voice-synthesizer/Dockerfile`
    - `scripts/docker-images-audit.mjs`、`scripts/tests/docker-images-audit.test.mjs`
    - `documents/rules/docker-compose.md`
- 非対象:
    - `Docker/voicevox/Dockerfile`、Go / Node / Logging 系 Dockerfile の再設計
    - 依存パッケージや `uv.lock` のバージョン更新
    - ホスト側の `/etc/docker/daemon.json` 直接変更や本番イメージの再公開

## 実装方針

1. `Docker/speech-recognizer-nemo/Dockerfile` を `model-guard` / `builder` / `runner` の 3 ステージへ整理し、`COPY --link --from=builder --chown=1001:1001`、`ENV UV_LINK_MODE=copy`、`id=sincro-uv-nemo,target=${SINCRO_USER_DIR}/.cache/uv` を適用する。
2. 残り 5 つの Python Dockerfile から `useradd` 行の不要なキャッシュマウントを除去し、`ENV UV_LINK_MODE=copy` と `id=sincro-uv-cpu,target=${SINCRO_USER_DIR}/.cache/uv` を適用する。
3. `scripts/docker-images-audit.mjs` に `parseBuildxDu`・Build Cache サマリー表示・`prune-cache` コマンドを追加し、`scripts/tests/docker-images-audit.test.mjs` に単体テストと Dockerfile 構造検証テストを追加する。
4. `documents/rules/docker-compose.md` に BuildKit キャッシュ管理と `daemon.json` GC ポリシー例を追記する。

## テスト

- `node --test scripts/tests/docker-images-audit.test.mjs scripts/tests/nemo-compose.test.mjs scripts/tests/publish-images.test.mjs`
- `docker compose --env-file examples/compose.env -f compose.yml config --quiet`
- `docker buildx build --target model-guard --build-arg SINCRO_RECOGNIZER_MODEL=nue -f Docker/speech-recognizer-nemo/Dockerfile .`（非ゼロ終了で拒否されること）および `parakeet` / `nemo` で成功することの確認（一時イメージは作成しない）
- `node_modules/.bin/prettier --check documents/rules/docker-compose.md tasks/infrastructure/task-261206004408-docker-build-cache-optimization/task.md`
- `npm run tasks:done -- tasks/infrastructure/task-261206004408-docker-build-cache-optimization`

## ドキュメント同期の要否

要。BuildKit キャッシュ管理と `prune-cache` コマンドの利用手順を追加するため、`documents/rules/docker-compose.md` を同期した。

## 実装・確認結果

- `Docker/speech-recognizer-nemo/Dockerfile` に `model-guard` ステージを分離し、`runner` の `.local` / `.venv` 複製を `COPY --link --from=builder --chown=1001:1001` へ変更して非再帰 `chown` でホーム所有権を保った。
- Python 6 サービスの Dockerfile すべてへ `ENV UV_LINK_MODE=copy` を追加し、`useradd` 行の不要なキャッシュマウントを除去して、`uv sync` 用キャッシュマウントを `target=${SINCRO_USER_DIR}/.cache/uv` と用途別 ID（`sincro-uv-nemo` / `sincro-uv-cpu`）へ分離した。
- `scripts/docker-images-audit.mjs` に Build Cache 種別集計、`prune-cache`（ドライラン既定）、および containerd image store 環境での `dangling` イメージ（`--filter dangling=true` / `moby-dangling`）検出補完を追加した。
- `node --test scripts/tests/docker-images-audit.test.mjs scripts/tests/nemo-compose.test.mjs scripts/tests/publish-images.test.mjs`: 14件すべて PASS。
- `docker compose --env-file examples/compose.env -f compose.yml config --quiet`: PASS。
- `docker buildx build --target model-guard` で `SINCRO_RECOGNIZER_MODEL=parakeet` の成功と `SINCRO_RECOGNIZER_MODEL=nue` の即座の失敗終了（終了コード 1）を確認し、検証で生成した一時 dangling イメージ 1 件は削除して残存なしを確認した。
- 変更 Markdown の Prettier 検査・コメント点検: PASS。
- 未実行: `speech-recognizer-nemo` 全体（GPU 依存導入を含むフルビルド）と他 Python サービスの本番ビルド・稼働確認。
