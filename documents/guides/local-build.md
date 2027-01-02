# ソースを改変してローカルで再ビルドする

## ビルドの選び方

通常の起動には `ghcr.io/sincromisor` の配布イメージを使える。自作イメージをビルドするときはリポジトリのルートで目的に応じて次のコマンドを使う。

| 目的                   | コマンド                                        | ソースと出力先                                                                        |
| ---------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------- |
| 全件ビルド             | `npm run images:build`                          | 現在のコミットから全方式を作成し、ローカルの履歴タグに保存する                        |
| 指定サービスの動作確認 | `npm run images:build:local -- <サービス名...>` | 未コミットの変更を含む作業ツリーから指定分だけを作成し、Composeの起動用タグを更新する |

全件ビルドは起動設定にかかわらず、音声認識・音声合成の全方式を含む。起動用タグは変わらず、外部への送信も行わない。GHCRに公開するときだけ、続けて `npm run images:release` を実行する。詳細は[コンテナイメージの公開](../design/infrastructure/image-publishing.md)を参照する。

## 指定サービスのビルドと反映

`images:build:local`（`images:storage -- build` のショートカット）にはサービス名を1つ以上指定する。省略すると処理を開始せず、全件ビルドのコマンドを案内する。たとえばフロントエンドだけを変更した場合は次のように反映する。

```sh
npm run images:build:local -- sincro-frontend
docker compose up -d sincro-frontend
```

配布イメージへ戻す場合は `npm run images:storage -- pull && docker compose up -d` を実行する。`pull` ではサービス名を省略すると、現在の起動構成に含まれるイメージを取得する。

## ローカルビルド時の前提と注意点

- Docker BuildKit / Buildx が有効な Docker Engine を使用する（各 Dockerfile が `COPY --parents` やキャッシュマウントを使用する）。
- 全件ビルドでは C++（Mecari / Bazel）・Node.js・Go・Python（CUDA 含む）をビルドするため、[容量検査](#容量検査と自動回収)を通る空きディスク容量とメモリーを確保する。
- ローカルイメージやビルドキャッシュの棚卸しには `npm run images:audit` を利用できる。

## 容量検査と自動回収

Linux 上のローカル Docker Engine、`default` コンテキストと同名の `docker` ドライバー、Buildx（`history ls` と容量指定付きの `prune`）、Node.js、GNU `df` と `flock` を使う。Docker の保存先とイメージストアが同じファイルシステムにある構成を想定する。直接の `docker compose build` や `docker compose pull` も使えるが、実行前の容量検査と排他制御は通らない。

`images:build` と `images:build:local` / `images:storage -- pull` は対象を順に処理し、各回の前後で Docker 保存先の空きを計測する。空きが20 GiB未満、全件ビルドや複数サービス・GPU系など大型の処理では50 GiB未満なら停止する。前回の増加分に20 GiBを加えた値がそれを上回る場合は大きい方を使う。途中で失敗した場合も増加量を保存する。別の Docker 接続先やビルダーは拒否する。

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
