# WSL開発環境でNode.jsとnpmの版を導入の早い段階で確認する

## 背景

WSL向けの開発環境導入は、Docker、選択時のGPU設定、Python全サービスの依存同期を終えた段階でNode.jsとnpmの版を検査する。版が違うと、手動での切り替えが必要だと分かるまでに時間がかかる。

## 変更範囲

[WSL向けの導入手順](../../../utils/setup-devenv/README.md)の実行前の準備に必要な版の確認・切り替え方法を載せる。[導入スクリプト](../../../utils/setup-devenv/setup.sh)ではNode.jsとnpmが利用可能になった時点で[既存の版検査](../../../scripts/check-node-version.mjs)を呼ぶ。必要な版はルートの `package.json` の `engines` を使う。

## 完了条件

- [x] 版が一致しない場合、Dockerの導入・GPU設定・Pythonの依存同期に進む前に止まり、切り替える版を利用者が特定できる。
- [x] 版が一致する場合は既存の導入手順に進める。新規のWSL環境でNode.jsとnpmを用意する順序が手順書から読み取れる。

## 確認方法

[既存の導入手順テスト](../../../utils/setup-devenv/test.sh)の外部コマンドの代役を利用し、版不一致で後続の導入が呼ばれず、一致時は後続へ進むことを確認する。リポジトリルートで `bash -n utils/setup-devenv/setup.sh` と `bash utils/setup-devenv/test.sh` を実行する。

## 確認結果

bash構文検査、ShellCheck、導入手順テストが成功した。版検査を失敗させると後続は呼ばれず、成功時だけOS依存・GPU・プロジェクト依存の順に進んだ。
