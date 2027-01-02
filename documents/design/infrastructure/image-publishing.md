# コンテナイメージの公開

## 要約

リポジトリのルートで `npm run images:build` を実行すると、Git の現在のコミットから全自作イメージをローカルにビルドする。
続けて `npm run images:release` を実行すると、そのイメージを再ビルドせずに `ghcr.io/sincromisor` へ公開する。事前の `docker compose build` や起動用設定の変更は不要である。

- 音声認識は全プロファイルを読み込み、GPU 用の `speech-recognizer-parakeet` と CPU 用の `speech-recognizer-cpu` を両方含める。
- 音声合成は VOICEVOX 用の `voice-synthesizer` と `voicevox` に加え、`voice-synthesizer-irodori` と `voice-synthesizer-chibi` を個別に公開する。配布設定で方式を切り替え、同じ Dockerfile の `irodori` と `chibi` をそれぞれ指定してビルドする。棚卸しでも全方式のタグを保護する。

対象は `linux/amd64`。コミットを一時展開し、`compose.yml`、`examples/compose.env`、`examples/env/` から公開対象を決める。運用中の `.env`、`env/`、未追跡ファイル、辞書、キャッシュは含めない。
VOICEVOXもローカルコンテキスト内のDockerfileを入力とし、固定した公式Engineの取得とローカルパッチ適用はDockerビルド内で行う。
Engineの採用版タグは `dev.sincromisor.voicevox.engine.version`ラベル（実コミットSHAはイメージ内の `/opt/voicevox_engine/ENGINE_REVISION`）に保持し、公開処理が付与する
Sincromisorソースの `org.opencontainers.image.revision`と区別する。
全自作イメージのDockerfileは最終ステージに `org.opencontainers.image.source=https://github.com/Sincromisor/Sincromisor` を設定する。
通常のComposeビルドでもGitHub Packagesとリポジトリを関連付けられるようにし、基底イメージ由来のソースラベルは上書きする。

初期化用の `service-initializer`と `llama-model-initializer`は既存のcurlイメージを使い、専用イメージを配布しない。公開スクリプトはComposeの `build`定義から対象を抽出するため、対象一覧の追加修正は不要である。全プロファイルを選択するため、chat専用のAgentServerも含む。

コンテキストは展開元内のディレクトリに限る。Dockerfileはコンテキストを基準に解決し、省略時はその直下の `Dockerfile`を使う。
AgentServerのようにDockerfileがコンテキスト外でも、同じ展開元内なら許可する。
パスの正規化後・シンボリックリンク解決後に展開元外へ出る入力、想定外の公開先、未対応のビルド項目は操作前に拒否する。

## 初回の認証

