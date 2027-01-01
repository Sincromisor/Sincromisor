# デフォルトのDocker Composeをghcr.io取得とループバック限定公開へ見直す

## 背景 / 目的

初回デプロイする一般的な Linux ユーザーが、`README.md` に従って起動した際に次の 3 点で詰まりやすい。

1. 自作 13 サービスすべてに `pull_policy: build` が設定されており、`ghcr.io/sincromisor` の配布イメージがあるにもかかわらず初回 `docker compose up` で C++（Mecari/Bazel）・Node（二重ビルド）・Go・PyTorch のフルローカルビルドが強制される。
2. 既定の単一ホスト構成は無認証・HTTP・`SINCRO_PION_PUBLIC_IPV4=127.0.0.1` であるにもかかわらず、`sincro-frontend`（`8086/tcp`）と `sincro-rtc`（`3479/udp`）が全インターフェース（`0.0.0.0`）へ公開されており、既定でセキュアになっていない。
3. リポジトリ初期状態に `volumes/proper-noun-dictionaries/` が存在しないため、先に `docker compose up` を実行すると Docker が `root:root` 所有でディレクトリを作成し、後から非 root ユーザーが辞書 CSV を書き込めなくなる。また `volumes/sincro-cache/` を手動事前作成した場合（UID 0 以外）の権限処理にも注意が必要である。

これらを見直し、既定でセキュア（ループバック限定公開）かつ `ghcr.io` の配布イメージで確実に初回起動できる構成へ改める。あわせて WSL2 でホスト側 Windows ブラウザーから使う場合の挙動（Mirrored モードは既定 `127.0.0.1` のまま動作、NAT モードは UDP のみ WSL2 IP バインドへ切替可能）を設計・設定例・文書へ反映する。

## 完了条件（受け入れ条件）

- [x] 自作 13 サービスの `compose/*.yml` から `pull_policy: build` を削除し（または `pull_policy: missing` へ変更し）、`build:` 定義を維持したまま既定で `ghcr.io/sincromisor/*` の配布イメージを取得・利用する構成になっている。
- [x] `compose/frontend.yml` の公開先が `${SINCRO_FRONTEND_BIND_HOST:-127.0.0.1}:8086:80/tcp`、`compose/sincro-rtc.yml` のメディア UDP 公開先が `${SINCRO_PION_MEDIA_BIND_HOST:-127.0.0.1}:${SINCRO_PION_MEDIA_UDP_PORT:-3479}:${SINCRO_PION_MEDIA_UDP_PORT:-3479}/udp` になっており、単一ホスト既定ではループバックのみへバインドされる。
- [x] `examples/compose.env` に `SINCRO_FRONTEND_BIND_HOST` と `SINCRO_PION_MEDIA_BIND_HOST` のコメントアウト既定値と、別端末・WSL2 NAT モード利用時の設定説明が追記されている（`SINCRO_LOG_CONVERSATION_ENABLED` / `SINCRO_LOG_SYNTHESIS_ENABLED` の既定値 `true` は維持する）。
- [x] `volumes/proper-noun-dictionaries/.gitkeep` が追加され、`.gitignore` が空ディレクトリ追跡と実 CSV 除外を両立している。
- [x] `documents/design/infrastructure/compose.md`、`documents/design/infrastructure/image-publishing.md`、`documents/rules/docker-compose.md`、`utils/setup-devenv/README.md`、および `scripts/tests/` が新しい既定挙動と破壊的変更を反映している。
- [x] 対象インフラテスト（`npm run infra:test`、および Docker Compose CLI 利用可能環境では `npm run infra:test:compose`）と Markdown 整形検査が通過する。

## 設計判断

