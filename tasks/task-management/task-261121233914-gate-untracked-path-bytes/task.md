# 日本語名の未追跡ファイルの編集を検査キャッシュに反映する

## 背景

Gitが日本語名を引用表示する設定では、未追跡の `日本語.md` の本文を書き換えても `untrackedContentHash` が同じ値を返す。検査処理が `git ls-files` の表示用文字列をそのまま開こうとし、読み取り失敗を毎回同じ値として扱うため、編集前の合格結果が再利用され得る。

## 変更範囲

[検査キャッシュの計算](../../../scripts/gate/gate.mjs)で未追跡パスを `git ls-files --others --exclude-standard -z` から取得する。NULで区切ったパスの空白や改行を取り除かず、その名前で内容を読む。既存の並べ替え、無視対象の除外、実際に読み取れないファイルの扱いを保つ。

## 完了条件と確認方法

- [x] [未追跡ファイルの回帰テスト](../../../scripts/gate/__tests__/untrackedContentHash.test.mjs)の一時Gitリポジトリで `core.quotePath=true` とし、未追跡の `日本語.md` の本文だけを変えるとハッシュも変わることを確認する。同じ内容を続けて読む場合は同じ値になる。
- [x] リポジトリルートで `bun test scripts/gate/__tests__/untrackedContentHash.test.mjs` を実行し、追加・削除・無視対象・列挙順の既存ケースと併せて確認する。

## 確認結果

Bunの対象テスト11件が成功した。core.quotePath=trueで日本語名および空白・改行を含む名前の内容変更を検出し、同じ内容ではハッシュが安定した。Biomeのlintにエラーはなく、既存ファイルのインデントは維持した。
