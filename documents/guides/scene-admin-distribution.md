# 管理者が背景を全利用者へ配布する

## 目的と前提

利用者が作成した背景パッケージ（ZIP）をサーバー側へ展開し、全利用者の「シーン」一覧へ既定候補として追加する手順である。背景パッケージの作り方自体は [静止画1枚で背景を作って会話画面に追加する](scene-background-image.md) または [窓のある部屋パッケージを作る](scene-room-package.md) を参照する。

## 配置手順

配信中のフロントエンドの `scene-packages/` 配下へ展開済みの素材を配置する。コンテナ環境で継続運用する場合は、ホスト上の管理者ディレクトリを `scene-packages/` へ読み取り専用でマウントする。

- `sincro-frontend`（Caddy）: `/srv/sincromisor-frontend/scene-packages/`
- `sincro-rtc`（同梱フロントエンド）: `--frontend-dir` 直下の `scene-packages/`

例として ID が `garden` の背景を追加する場合は、次の順に配置する。

1. `scene-packages/garden/scene.json` と参照する画像ファイルを配置する。
2. 最後に `scene-packages/catalog.json` の `scenes` 配列へ `"garden"` を追加する。

```json
{ "version": 1, "scenes": ["garden"] }
```

## 運用上の注意

- ディレクトリ名、`catalog.json` の ID、`scene.json` 内の `id` を完全に一致させる。
- 管理者が内容とライセンスを確認した素材だけを配置する。
- 反映にフロントエンドの再ビルドは不要であり、通常ページを再読み込みすると「シーン」欄に `scene.json` の `label` が表示される。
- 取り下げる場合は先に `catalog.json` から ID を除き、その後で素材ディレクトリを削除する。
- パッケージ形式の詳細は [背景シーンパッケージ設計](../design/frontend/scene-packages.md) を参照する。