- **イメージ取得ポリシー**: `pull_policy: missing`（YAML 省略の既定値ではなく明示 `pull_policy: missing`、または省略統一）を採用し、通常起動では `ghcr.io` から取得しつつ、ローカルで `docker compose build` したイメージは上書き pull されないようにする。
- **ホストバインドと広告 IP の分離**: NAT 越え環境では外部広告 IP（`SINCRO_PION_PUBLIC_IPV4`）とホスト NIC のバインド先 IP が一致しない場合があるため、バインド先環境変数 `SINCRO_PION_MEDIA_BIND_HOST`（既定 `127.0.0.1`）と `SINCRO_FRONTEND_BIND_HOST`（既定 `127.0.0.1`）を独立して設ける。
- **WSL2 考慮**: WSL2 の `networkingMode=mirrored` では TCP/UDP とも `127.0.0.1` 既定のまま Windows ブラウザーから利用できる。既定の NAT モードでは TCP `8086` は `localhostForwarding` 経由で `127.0.0.1` のまま届くが、UDP `3479` は転送されないため、`SINCRO_PION_PUBLIC_IPV4` と `SINCRO_PION_MEDIA_BIND_HOST` へ WSL2 の IPv4（または `SINCRO_PION_MEDIA_BIND_HOST=0.0.0.0`）を指定する運用を案内する。
- **会話ログの既定値**: 個人利用前提の要件に基づき、`SINCRO_LOG_CONVERSATION_ENABLED` と `SINCRO_LOG_SYNTHESIS_ENABLED` の既定値 `true` は維持する。
- **破壊的変更**: 単一ホスト既定の `8086/tcp`・`3479/udp` バインドが `0.0.0.0` から `127.0.0.1` へ変わるため、既存環境で別端末や別ホストのリバプロから接続している場合は `SINCRO_PION_MEDIA_BIND_HOST`（および必要に応じ `SINCRO_FRONTEND_BIND_HOST`）の明示設定が必要になる。設計文書とコミット本文へ明記する。

## スコープ境界

- **対象**: `compose/*.yml`、`examples/compose.env`、`.gitignore`、`volumes/proper-noun-dictionaries/.gitkeep`、`Docker/service-initializer/initialize.sh`（必要時）、インフラ設計文書・ルール・WSL2 手順・`scripts/tests/`。
- **対象外**: ルート `README.md` の全面改訂と `documents/guides/` の分割（後続の文書タスクで実施）、フロントエンドの非 HTTPS エラー表示（別タスク）、既定 VRM の再ビルド不要化（別タスク）。

## 実装方針

1. `compose/` 配下の自作サービス 13 箇所の `pull_policy: build` を `pull_policy: missing` へ統一する。
2. `compose/frontend.yml` と `compose/sincro-rtc.yml` の `ports` を環境変数付きループバック既定へ変更し、`examples/compose.env` へ 1 変数 1 ファイル規則に従って追記する。
3. `volumes/proper-noun-dictionaries/.gitkeep` を配置し、`.gitignore` を `volumes/proper-noun-dictionaries/*` + `!/volumes/proper-noun-dictionaries/.gitkeep` へ更新する。
4. `scripts/tests/consul-compose.test.mjs`、`scripts/tests/env-split-compose.test.mjs`、`scripts/tests/service-initializer.test.mjs`、`scripts/tests/publish-images-compose.test.mjs` 等を更新し、新既定の公開ポートと `pull_policy`・テンプレート定義を検証する。
5. `documents/design/infrastructure/compose.md`、`documents/design/infrastructure/image-publishing.md`、`documents/rules/docker-compose.md`、`utils/setup-devenv/README.md` を同期する。

## テスト

- `compose/*.yml` 静的 YAML 検査: 自作 15 サービスすべて `pull_policy: missing`、`sincro-frontend` / `sincro-rtc` のループバック既定ポート展開、および `examples/compose.env` + `examples/env/*.env` の 1 変数 1 ファイル規則（101 項目重複なし）を通過。
- `node_modules/.bin/prettier --check`（変更した Markdown 4 ファイル）: 通過。
- `npm run infra:test`: 22 件中 16 件通過。失敗した 6 件は macOS 実行環境固有の既存不整合（`publish-images.test.mjs` の `/var` シンボリックリンク解決差と `s3-registration.test.mjs` の BSD `sed` 互換差）であり、今回の変更対象外。
- `npm run infra:test:compose`: 21 件すべて通過（0 fail。ループバック既定公開・明示バインド上書き・`pull_policy: missing`・分割環境変数・公開計画整合を含む）。

## ドキュメント同期の要否

要。既定のイメージ取得ポリシーとホスト公開ポート（破壊的変更）が変わるため、`documents/design/infrastructure/compose.md`、`documents/design/infrastructure/image-publishing.md`、`documents/rules/docker-compose.md`、`utils/setup-devenv/README.md` を本タスク内で同期する。利用者向け `README.md` と `documents/guides/` の全面整理は後続の文書タスクで行う。
