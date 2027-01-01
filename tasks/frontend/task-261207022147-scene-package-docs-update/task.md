# 整理後のシーン定義に合わせて設計文書と作成ガイドを更新する

## 背景 / 目的

先行タスク `task-261207022141-scene-package-format-redesign` で刷新した `scene.json` の形式（`version: 1` 統一、画像参照の省略記法、`months` / `sunlight` / `rain` / `snow` の柔軟化、区間指定の `timeline`、明るさ・室内灯の相対補正、環境計算と画像描画の分離）に合わせて、設計仕様書と利用者向け作成ガイドを同期する。

## 完了条件（受け入れ条件）

- [x] [documents/design/frontend/scene-packages.md](../../../documents/design/frontend/scene-packages.md) が刷新後の `version: 1` 仕様（`months`・`sunlight`・`rain` / `snow`・区間指定 `timeline`・相対補正・環境計算と画像描画の分離）と一致している。
- [x] [documents/guides/scene-packages.md](../../../documents/guides/scene-background-image.md) が最小2枚からの窓辺作成、月別景色・日差し・降水・軽量版の段階的追加、区間指定の朝夕表現と相対補正の説明へ更新されている。
- [x] [documents/design/frontend/character/overview.md](../../../documents/design/frontend/character/overview.md) など関連文書の参照・記述に矛盾がないことを確認する。
- [x] Prettier による Markdown 整形検査と `npm run tasks:fixlinks -- --check` が通る。

## 設計判断

- [documents/guides/scene-packages.md](../../../documents/guides/scene-background-image.md) の丁寧な手順構成とトラブルシューティング表を活かしつつ、旧来の「まず4枚・12回重複・`version: 2`」の記述を新仕様に合わせて簡潔化する。
- [documents/design/frontend/scene-packages.md](../../../documents/design/frontend/scene-packages.md) に、将来の Three.js シェーダー等でも同じ環境解決層を利用する責務境界を簡潔に記載する。

## スコープ境界

- 本タスクで行うこと: 上記の設計文書・作成ガイド・関連参照の更新と Markdown 検査。
- 本タスクで行わないこと: アプリケーションコードの変更。

## 実装方針

- [documents/design/frontend/scene-packages.md](../../../documents/design/frontend/scene-packages.md) の窓辺仕様・バージョン節を新形式へ書き換える。
- [documents/guides/scene-packages.md](../../../documents/guides/scene-background-image.md) の「窓のある部屋を作る」およびトラブルシューティングを新形式へ更新する。
- 関連文書から旧形式（`version: 2`, `low`/`middle`/`high`, `at` 分数指定など）への残存参照がないか `rg` で確認する。

## テスト

- Prettier 検査（`documents/design/frontend/scene-packages.md`, `documents/guides/scene-packages.md`）: PASS
- Markdown リンク検査（`npm run tasks:fixlinks -- --check`）: PASS（壊れリンク・未解決アンカー 0 件）
- `documents/` 配下の旧形式参照確認（`rg`）: 残存なし、`overview.md` との矛盾なし

## ドキュメント同期の要否

本タスク自体がドキュメント同期タスクである。
