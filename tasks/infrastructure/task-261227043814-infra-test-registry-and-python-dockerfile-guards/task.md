# scripts/testsの登録漏れ検出とPython全7サービスDockerfile検査を拡充する

## 背景 / 目的

直前のインフラテスト入口整理と Python 系 Dockerfile 統一の過程で、次の 3 点の回帰漏れリスクと記述重複が残っていることを確認した（根拠: ユーザー要求および既存検査の網羅不足）。

- `scripts/tests/*.test.mjs` は [package.json](../../../package.json) の `infra:test`・`infra:test:compose`・`infra:test:integration` に明示リストで振り分けられたが、将来新しいテストファイルを追加した際にどの入口にも登録されない（あるいは削除後もリストに残る）不整合を機械検出する検査がない。
- [scripts/tests/docker-images-audit.test.mjs](../../../scripts/tests/docker-images-audit.test.mjs) の uv キャッシュマウント・最適化構造検査は旧 5 サービスのみを対象としており、`japanese-analyzer` と `speech-translator` が対象外のまま残っている。
- [Docker/speech-recognizer-nemo/Dockerfile](../../../Docker/speech-recognizer-nemo/Dockerfile)、[Docker/text-processor/Dockerfile](../../../Docker/text-processor/Dockerfile)、[Docker/voice-synthesizer/Dockerfile](../../../Docker/voice-synthesizer/Dockerfile) に連続する重複 `USER ${SINCRO_USER_ID}` 行が残っている。

## 完了条件（受け入れ条件）

- [x] `scripts/tests/*.test.mjs` の全ファイルが [package.json](../../../package.json) の `infra:test`・`infra:test:compose`・`infra:test:integration` のいずれか 1 つだけに過不足なく登録されており、実在しないパスや重複登録を拒否する単体テストが `npm run infra:test` で実行される。
- [x] [scripts/tests/docker-images-audit.test.mjs](../../../scripts/tests/docker-images-audit.test.mjs) の uv キャッシュマウント・最適化構造検査が Python 全 7 サービス（`japanese-analyzer`・`speech-translator` を含む）を対象にしている。
- [x] `Docker/speech-recognizer-nemo/Dockerfile`、`Docker/text-processor/Dockerfile`、`Docker/voice-synthesizer/Dockerfile` の連続する重複 `USER ${SINCRO_USER_ID}` 行が除去されている。
- [x] `npm run infra:test`、`npm run infra:test:compose`、`npm run tasks:test`、`npm run check:md` がすべて成功する。

## 設計判断

- `scripts/tests/` 登録整合性テストは Docker デーモン不要で高速に実行できるため、`scripts/tests/docker-images-audit.test.mjs`（または `scripts/tests/` 配下の既存単体テストファイル）へ追加し、`npm run infra:test` で常に検証する。
- `japanese-analyzer` は `sincro-uv-cpu`、`speech-translator` は `sincro-uv-translator` のキャッシュ ID と `COPY --link --from=builder` マルチステージ構造を検査対象へ加える。

## スコープ境界

- **対象**:
    - `scripts/tests/docker-images-audit.test.mjs`
    - `Docker/speech-recognizer-nemo/Dockerfile`
    - `Docker/text-processor/Dockerfile`
    - `Docker/voice-synthesizer/Dockerfile`
- **非対象**:
    - `package.json` の既存テスト分類の変更や新規テストファイルの追加
    - 各サービスの依存関係やビルド手順の変更

## 実装方針

- 3 本の Dockerfile から `COPY --from=ghcr.io/astral-sh/uv:...` 直後の重複 `USER ${SINCRO_USER_ID}` 行を削除する（直前に同じ `USER ${SINCRO_USER_ID}` がある箇所のみ）。
- `scripts/tests/docker-images-audit.test.mjs` の 5 サービス向け構造検査を 7 サービスへ拡張し、`scripts/tests/*.test.mjs` と `package.json` の `infra:test*` 3 入口の 1 対 1 整合を検証するテストケースを追加する。

## テスト

リポジトリルートで次を実行する。

```sh
npm run infra:test
npm run infra:test:compose
npm run tasks:test
npm run check:md
```

## ドキュメント同期の要否

- 不要（公開契約・実行コマンド・手順を変更せず、既存テストの網羅範囲拡張と Dockerfile の重複行除去のみのため）。

## 実装・確認結果

- 登録済みパスと実在するテストファイルの一覧を重複を保持したまま比較し、未登録・重複登録・実在しないパスを検出する検査を追加した。
- `japanese-analyzer` と `speech-translator` の uv キャッシュ設定、および後者のマルチステージコピーを検査対象に追加した。
- 対象の Dockerfile 3 本から重複した `USER` 指定を削除した。
- `npm run infra:test`: 20 件成功。
- `npm run infra:test:compose`: 16 件成功。
- `npm run tasks:test`: 132 件成功。
- `npm run check:md`: 成功。
- `npm run tasks:check:structure`: 成功。
- コメント点検: PASS。
