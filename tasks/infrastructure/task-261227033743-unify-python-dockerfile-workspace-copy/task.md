# Python系Dockerfileのワークスペース定義コピーとPython版指定を統一する

## 背景 / 目的

Python サービス用 Dockerfile の記述重複と `.python-version` の多重管理が、新規パッケージ追加や Python バージョン更新時の作業負荷と更新漏れの原因になっている（根拠: ユーザー要求および既存構成の不統一）。

- Python サービス用 Dockerfile 7 本のうち、[Docker/japanese-analyzer/Dockerfile](../../../Docker/japanese-analyzer/Dockerfile) は `COPY --parents --chown=1001:1001 sincromisor-server/*/pyproject.toml sincromisor-server/*/README.md sincromisor-server/*/.python-version ./` の 1 行で全ワークスペース定義をコピーしている一方、残り 6 本（`speech-extractor`、`speech-recognizer-cpu`、`speech-recognizer-nemo`、`speech-translator`、`text-processor`、`voice-synthesizer`）は全 10 パッケージを 1 つずつハードコード（各約 60 行）している。
- `sincromisor-server/` に Python パッケージを追加・削除・改名するたびに 6 本の Dockerfile すべてを手動編集しないと `uv sync --locked` が失敗する。
- ルート [.python-version](../../../.python-version)（`3.14`）と同一内容の `.python-version` が `sincromisor-server/` 配下の 10 パッケージすべてに重複配置されている。

## 完了条件（受け入れ条件）

- [x] 残り 6 本の Python サービス用 Dockerfile（`speech-extractor`、`speech-recognizer-cpu`、`speech-recognizer-nemo`、`speech-translator`、`text-processor`、`voice-synthesizer`）で、全ワークスペースメンバーを個別列挙している `COPY` ブロックが `COPY --parents`（`# syntax=docker/dockerfile:1` 前提）へ統一されている。
- [x] `sincromisor-server/*/.python-version` の 10 ファイルが `uv` のワークスペース解決やコンテナビルドに必須か検証し、ルート `.python-version` で代替できる場合は不要な重複ファイルを削除して全 7 本の Dockerfile の `COPY` も同期する（必須であれば残す理由をコメントまたはタスク記録に残す）。
- [x] 既存の `uv.lock` 整合性チェック（`uv lock --check`）および対象 Dockerfile の構文・キャッシュ効率（ソース変更時に外部依存レイヤーが無効化されない構造）が維持されている。

## 設計判断

- `COPY --parents` は既に [Docker/japanese-analyzer/Dockerfile](../../../Docker/japanese-analyzer/Dockerfile)（`# syntax=docker/dockerfile:1`）で採用済みであり、全 7 本の Python サービス用 Dockerfile を同じ構文へ揃える。
- `COPY --parents` のグロブ対象は `pyproject.toml` と `README.md`（および必要時のみ `.python-version`）に限定し、サービスソースコードや `tests/` を依存同期前レイヤーへ含めないことでビルドキャッシュ効率を維持する。
- [Docker/speech-recognizer-nemo/Dockerfile](../../../Docker/speech-recognizer-nemo/Dockerfile) 等のマルチステージ構成でも、実行ステージ側で不要な再コピーや権限崩れが起きないよう既存の `--chown` と所有権設計を維持する。

## スコープ境界

- **対象**:
    - `Docker/speech-extractor/Dockerfile`
    - `Docker/speech-recognizer-cpu/Dockerfile`
    - `Docker/speech-recognizer-nemo/Dockerfile`
    - `Docker/speech-translator/Dockerfile`
    - `Docker/text-processor/Dockerfile`
    - `Docker/voice-synthesizer/Dockerfile`
    - `Docker/japanese-analyzer/Dockerfile`（`.python-version` 整理時）
    - `sincromisor-server/*/.python-version`（要否検証のうえ整理）
