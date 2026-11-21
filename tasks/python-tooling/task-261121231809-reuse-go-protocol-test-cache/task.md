# 通信互換テストでGoのビルドキャッシュを再利用する

## 背景

Goが生成したMessagePackをPythonで読む互換テストは、実行のたびに一時ディレクトリを `GOCACHE` に指定する。生成結果と一緒にビルド済みの依存も消えるため、同じテストの再実行でも再コンパイルが発生する。

## 変更範囲

[GoからPythonへの通信互換テスト](../../../sincromisor-server/sincro-models/tests/test_go_pipeline_protocol_compat.py)からキャッシュ設定の強制上書きを外す。Goの標準設定または呼出元の `GOCACHE` を使い、生成するMessagePackは引き続き試験ごとの一時ディレクトリに出す。

## 完了条件

- [x] 既存のGo生成処理とPythonの復号・値の照合を通る。
- [x] 呼出元が指定した書き込み可能なキャッシュにビルド結果が残り、続く実行から同じ場所を利用できる。

## 確認方法

リポジトリルートで、今回用の書き込み可能なディレクトリを `GOCACHE` に指定し、`uv run --package sincro-models --group dev pytest sincromisor-server/sincro-models/tests/test_go_pipeline_protocol_compat.py` を続けて2回実行する。確認するのは成功とキャッシュの再利用で、秒数は合否に使わない。

## 確認結果

空の書き込み可能なGOCACHEを指定して対象pytestを連続2回実行し、両方成功した。初回終了後にキャッシュのビルド成果物が残ることと、3種類のMessagePackを復号・照合できることを確認した。
