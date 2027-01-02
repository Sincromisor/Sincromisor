# 見出しの識別子に含まれる下線をリンク検査で保持する

## 背景 / 目的

軽量チャットの設計文書を検査した際、家族記憶の設計書から認証設計へのリンクが未解決と判定された。見出しの `user_id` が `userid` に変換されるため、正しいアンカーと一致しない。

## 完了条件（受け入れ条件）

- [x] 識別子中の下線を保持し、強調を表す下線は除く。
- [x] タスク、設計文書、マルチモーダル音声認識の移行資料のリンク検査が通る。

## 実装方針と検証

`scripts/tasks/fixLinks.mjs` の見出し変換に限定し、実際の見出しと強調の例を回帰テストに加える。公開仕様やリンク先の文書は変更しない。`npm run test:scripts` と対象の `npm run check:links -- --check` で確認する。

## 確認結果

スクリプトのテスト 137 件、構造検査、変更した 2 ファイルの Biome lint が通過した。既存の空白インデントを維持し、ファイル全体のタブへの再整形は行わなかった。`TASKS_DOCS_DIRS=tasks,documents/design,documents/migration/multimodal-asr npm run check:links -- --check` で未解決のリンクとアンカーは 0 件だった。
