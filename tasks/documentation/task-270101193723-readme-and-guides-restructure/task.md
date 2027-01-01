# README.mdの簡潔化・動作要件明記とガイド文書の1ファイル1トピック分割

## 背景 / 目的

現在のルート [README.md](../../../README.md) には動作要件の不足（RTX 30 シリーズ以降のネイティブ BF16 要件、Docker Compose v2.24.4 以降、ディスク・RAM 目安、ネットワーク・ポート・サブネット要件、WSL2 での注意点、準備完了の確認方法など）がある一方、個別機能の詳細手順が混在している。

また、`documents/guides/` 配下の主要ガイド（`network-deployment.md`、`logging.md`、`scene-packages.md`、`passkey-auth.md`）は 1 ファイルに複数のトピックが混在して肥大化している。

デフォルトの `ghcr.io` 取得・ループバック限定公開（`task-270101193643-default-compose-secure-ghcr`）および既定 VRM の再ビルド不要差し替え（`task-270101193651-runtime-default-vrm-override`）を前提として、ルート `README.md` を簡潔な入口へ刷新し、`documents/guides/` を 1 ファイル 1 トピックの小規模文書へ分割・整理する。

## 完了条件（受け入れ条件）

- [x] `README.md` が簡潔な入口（目安 100〜130 行程度）に整理され、次を明記している:
    - サーバー側のハードウェア要件（x86_64 Linux、RTX 30 シリーズ以降のネイティブ BF16 対応 GPU、VRAM 目安、メモリー・ディスク空き容量目安）
    - サーバー側のソフトウェア要件（CUDA 13 対応ドライバー 580 系以降、公式 Docker Engine・Docker Compose v2.24.4 以降、NVIDIA Container Toolkit 設定済み）
    - ネットワーク要件（既定 `127.0.0.1` 限定、使用ポート・固定サブネット、初回取得用の外向き通信、別端末利用時の HTTPS＋IPv4/UDP 直接到達・TURN 非対応、WSL2 の注意点）
    - クライアント要件（対応ブラウザー水準を含む）
    - `ghcr.io` 既定のクイックスタート（`mkdir -p env && cp -n examples/env/*.env env/`、`docker compose up -d`、`docker compose ps` による準備完了確認、更新・設定反映）
    - ソース改変時の `docker compose build` の簡潔な別項目
    - 用途別ガイド一覧へのリンク
- [x] `documents/guides/` の複合ガイドが 1 ファイル 1 トピック（各 60〜130 行目安）へ分割・再編されている:
    - `network-deployment.md` → `remote-access.md`（単一ホスト別端末利用・WSL2 NAT 補足含む）、`distributed-deployment.md`（複数ホスト分散）、`scene-admin-distribution.md`（背景の全員配布）
    - `logging.md` → `logging-search.md`、`logging-privacy.md`、`logging-troubleshooting.md`、`logging-backup.md`
    - `scene-packages.md` → `scene-background-image.md`、`scene-room-package.md`
    - `passkey-auth.md` → `passkey-setup.md`、`passkey-recovery.md`
    - 新設小ガイド: `requirements-details.md`、`custom-vrm.md`、`obs-studio.md`、`local-build.md`
- [x] 既存の単一トピックガイド（`mastra-studio.md`、`proper-noun-dictionary.md`、`realtime-translate.md`）が新構成（権限・`uvx` 補足・分割後リンク）と整合している。
- [x] 旧ガイドファイルを参照しているリポジトリ内のリンク（`documents/design/index.md`、設計文書、設定テンプレートコメント、`utils/setup-devenv/README.md` 等）がすべて新ファイルへ更新され、`npm run tasks:fixlinks -- --check` でリンク切れがない。
- [x] `npm run check:md`（または変更対象すべての Prettier 検査）が通過する。

## 設計判断

- 1 ファイル 1 トピックの原則に従い、旧の複合ファイル（`network-deployment.md`、`logging.md`、`scene-packages.md`、`passkey-auth.md`）はリダイレクト残骸を残さず分割後の新ファイルへ置き換え、リポジトリ内の参照元をすべて一括更新する（後方互換の重複ファイルで負債を残さない）。
- ルート `README.md` の文体は既存の親しみやすい「です・ます」調を維持しつつ簡潔にし、`documents/guides/` 配下は [Markdown規約](../../../documents/rules/coding-md.md) に従う。
- OBS のマイク設定リンク誤記（`chrome://settings/content/camera`）など既存の不備も同時に修正する。

## スコープ境界

- **対象**: `README.md`、`documents/guides/`、`documents/design/index.md`、旧ガイドへのリンクを含む設計文書・テンプレートコメント（`examples/compose.env`、`examples/env/*.env`、`utils/setup-devenv/README.md` 等）。
- **対象外**: Compose 定義やアプリコードの挙動変更（先行タスクで実施済み）。

## 実装方針

1. `documents/guides/` の新ファイルを作成し、旧 4 ファイルを分割・削除する。
2. `README.md` を簡潔な構成へ書き換える。
3. `git grep` で旧ガイドパス（`network-deployment.md`、`logging.md`、`scene-packages.md`、`passkey-auth.md`）の全参照元を検索し、新パス・新アンカーへ更新する。
4. `npm run tasks:fixlinks -- --check` と `node_modules/.bin/prettier --check` でリンクと整形を検証する。

## テスト

- `npm run tasks:fixlinks -- --check`（`tasks` 配下）: 壊れリンク・未解決アンカー 0 件で通過。
- `TASKS_DOCS_DIRS=documents,utils,sincromisor-server node scripts/tasks/fixLinks.mjs --check`: 今回の変更に起因する壊れリンク・アンカー 0 件（既存の無関係な 1 件 `family-memory-and-chat-backends.md` のみ）。
- `README.md` 相対リンク検査: 全リンク実在を確認（`README.md` 87 行、各ガイド 24〜110 行）。
- `npm run check:md`（231 件）: Prettier 整形検査すべて通過。

## ドキュメント同期の要否

本タスク自体がドキュメント刷新とリポジトリ内参照先の同期である。
