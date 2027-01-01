# コンテナイメージの公開

## 要約

音声合成サービスは既定の `voice-synthesizer` に加え、`voice-synthesizer-irodori` と `voice-synthesizer-chibi` を個別に公開する。配布設定で方式を切り替えて対象を列挙し、同じ Dockerfile の `irodori` と `chibi` をそれぞれ指定してビルドする。棚卸しでも全方式のタグを保護する。

月1回および起動障害修正の公開時に、リポジトリのルートから `node scripts/publish-images.mjs publish`を実行する。
スクリプトはGitの現在のコミットを一時展開し、Composeの自作イメージを `ghcr.io/sincromisor`へ公開する。
対象は `linux/amd64`。公開元は `compose.yml`、`examples/compose.env`、および `examples/env/` で決まり、運用中の `.env`、`env/`、未追跡ファイル、辞書、キャッシュは含めない。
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

Node.js、Git、tar、Docker Engine、Compose、Buildx、GitHub CLIを用意する。
GitHub Packagesの操作権限があるアカウントで認証する。月次公開はDockerの認証だけを使う。
一覧取得・旧パッケージ削除には別途 `gh`の認証が必要である。

```sh
gh auth refresh -h github.com -s read:packages,write:packages,delete:packages
```

個人用アクセストークンを使う場合はclassic形式に `read:packages`、`write:packages`、削除する場合は `delete:packages`を付ける。
トークンを安全な方法で `GH_TOKEN`環境変数に設定し、同じアカウントでDockerへログインする。
トークンをコマンド引数、文書、リポジトリ内のファイルへ保存しない。

```sh
gh auth token | docker login ghcr.io --username YOUR_GITHUB_LOGIN --password-stdin
node scripts/publish-images.mjs inventory
```

パッケージ削除には対象の管理権限も必要である。新規パッケージはGitHubのパッケージ設定で公開範囲を `public`にする。
スクリプトは送信後に空のDocker認証設定でマニフェストを取得する。非公開ならこの確認が失敗するため、公開設定を変更して `push`を再実行する。
[GitHubの認証と権限](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry)と
[削除の制約](https://docs.github.com/en/packages/learn-github-packages/deleting-and-restoring-a-package)を参照する（2026-09-07確認）。

## 月次更新

1. 公開するソースとロックファイルの変更を確認してコミットする。未コミットの変更は公開されない。
2. 対象を確認して公開する。

```sh
node scripts/publish-images.mjs plan
node scripts/publish-images.mjs publish --prune-local
```

`--pull`で基底イメージを確認し、ビルドキャッシュを再利用する。
`npm ci`と `uv sync --locked`に従うため、これだけで依存パッケージのバージョンは更新されない。
依存更新が必要な月は先に依存宣言とロックを更新する。
自動スケジュール登録は行わず、月次の作業時に実行する。

全イメージのビルドが成功した後、UTC日時とソースコミットを含む履歴タグを全件送信し、その後Composeの `image`が指定するタグを順次更新する。
タグ省略時だけ `latest`とし、Vectorの `0.63.0`やVictoriaLogsの `v1.56.0`もその指定タグへ公開する。固定タグの対象へ追加の `latest`は作らない。
各イメージの履歴タグとCompose指定タグのダイジェスト一致、および指定タグの匿名取得を確認する。GHCR上の履歴タグは自動削除しない。ローカルの履歴タグは `--prune-local` を指定した場合だけ全件の公開・匿名取得確認後に削除し、不要イメージの累積を防ぐ。ローカル全体の棚卸しは `npm run images:audit` で確認する。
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

## ビルドと送信を分ける・途中失敗から再開する

```sh
node scripts/publish-images.mjs build
# 表示された履歴タグを指定する。以下は形式の例。
node scripts/publish-images.mjs push 20260907t010203-0123456789ab
```

`push`はローカルに全対象の履歴タグがあること、ソースコミットとアーキテクチャの一致を検証してから送信する。
送信途中で失敗した場合も、同じコミットをチェックアウトした状態で同じ `push`を再実行する。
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
node --test scripts/tests/publish-images.test.mjs scripts/tests/publish-images-compose.test.mjs
node scripts/publish-images.mjs plan
```

外部コマンドの模擬実行でパス解決・逸脱拒否、固定タグを含む削除保護、失敗時の停止、送信前のソース・アーキテクチャ一致、公開順序を確認する。
単体テストは `npm run infra:test`、Compose CLIが必要な構成検査は `npm run infra:test:compose` でも実行できる。
実Composeのコミット済みサンプルを読み取り、全プロファイルのビルド対象と `plan`を照合する。Docker・GitHubへの書込みは模擬し、実設定は表示しない。
実公開時はスクリプトのダイジェスト確認と匿名取得確認を使う。