Node.js、npm、Git、tar、curl、[設定ツールの go.mod](../../../sincromisor-config/go.mod) に対応する Go、Docker Engine、Compose、Buildx、GitHub CLIを用意する。ビルドと公開は[容量検査と自動回収](../../guides/local-build.md#容量検査と自動回収)と同じローカル環境で行う。
GitHub Packages の操作権限があるアカウントで認証する。月次公開には Docker の認証に加え、対象リポジトリのコミット・タグ・リリースを読み書きできる GitHub CLI（`gh`）の認証（Contents の読み書き権限）が必要である。パッケージの一覧取得や旧パッケージ削除を行う場合は、さらに `read:packages` / `write:packages` / `delete:packages` スコープを付与する。

```sh
gh auth refresh -h github.com -s read:packages,write:packages,delete:packages
```

個人用アクセストークンを使う場合は、classic 形式に `repo`（リリース公開用）と `read:packages`、`write:packages` を付け、旧パッケージを削除する場合は `delete:packages` も付ける。
トークンを安全な方法で `GH_TOKEN`環境変数に設定し、同じアカウントでDockerへログインする。
トークンをコマンド引数、文書、リポジトリ内のファイルへ保存しない。

```sh
gh auth token | docker login ghcr.io --username YOUR_GITHUB_LOGIN --password-stdin
node scripts/publish-images.mjs inventory
```

パッケージ削除には対象の管理権限も必要である。新規パッケージはGitHubのパッケージ設定で公開範囲を `public`にする。
スクリプトは送信後に空のDocker認証設定でマニフェストを取得する。非公開ならこの確認が失敗するため、公開設定を変更して `npm run images:release` を再実行する。
[GitHubの認証と権限](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry)と
[削除の制約](https://docs.github.com/en/packages/learn-github-packages/deleting-and-restoring-a-package)を参照する（2026-09-07確認）。

## 設定ツールの同時公開

`images:build` は同じ `git archive` 展開先の Go モジュール（`sincromisor-config/`）から `CGO_ENABLED=0` で Linux amd64 用の [設定ツール](config-tool.md) をビルドする。成果物は `work/config-releases/<履歴タグ>/` に `sincromisor-config-linux-amd64`、`checksums.txt`、およびコミット・タグ・ハッシュを記録した `source.json` として保持し、別ホストでの再ビルドは行わない。

`images:release` の実行前に、対象コミットを GitHub へ push しておく。送信前にローカル配布物とコミット、既存の Git タグ、同名の添付ファイルを照合し、イメージの公開・匿名確認後にもう一度照合したうえで、同じ履歴タグの GitHub Release を `gh release create --draft --target <コミット>` で作成してバイナリとチェックサムを添付・公開する。内部管理用の `source.json` は添付しない。

イメージと GitHub Release の公開は一括では取り消せない。途中で失敗した場合は履歴タグと配布物を残し、同じコミットで `npm run images:release` を再実行する。既に作成済みの下書きまたは公開済みリリースには不足する資産だけを補い、同名で内容が異なる場合は処理を停止する。両ファイルを匿名取得してローカル版と照合できた時点で公開完了とする。明示タグを指定して再送する場合も、対応するローカル配布物（`work/config-releases/<履歴タグ>/`）が必要である。

## 月次更新

1. 公開するソースとロックファイルの変更を確認してコミットする。未コミットの変更は公開されない。
2. 必要に応じて `node scripts/publish-images.mjs plan` で対象を確認する。
3. 同じ作業ツリーと Docker の接続先で、次の順に実行する。

```sh
npm run images:build
npm run images:release
```

各イメージのビルド前に容量を検査し、`--pull`で基底イメージを確認してビルドキャッシュを再利用する。自動回収の許可はビルド時と日次処理に適用し、公開成功後のローカル履歴保持は `--keep-local` で個別に選ぶ。
`npm ci`と `uv sync --locked`に従うため、これだけで依存パッケージのバージョンは更新されない。
依存更新が必要な月は先に依存宣言とロックを更新する。
自動スケジュール登録は行わず、月次の作業時に実行する。

全イメージのビルドが成功した後、UTC日時とソースコミットを含む履歴タグを全件送信し、その後Composeの `image`が指定するタグを順次更新する。
タグ省略時だけ `latest`とし、Vectorの `0.63.0`やVictoriaLogsの `v1.56.0`もその指定タグへ公開する。固定タグの対象へ追加の `latest`は作らない。
各イメージの履歴タグとCompose指定タグのダイジェスト一致、および指定タグの匿名取得を確認する。GHCR上の履歴タグは自動削除しない。全件の公開・匿名取得確認後、既定で今回のローカル履歴タグと対応する引継ぎファイルを整理する。参照中のイメージは保護し、後日の自動回収で再判定する。保持する場合は `npm run images:release -- --keep-local` を使う。従来の `--prune-local` 指定も受け付ける。公開が完了するまで履歴を保持し、送信失敗時には同じタグから再開できる。公開後の整理だけが失敗した場合は再送せず、容量管理の回収計画を確認する。ローカル全体の棚卸しは `npm run images:audit` で確認する。
公開処理は稼働中のComposeを停止・再作成しない。配布物の公開と導入先への反映は別の操作であり、導入先の管理者が更新を行う場合は次の手順を使う。

## 各ホストへの反映と復旧

ホストごとのリポジトリ配置先で実行する。先に担当プロファイル、利用中の会話、停止可能な時間帯を確認する。
`.env`と`env/`をサンプルで上書きせず、そのホストの設定と公開元コミットに対応するComposeを使う。
ロック更新、ビルド、公開、稼働反映の結果は別々に記録する。
会話確認に必要なAgentServerと接続先LLMも、管理下のCompose構成で起動していることを確認する。
これらの起動確認と、今回公開する自作イメージの更新は区別して記録する。

1. `git rev-parse HEAD`と `docker compose config --services`でソースと対象を確認する。選択したサービスだけを更新対象とし、各ホストの役割を実施記録へ列挙する。
2. 更新前に `docker compose ps -a`を確認する。対象コンテナごとに `docker inspect --format '{{.Image}} {{json .Config.Cmd}}' <コンテナID>`でイメージIDと起動コマンドを保存し、対応する既存履歴タグまたはローカルの復旧用タグを確保する。復旧完了まで旧イメージを削除しない。
3. `docker compose pull --policy always <対象サービス...>`で取得する。ローカルに既存タグがある場合も配布物へ更新するため、ポリシーを明示する。直接転送したローカル専用タグにはこの取得を使わない。取得失敗時は再作成へ進まない。自作イメージは `docker image inspect --format '{{json .RepoDigests}}' <イメージ参照>`を公開時の配布ダイジェストと照合する。異なれば公開途中または別の更新なので停止する。
4. `docker compose up -d --no-build --pull never <対象サービス...>`で反映する。イメージが同一でも起動設定を確実に反映する必要がある対象には `--force-recreate`を加える。依存サービスが起動対象へ加わるため、先に構成を確認する。
5. `docker compose ps -a`と対象サービスのログを確認する。常駐サービスの稼働・死活確認と、一回限りの準備処理の終了コード0を区別する。実コンテナのイメージIDと `Config.Cmd`を再取得し、Python 7サービスの起動コマンドには `--no-sync` が含まれる（`japanese-analyzer` は仮想環境の Python を直接起動する）ことを確認する。
6. 各サービスのConsul登録と死活確認、ブラウザからのRTC接続、発話から認識・応答・音声再生までの主要経路を確認する。確認できない段階があれば、そのホストを確認済みにしない。

失敗時は、対象、時刻、終了コード、必要なログを保存してから復旧する。秘密情報と会話内容を公開ログへ含めない。
ホスト内の一時的なCompose上書きファイルで対象サービスの `image`に保存した復旧用タグを指定し、
現在選択しているComposeファイル一式に復旧用ファイルを最後に重ね、`up -d --no-build --pull never <対象サービス...>`を実行する。
`-f`は `.env`の `COMPOSE_FILE`を置き換えるため、分散用・管理用・既存のイメージ上書きも必要な順序で列挙する。
設定も変更した場合は更新前のComposeと設定へ戻し、同じ死活確認と主要経路を確認する。
復旧で共有のCompose指定タグを書き換えず、保存領域の削除や `down -v`は行わない。

## 保守実施記録

公開タスクには配布物の公開元コミット、履歴タグ、配布ダイジェスト、匿名取得の確認結果を記録する。
導入先ごとの構成・反映・復旧・稼働確認は、その管理者が非公開領域で記録する。
記録の保存先は[成果物の公開範囲](../../../tasks/README.md#公開成果物と非公開検証原本)に従う。
公開成功を導入先の更新成功と読み替えず、未実施の確認を成功と記録しない。

## ビルド結果の引き継ぎと公開の再開

ビルド開始時に前回の記録を無効にし、全件成功したときだけ履歴タグを Git 管理外の `work/container-release-tag` に保存する。
引数なしの公開は記録がない場合や現在のコミットに対応しない場合に停止する。
送信前にはローカルに全対象の履歴タグがあること、各イメージのソースコミットとアーキテクチャが一致することを検証する。
送信途中で失敗した場合は、同じコミットで `npm run images:release` を再実行する。

記録を失った場合も、ビルド完了時に表示された履歴タグと全イメージが手元にあれば、次の例のようにタグを指定できる。

```sh
npm run images:release -- 20260907t010203-0123456789ab
```

ビルドから公開までを一括で行う `node scripts/publish-images.mjs publish` も利用できる。一括実行の再開時は履歴タグを明示する。
GHCRに複数パッケージの一括切替はないため、Compose指定タグの更新途中は新旧が混在し得る。
再開時も同じコミットのCompose指定タグを使う。全件成功するまで導入先の更新を開始しない。

## 廃止パッケージの整理

```sh
node scripts/publish-images.mjs inventory
node scripts/publish-images.mjs delete-retired retired-image
```

`inventory`で名前、公開範囲、所属リポジトリ、現行対象かを確認してから、例の `retired-image`を廃止済みの名前へ置き換えて指定する。
`delete-retired`は指定したパッケージとその全バージョンを削除する。
現行Composeの対象、所属が不明なもの、他リポジトリのものは拒否し、指定した全対象の検証後に削除を始める。
一部の削除だけ成功して停止した場合は、再度一覧を取得し、残っている名前だけで実行する。
公開パッケージのダウンロード数などによりGitHubが削除を拒否する場合は、エラーを記録し個別に対応する。

現行名の古いバージョンを手動整理する場合、タグがないことだけで削除対象にしない。
複数アーキテクチャのマニフェストや証明情報は、タグなしでも現行イメージから参照され得る。
更新前のバージョンIDを記録し、新規公開の成功と参照関係を確認してから対象IDを限定して削除する。

## 確認方法

```sh
node --test scripts/tests/unit/publish-images.test.mjs scripts/tests/unit/config-wrapper.test.mjs scripts/tests/compose/publish-images-compose.test.mjs
node scripts/publish-images.mjs plan
```

外部コマンドの模擬実行でパス解決・逸脱拒否、固定タグを含む削除保護、失敗時の停止、送信前のソース・アーキテクチャ一致、公開順序を確認する。
単体テストは `npm run test:infra`、Compose CLIが必要な構成検査は `npm run test:infra:compose` でも実行できる。
実Composeのコミット済みサンプルを読み取り、全プロファイルのビルド対象と `plan`を照合する。Docker・GitHubへの書込みは模擬し、実設定は表示しない。
実公開時はスクリプトのダイジェスト確認と匿名取得確認を使う。
