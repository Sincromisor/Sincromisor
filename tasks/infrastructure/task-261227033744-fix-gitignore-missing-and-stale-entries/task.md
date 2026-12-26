# モデル保存先とWSL2付随ファイルのgitignore漏れおよび廃止行を整理する

## 背景 / 目的

公式の導入手順や開発環境で生成されるファイルが [.gitignore](../../../.gitignore) から漏れており、日常の `git status` を汚染し誤コミットのリスクになっている（根拠: 再現済みのワークツリー汚染および安全性）。

- [compose/speech-translator.yml](../../../compose/speech-translator.yml) および [documents/guides/realtime-translate.md](../../../documents/guides/realtime-translate.md) では翻訳モデルを `volumes/translator-models/` へ配置する手順を定めているが、`.gitignore` には `volumes/llama-models` や `volumes/mecari/` がある一方で `volumes/translator-models` が未登録であり、数 GiB のモデルファイル一式が未追跡として露出する。
- WSL2 開発環境（[utils/setup-devenv/README.md](../../../utils/setup-devenv/README.md)）で Windows 側からファイルを持ち込んだ際に生成される NTFS 代替データストリーム（`*:Zone.Identifier`）が `.gitignore` に未登録であり、`git status` に未追跡ファイルとして残る。
- `.gitignore` 内に既に廃止されたスキルディレクトリ（`.agents/skills/review-task/`、`.agents/skills/next-task/`）の例外記述が残存している。

## 完了条件（受け入れ条件）

- [x] [.gitignore](../../../.gitignore) に `volumes/translator-models/`（既存の `volumes/*` 書式に合わせる）が追加され、配置済みモデル一式が `git status` に表示されない。
- [x] [.gitignore](../../../.gitignore) に `*:Zone.Identifier` が追加され、WSL2 環境の付随ファイルが `git status` に表示されない。
- [x] [.gitignore](../../../.gitignore) から存在しない廃止済みスキル（`review-task`、`next-task`）の残骸行が削除され、現行の追跡対象ファイルに影響がない。
- [x] `git check-ignore -v` で対象パターンが期待どおり無視されること、かつ既存の追跡対象ファイル（`.agents/skills/new-task/`、`.agents/skills/run-task/`、`.agents/skills/playwright-cli/`、`volumes/README.md` 等）の扱いが変わらないことを確認している。

## 設計判断

- `volumes/` 配下のデータディレクトリは他サービス（`volumes/llama-models`、`volumes/mecari/`、`volumes/proper-noun-dictionaries/`）と同様に個別ディレクトリ指定で無視し、[volumes/README.md](../../../volumes/README.md) の追跡を維持する。
- `.agents/skills/` のホワイトリスト記述は現行で実在するスキル（`new-task`、`run-task`、`playwright-cli`）と一致させ、今後のスキル生成（`npm run gen:codex:check`）を阻害しない。

## スコープ境界

- **対象**:
    - [.gitignore](../../../.gitignore)
- **非対象**:
    - [compose/speech-translator.yml](../../../compose/speech-translator.yml) やモデル保存先のパス変更
    - 既にワークツリーに存在する未追跡ファイル自体の削除

## 実装方針

- `.gitignore` の `volumes/` セクションへ `volumes/translator-models/` を追加する（他 `volumes/` 配下設定の漏れがないか `compose/*.yml` のボリューム定義も軽く照合する）。
- OS 付随ファイル欄（`.DS_Store` 付近）へ `*:Zone.Identifier` を追加する。
- `.agents/skills/` のセクションから廃止済みの `review-task` / `next-task` 行を削除する。

## テスト

リポジトリルートで次を実行する。

```sh
git check-ignore -v volumes/translator-models/config.json "documents/images/example.png:Zone.Identifier"
git status --short
npm run gen:codex:check
```

- `volumes/README.md` および `.agents/skills/{new-task,run-task,playwright-cli}/SKILL.md` が無視されないことも `git check-ignore`（非該当 = 終了コード 1）で確認する。

## ドキュメント同期の要否

- 不要（公開契約・利用者手順を変更せず、既存の公式保存先仕様へ `.gitignore` を追従させる修正のため）。

## 実装・確認結果

- `.gitignore` に `volumes/translator-models/` と `*:Zone.Identifier` を追加し、廃止済みの `review-task` と `next-task` の例外4行を削除した。
- `compose/*.yml` の `volumes/` マウント定義を照合し、翻訳モデル以外に除外漏れがないことを確認した。
- `git check-ignore -v volumes/translator-models/config.json "documents/images/example.png:Zone.Identifier"` は終了コード 0 で、それぞれ追加した除外パターンに一致した。
- `volumes/README.md` と `.agents/skills/{new-task,run-task,playwright-cli}/SKILL.md` は個別の `git check-ignore` と `git check-ignore --no-index` がすべて終了コード 1 を返し、追跡対象への影響がないことを確認した。
- `git status --short` に `volumes/translator-models/` と `documents/images/sincromisor-example.png:Zone.Identifier` が表示されなくなり、実ファイルが残っていることを確認した。
- `npm run gen:codex:check` は成功し、生成対象6件が最新であることを確認した。
- `npm run check:md` は成功し、対象201件が Prettier の整形規則に適合した。
