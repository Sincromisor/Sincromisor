# 既定VRMモデルを再ビルド不要で差し替えられるようにする

## 背景 / 目的

現在、既定のキャラクターモデル（`/characters/default.vrm`）はビルド時に `sincro-frontend` と `sincro-rtc` のコンテナイメージ内へ焼き込まれている。配布イメージ（`ghcr.io`）を既定で使う構成では、ユーザーがサーバーの既定 VRM を差し替えたいだけのためにフロントエンドと Go イメージを再ビルドする必要が生じ、導入・運用の負担が大きい。

ホスト側の `volumes/characters/default.vrm` へ配置するだけで、イメージを再ビルドせずに既定 VRM モデルを差し替えられるようにする。未配置時は従来どおりイメージ同梱の `default.vrm` を配信し、初回デプロイの挙動を壊さない。

## 完了条件（受け入れ条件）

- [x] ホスト側 `volumes/characters/` が追跡済み空ディレクトリ（`.gitkeep`、`*.vrm` は `.gitignore` 対象）として用意され、`compose/frontend.yml` と `compose/sincro-rtc.yml` へ読み取り専用（`/opt/sincromisor/custom-characters:ro`）でマウントされている。
- [x] `configs/Caddyfile` は `/characters/default.vrm` 要求時に `/opt/sincromisor/custom-characters/default.vrm` が存在すればそちらを配信し、存在しなければ同梱の `/srv/sincromisor-frontend/characters/default.vrm` を配信する。
- [x] `sincro-rtc`（`rtc` プロファイル・同梱フロントエンド配信時）に任意フラグ `--custom-characters-dir`（Compose 既定 `/opt/sincromisor/custom-characters`）を追加し、`/characters/default.vrm` 要求時にカスタムディレクトリ内の通常ファイル `default.vrm` が存在すれば優先配信し、未存在時は `--frontend-dir` 配下の同梱 `default.vrm` へフォールバックする（シンボリックリンク逸脱やディレクトリ指定を拒否する）。
- [x] `sincro-rtc` の Go テストで、カスタム `default.vrm` あり／なし／不正ファイルの各ケースを検証し通過する。
- [x] `volumes/README.md`、`documents/design/infrastructure/storage.md`、`documents/design/infrastructure/compose.md`、`scripts/tests/` が同期されている。

## 設計判断

- **配置先**: 他のホスト配置資産（`volumes/proper-noun-dictionaries/`、`volumes/llama-models/`）と揃え、`volumes/characters/default.vrm` を既定の配置先とする。
- **既定の非破壊性**: ディレクトリが空でも正常動作し、既存の `characters/` 配下（同梱 `default.vrm` や `aoi-1.0.7.vrm` 等）をマウントで上書きしない専用マウント先（`/opt/sincromisor/custom-characters`）を使う。
- **配信対象の範囲**: 上書き対象は `/characters/default.vrm` に限定し、予期しない任意ファイル配信やパストラバーサルを防ぐ。

## スコープ境界

- **対象**: `volumes/characters/.gitkeep`、`.gitignore`、`compose/frontend.yml`、`compose/sincro-rtc.yml`、`configs/Caddyfile`、`sincromisor-server/sincro-rtc/`（CLI フラグ・HTTP 配信ハンドラー・テスト）、`volumes/README.md`、`documents/design/infrastructure/storage.md`、`documents/design/infrastructure/compose.md`、`scripts/tests/`。
- **対象外**: 利用者向け `custom-vrm.md` と `README.md` の更新（後続の文書タスクで反映）、ブラウザー側キャッシュ（IndexedDB/Cache API）の仕様変更。

## 実装方針

1. `volumes/characters/.gitkeep` を追加し、`.gitignore` に `volumes/characters/*` と `!/volumes/characters/.gitkeep` を設定する。
2. `compose/frontend.yml` と `compose/sincro-rtc.yml` に `../volumes/characters:/opt/sincromisor/custom-characters:ro` を追加し、`sincro-rtc` の引数へ `--custom-characters-dir /opt/sincromisor/custom-characters` を渡す。
3. `configs/Caddyfile` に `/characters/default.vrm` の条件付きファイル配信を追加する。
4. `sincromisor-server/sincro-rtc/internal/config/` と `internal/signaling/http.go` に `--custom-characters-dir` 対応と安全な `default.vrm` 優先配信ハンドラーを実装し、Go 単体テストを追加する。
5. 関連する Compose テストと設計文書を同期する。

## テスト

- `go test -v ./internal/staticvrm/... ./internal/config/...`: 全テスト通過（未配置フォールバック、カスタム `default.vrm` 優先配信＋`Cache-Control: no-cache`、HEAD 要求、ディレクトリ／外部シンボリックリンク逸脱拒否、`--custom-characters-dir` 引数検証）。
- `gofmt`: 変更した Go ファイルを整形済み。
- `npm run tasks:check:structure`: `backend-structure: strict=5, warnings=0, failures=0` で通過。
- Compose YAML 検査・Prettier 検査（`volumes/README.md`、`storage.md`、`compose.md`）: 通過。
- コメント点検: PASS（新設 `internal/staticvrm/handler.go` と変更箇所の日本語コメントを確認済み）。
- `npm run infra:test:compose`: 21 件すべて通過（`sincro-frontend` / `sincro-rtc` の `/opt/sincromisor/custom-characters:ro` マウントおよび `--custom-characters-dir` 引数展開を確認）。
- 未実行: `go test ./internal/signaling/...`（サンドボックス内では外部 Go モジュールキャッシュへの書込み不可）および実 Caddy コンテナでの疎通確認。Linux / Docker 環境での確認を残リスクとする。

## ドキュメント同期の要否

要。ホスト側の新規保存領域と `sincro-rtc` フラグ・Compose マウントが追加されるため、`volumes/README.md`、`documents/design/infrastructure/storage.md`、`documents/design/infrastructure/compose.md` を同期する。利用者向けガイド（`custom-vrm.md`）と `README.md` は後続の文書タスクで更新する。
