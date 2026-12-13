# 日本語解析の配置比較を再現する手順

## 目的と前提

[結果と測定範囲](../task.md)の再現用。リポジトリルートで、Linux、Docker Compose、GPU付きの標準 `full,chat` 構成とそのイメージ、Python 3.14 を使う。ホストの `/proc` でコンテナ内のプロセスを読めることが必要。操作前に[Docker管理規則](../../../../documents/rules/docker-compose.md)に沿ってビルダー・ディスク・イメージ・保存領域を確認する。通常運用中のプロジェクトとは別に実行し、指定のプロジェクト名・タグ・ポート・サブネットが未使用であることを確認する。既存のモデルと音声認識用キャッシュは配布設定と同じバインド先を使う。

[ワーカーとモデルの準備手順](../../../../documents/design/backend/services/japanese-analyzer-mecari.md#取得ビルド単体実行手順)に従い `work.agents/mecari-build` と `work.agents/mecari-models` を用意する。測定は先行試験のワーカーのSHA-256を固定している。再ビルドで異なる値になった場合はソース・ツールチェーンと出力の同等性を確認してから照合値を見直す。

## 比較と障害試験

[ポート設定](isolate.yml)は専用のVOICEVOXだけをループバックへ公開する。18081番は独立サービス試験中だけ使用する。すべての常駐サービスの起動と死活確認を待ち、試験以外の合成を流さない。

```sh
umask 077
task=tasks/backend/task-261214021436-analyzer-deployment-and-cost-eval
private=work/private-artifacts/${task##*/}
git check-ignore "$private/measure.log" && mkdir -p "$private"
uv sync --group dev --group voice-synthesizer --group japanese-analyzer
cost_compose() {
    docker compose -p cost261214 --env-file examples/compose.env -f compose.yml -f "$task/artifacts/isolate.yml" --profile full --profile chat "$@"
}
cost_compose config --quiet
cost_compose up -d --no-build --pull never
cost_compose ps
cost_compose top sincro-voicevox
docker exec cost261214-sincro-voicevox-1 .venv/bin/python -c 'import json; print(json.load(open("engine_manifest.json"))["version"])'
```

`ENGINE_PID` に `run.py` のホストPIDを、`RUN_DIR` に [measure.py](measure.py) が出力する各条件の共通の親ディレクトリを指定する。測定条件の指定と子プロセス管理は [placement.py](placement.py) を参照する。失敗時はその試行の結果を他の試行と合算しない。

```sh
export SINCRO_LOG_SYNTHESIS_ENABLED=false
.venv/bin/python "$task/artifacts/measure.py" "$ENGINE_PID" > "$private/measure.log" 2>&1
.venv/bin/python "$task/artifacts/faults.py" > "$private/faults.log" 2>&1
.venv/bin/python "$task/artifacts/system_rss.py"
.venv/bin/python "$task/artifacts/plan.py"
.venv/bin/python "$task/artifacts/summary.py" "$RUN_DIR"
```

- [障害試験](faults.py)は測定用の子だけを対象にする。HTTPの1要求をローカルの503応答または無応答へ振り替える。子の異常終了は実行ファイルを確認した専用ワーカーを一時停止し、50 ms後に終了させる。各試験の `faults-*/構成名/data.json` は平常・障害・次要求・再接続の順で、`query` と `pcm` はms、`cache` は読取り・保存依頼回数を表す。
- [全体RSS](system_rss.py)は起動時だけ動く4サービスを除外し、常駐サービス集合と死活確認を照合する。短命な死活確認コマンドを除くため、各コンテナで起動後5秒以上のプロセスを対象にし、登録ループなどが繰り返し作り直す `sleep` は外す。PID取得中の再起動や取得後の終了があれば安定を待って取り直す。
- [集計](summary.py)は同じ解析方式で入力ごとのクエリ全体のSHA-256と終端サンプル数が一致することを確認する。生ログ・プロセス情報・試行別原本はGit管理外の指定先に限る。

## 自動準備の試作

[準備スクリプト](prepare.sh)は検証用のビルド入力とCompose定義を作る。実製品へ組み込む場合は合成イメージのビルド定義に同じ段階を追加する。配布済み合成イメージを基底とする試作では既存のプロジェクトタグを使用する。再現時は解決された版を照合する。

```sh
dest=work.agents/cost261214
bash "$task/artifacts/prepare.sh" "$dest"
cost_probe() {
    docker compose --progress plain -p costprep261214 -f "$dest/compose.yml" "$@"
}
cost_probe config --quiet
time cost_probe up --exit-code-from probe > "$private/prep.log" 2>&1
tag=local.sincromisor.test/voice-synthesizer:${task##*/}
docker image inspect "$tag" --format '{{.Id}} {{.Size}}'
docker image history "$tag"
docker inspect costprep261214-probe-1 --format '{{.State.StartedAt}} {{.State.FinishedAt}} {{.State.ExitCode}}'
docker run --rm -i --name cost261214-init "$tag" .venv/bin/python - < "$task/artifacts/initializer.py"
```

[初期化処理単体](initializer.py)は別の空ディレクトリから取得し直す。同梱版のモデルを参照せず、終了時に一時ディレクトリを回収する。

## 後片付け

試験終了後は `cost_compose` と `cost_probe` の対象を点検し、専用のコンテナ・ネットワークを片付ける。前者の初期化用認証・ログ・データなどの一時ボリュームは、今回の試験で新規作成したものだけを確認し、削除が許可された範囲で回収する。バインド先のモデル・キャッシュには適用しない。検証タグは `npm run images:audit` で参照元とIDを確認して回収する。共有ビルドキャッシュの一括削除は行わず、前後の容量と所有物の残存を確認する。
