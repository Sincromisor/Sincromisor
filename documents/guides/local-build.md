# ソースを改変してローカルで再ビルドする

## 目的と前提

既定では `ghcr.io/sincromisor` の配布イメージを使うため、通常デプロイにローカルビルドは不要である。ソースコードや Dockerfile を改変して手元でビルド・反映したい場合だけ、この手順を使う。

GHCR への配布用には、リポジトリルートで `npm run re:build-container`、`npm run re:release-container` の順に実行する。起動設定にかかわらず、コミット済みのソースから音声認識・音声合成の全方式を含む自作イメージを作る。認証と再開方法は[コンテナイメージの公開](../design/infrastructure/image-publishing.md)を参照する。

## ビルドと反映

リポジトリルートで `npm run images:storage -- build` を実行してから `docker compose up -d` で反映する。全自作サービスは `pull_policy: missing` のため、ローカルでビルドしたタグは次回の `up -d` で上書き pull されない。

変更したサービスだけ再ビルドする例:

```sh
npm run images:storage -- build sincro-frontend
docker compose up -d sincro-frontend
```

選択プロファイルの自作サービスをすべて再ビルドする例:

```sh
npm run images:storage -- build
docker compose up -d
```

配布イメージへ戻す場合は `npm run images:storage -- pull && docker compose up -d` を実行する。

## ローカルビルド時の前提と注意点

- Docker BuildKit / Buildx が有効な Docker Engine を使用する（各 Dockerfile が `COPY --parents` やキャッシュマウントを使用する）。
- 全サービスの一括ビルドでは C++（Mecari / Bazel）・Node.js・Go・Python（CUDA 含む）をビルドするため、[容量検査](#容量検査と自動回収)を通る空きディスク容量とメモリー（並列ビルド時の負荷に注意）を確保する。メモリーに余裕がない場合は対象サービスを 1 つずつ指定してビルドする。
- ローカルイメージやビルドキャッシュの棚卸しには `npm run images:audit` を利用できる。

## 容量検査と自動回収

Linux 上のローカル Docker Engine、`default` コンテキストと同名の `docker` ドライバー、Buildx（`history ls` と容量指定付きの `prune`）、Node.js、GNU `df` と `flock` を使う。Docker の保存先とイメージストアが同じファイルシステムにある構成を想定する。直接の `docker compose build` や `docker compose pull` も使えるが、実行前の容量検査と排他制御は通らない。

`images:storage` の `build` と `pull` は選択したサービスを順に処理し、各回の前後で Docker 保存先の空きを計測する。空きが20 GiB未満、複数サービス・GPU系など大型の処理では50 GiB未満なら停止する。前回の増加分に20 GiBを加えた値がそれを上回る場合は大きい方を使う。途中で失敗した場合も増加量を保存する。別の Docker 接続先やビルダーは拒否する。

### 自動回収の許可と停止

リポジトリルートで `npm run images:storage -- maintain` を実行し、対象を確認する。`enable` は同じ利用者の同じ Docker Engine で、ビルド・取得時と定期実行時の回収を許可する。**このビルダーを使う他プロジェクトもキャッシュの再生成が必要になる場合がある。** イメージの回収は後述の管理対象に限定する。コンテナ、ボリューム、モデル、レジストリ上のイメージは削除しない。

```sh
npm run images:storage -- enable
npm run images:storage -- maintain --apply
bash scripts/install-docker-maintenance.sh
```

最後のコマンドは任意で、利用者の systemd に毎日午前0時のタイマーを登録する。未実行分は利用者の systemd が次に起動したときに補う。検査用スクリプトを `~/.local/lib/sincromisor-maintenance/` にコピーし、登録時の作業ツリーと Node.js を使う。スクリプトやパスを更新したら再登録する。日次の回収はビルド・公開とのロック競合時や実行中のビルドを検出した場合に見送る。回収失敗や空き目標の未達はサービスの失敗として記録する。結果確認と停止には次のコマンドを使う。

```sh
journalctl --user -u sincromisor-docker-maintenance.service
systemctl --user disable --now sincromisor-docker-maintenance.timer
npm run images:storage -- disable
```

### 回収対象と保持条件

- ビルドキャッシュの目標は共有分を含む50 GiB、保存先の空き目標は80 GiBとする。48時間使っていないキャッシュマウント、7日使っていないキャッシュ、その他の未使用キャッシュの順に必要な場合だけ回収し、各段階で再計測する。Buildx の `--reserved-space` は15 GiBとする。共有層や回収単位の影響があり、これらの値は厳密な容量保証ではない。
- 利用者別の `$XDG_STATE_HOME/sincromisor/<Engine ID>/storage.json`（既定の基点は `~/.local/state`）に許可、増加量、公開状態、タグとIDの変化を記録する。履歴は[公開処理](../design/infrastructure/image-publishing.md)の確認済みIDと一致するものだけを整理する。未完成のビルドは、同一コミットの再試行が公開まで成功した後、7日間の猶予を設ける。
- `ghcr.io/sincromisor/` の現行タグの更新で旧版を検出したら、復旧に必要な期間は保持する。更新後の動作と復旧の要否を確認して `npm run images:storage -- confirm <更新元の完全なイメージID>` を実行する。検出から7日以上経過し、記録した更新先も一致する場合に限り、次回の回収対象に含める。
- 一時検証用は[専用名前空間と必須ラベル](../rules/docker-compose.md#作成物の追跡と保持)が一致し、対応するタスクが終了しているものに限る。現行の Compose、Dockerfile、稼働・停止コンテナからの参照、別タグ、所有者不明のイメージは自動回収から除く。参照数や設定を取得できない場合は削除を中止する。