- **非対象**:
    - Python サービスの `*Process.py` エントリポイント配置やモジュール名の変更
    - 各サービスの依存パッケージや基底イメージのバージョン更新

## 実装方針

- まず `sincromisor-server/*/.python-version` を一時的に外した状態で `uv lock --check` とローカル `uv` 実行、および軽量 Python サービス（例: `text-processor` や `speech-extractor`）の Docker ビルドへの影響を確認する。
- 6 本の Dockerfile で重複している 10 パッケージ分のメタデータ `COPY` ブロックを `COPY --parents` 形式へ置き換える（`# syntax=docker/dockerfile:1` ヘッダーが未記載の Dockerfile があれば先頭へ追加する）。
- 変更前後の Dockerfile の diff を確認し、コピー対象と権限（`--chown=${SINCRO_USER_ID}:${SINCRO_USER_ID}` 等）が一致していることを確かめる。

## テスト

- `uv lock --check` をリポジトリルートで実行する。
- Docker が利用可能な環境では、[Docker Compose管理ルール](../../../documents/rules/docker-compose.md) に従い、対象 Dockerfile の構文チェック（`docker buildx build --check` 等）または軽量な対象サービス 1 件以上のビルドで `uv sync --locked` 段階が通ることを確認する。
- `scripts/tests/` に関連する Compose 検証テストがあれば実行する。

## ドキュメント同期の要否

- 不要（公開契約・起動コマンド・環境変数を変更しないため。ただし [documents/design/infrastructure/compose.md](../../../documents/design/infrastructure/compose.md) 等に個別 `.python-version` への明示言及が見つかった場合のみ同期する）。

## 実装・確認結果

- ルートと全10メンバーの `.python-version` はすべて `3.14` で一致していた。`git grep .python-version` で参照を確認し、メンバー個別のファイルを参照する現行処理は Dockerfile のメタデータコピーのみだった。
- ルートの `pyproject.toml`、`uv.lock`、`.python-version`、`README.md` と各メンバーの `pyproject.toml`、`README.md` だけを一時ディレクトリに配置して検証した。ルートおよび全10メンバーからの `uv lock --check` は228パッケージを解決し、各メンバーで `uv python find` は CPython 3.14.7 を選択した。`uv tree --locked --depth 0` はルートを含む11プロジェクトを列挙し、`uv sync --locked --no-install-workspace --group text-processor --dry-run` も成功した。
- 個別の `.python-version` 10ファイルを削除し、全7本の Dockerfile を `COPY --parents` に統一した。差分で既存の `--chown`、ルートのバージョン指定、マルチステージ間コピー、外部依存導入後のソースコピーを確認した。設計文書に個別ファイルへの言及はなかった。
- `scripts/tests/docker-images-audit.test.mjs` に全7サービスのメタデータコピー構造の回帰検査を追加した。8件すべて成功した。
- `uv lock --check` は書き込み可能な一時キャッシュと `UV_NO_CONFIG=1` を指定して成功した（228パッケージ）。通常実行は既定キャッシュの書き込み制限およびユーザー設定の `exclude-newer` による再解決時の DNS 制限で失敗した。リポジトリの設定とロックは変更していない。
- `npm run infra:test` は19件、`npm run infra:test:compose` は16件すべて成功した。初回は子プロセスの `EPERM` で失敗したため、サンドボックス外で再実行した。
- `npm run tasks:fixlinks -- --check`、`npm run tasks:check:structure` は成功した。
- `npm run check:md` は子プロセスの `EPERM` を回避して再実行し、207件すべて成功した。対象タスク文書の Prettier 整形も実施した。
- `docker buildx build --check -f Docker/text-processor/Dockerfile .` は Docker ソケットへのアクセス権限がなく実行できなかった。実際のコンテナビルドは未確認であり、メタデータのみの uv 解決・導入計画と Dockerfile の構造検査で確認した。
- コメント点検: PASS。
