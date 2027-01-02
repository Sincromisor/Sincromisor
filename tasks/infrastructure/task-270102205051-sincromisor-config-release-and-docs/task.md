# sincromisor-configの配布ラッパーとghリリース統合・関連文書を整備する

## 背景 / 目的

Go 製シングルバイナリとして実装した `sincromisor-config` を、Go ツールチェーンを持たない導入先サーバー（VPS や分散子ノード）でも 1 コマンドで迷わず実行できるようにする。

また、コンテナイメージと設定ツールの対応バージョンにズレが生じないよう、既存の月次公開フロー（[scripts/publish-images.mjs](../../../scripts/publish-images.mjs) の `npm run images:build` / `npm run images:release`）に `sincromisor-config` のローカルビルドと `gh` による GitHub Releases 公開を統合し、利用者向け・開発者向け文書を同期する。

## 完了条件（受け入れ条件）

- [x] `scripts/sincromisor-config`（POSIX `sh` ラッパー、`curl` と `sha256sum` のみで動作）を追加し、以下を満たす。
    - キャッシュ済みバイナリ（`.cache/sincromisor-config/`、`.gitignore` 対象）があれば即実行する。
    - 未取得時は GitHub Releases から対象アーキテクチャのバイナリと `checksums.txt` を取得し、SHA-256 検証を通過した場合だけ実行する（環境変数によるバージョン固定・更新強制にも対応）。
    - ローカル開発・未リリース変更の検証向けに、ローカルの `go` でビルド実行する切替（`--local` または環境変数）を備える。
- [x] [scripts/publish-images.mjs](../../../scripts/publish-images.mjs)（または同スクリプトから呼ぶ補助モジュール）を拡張し、既存の `npm run images:build` / `npm run images:release` でコンテナイメージと同じコミット（`git archive` 展開元）および同じ履歴タグから以下を実行する。
    - `build`: `sincromisor-config` を静的バイナリ（`CGO_ENABLED=0`、`linux/amd64`、必要に応じて `linux/arm64`）としてローカルビルドし、`checksums.txt` とともに `work/` 配下へ引き継ぎ保存する。
    - `release`: GHCR へのイメージ公開とあわせて、`gh release create` で同一タグの GitHub Release を作成しバイナリと `checksums.txt` を添付する。公開後に匿名取得を検証し、失敗時の再実行でも安全に再開できる。
- [x] `scripts/tests/unit/` にリリース統合（模擬コマンドによるビルド・`gh release` 呼び出し・検証・再実行保護）およびラッパーの SHA-256 検証・引数引き渡しテストを追加し、`npm run test:infra` が通過する。
- [x] 以下の文書を同期し、設計索引から辿れるようにする。
    - `documents/design/infrastructure/config-tool.md`（ツール構成・マニフェスト仕様・診断範囲・配布方式）および [documents/design/index.md](../../../documents/design/index.md) への追記
    - [documents/design/infrastructure/image-publishing.md](../../../documents/design/infrastructure/image-publishing.md)（イメージと同時公開するバイナリビルド・`gh release` 手順・必要な `gh` 権限）
    - [README.md](../../../README.md)、[documents/design/infrastructure/compose.md](../../../documents/design/infrastructure/compose.md)、[documents/guides/distributed-deployment.md](../../../documents/guides/distributed-deployment.md)（`./scripts/sincromisor-config` を使った初回構築・親ノード作成・子ノード参加・診断手順）

## 設計判断

- GitHub Actions による別系統リリースは設けず、既存の `npm run images:build` / `npm run images:release`（ローカルビルド＋`gh` 公開）へ相乗りすることで、公開手順を増やさずコンテナイメージと設定ツールのコミット一致を保証する。
- ルート直下には `sincromisor-config/` ディレクトリがあるため、実行入口は衝突を避けて `scripts/sincromisor-config` とする。
- バイナリ取得時は `checksums.txt` による SHA-256 照合を必須とし、破損や不一致時は実行せず終了する。

## スコープ境界

- **本タスクで扱う範囲**:
    - `scripts/sincromisor-config`、`.gitignore`（`.cache/sincromisor-config/` 等）
    - `scripts/publish-images.mjs`（および分割した補助モジュール）、`scripts/tests/unit/` のテスト
    - 関連設計文書・ガイド・`README.md`・設計索引の同期
- **今回は行わないこと**:
    - Windows / macOS 向けネイティブバイナリの配布（サーバー動作要件の Linux を対象とする）
    - 実際の GitHub Releases への本番公開実行（単体テストと `plan` / ローカルビルド確認までを本タスクの完了条件とする）

## テスト

リポジトリルートで以下を実行する。

```sh
npm run test:infra
node scripts/publish-images.mjs plan
npm run check:md
npm run check:links -- --check
```

あわせて、`scripts/sincromisor-config --local --help`（およびローカル模擬リリースサーバーまたはローカルキャッシュ経由の実行）でラッパーの起動・引数転送・チェックサム検証を確認する。

## ドキュメント同期の要否

要。本タスク自体が設計文書・公開手順・利用者向けガイドの同期を含む。

## 確認結果

インフラ単体テスト37件、Compose テスト39件、公開計画、Markdown・リンク・構造検査と全体ゲートが通過した。コミットの展開先から Linux amd64 の静的バイナリを作り、SHA-256 と起動を確認した。`--local` と模擬配布で引数転送・キャッシュ保持・不一致拒否・中断後の再開を検証した。独立評価を受けて GitHub 側の照合をイメージ送信前にも追加し再評価に合格した。イメージの実ビルドや本番公開は実施していない。
