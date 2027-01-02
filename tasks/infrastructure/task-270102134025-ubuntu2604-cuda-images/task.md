# NeMo・音声翻訳とGPU確認用のCUDAイメージをUbuntu 26.04へ移行する

## 背景と目的

[NeMo 音声認識](../../../Docker/speech-recognizer-nemo/Dockerfile)と[音声翻訳](../../../Docker/speech-translator/Dockerfile)は、ビルド・実行の両段階で CUDA 13.5.1 の Ubuntu 24.04 版を使う。GPU 確認用のイメージも含め、CUDA の版を保って Ubuntu 26.04 へ移行する。

2027-01-02 に NVIDIA の [cuDNN 実行用タグ](https://hub.docker.com/r/nvidia/cuda/tags?name=-runtime-ubuntu&page=1)と[確認用の基底タグ](https://hub.docker.com/r/nvidia/cuda/tags?name=base-ubuntu)で対象の `linux/amd64` 版を確認した。
一方、NeMo のビルドで指定する [llvm-14-dev](https://packages.ubuntu.com/llvm-14-dev) の配布先に Ubuntu 26.04 は含まれない。[python3-dev](https://packages.ubuntu.com/en/resolute/python3-dev) はプロジェクトと同じ 3.14 系になるため、uv が選んだ Python と仮想環境のコピー先の整合も確認する（同日参照）。

## 変更範囲と完了条件

- [x] 両 Dockerfile の `builder` と `runner` の計4か所を `nvidia/cuda:13.5.1-cudnn-runtime-ubuntu26.04` にそろえる。NeMo は `uv.lock` に CPython 3.14・Linux x86_64 用の `llvmlite` 0.50.0 の wheel があるため、まず `llvm-14-dev` を外して検証し、必要な場合だけ対応する開発パッケージを選ぶ。旧 Ubuntu のパッケージを混在させない。
- [x] 両サービスとも `uv sync --locked` を通し、UID 1001 でコピー後の仮想環境と Triton 用の C コンパイラー・Python ヘッダーを利用できる。NeMo の CPU 暫定認識用 TinyASR、翻訳の `SINCRO_TRANSLATOR_UV_GROUP` による依存選択を維持する。
- [x] [Compose 設計](../../../documents/design/infrastructure/compose.md#nemoのgpu基盤)に採用タグを反映する。[導入ガイド](../../../documents/guides/requirements-details.md)と[開発環境導入スクリプト](../../../utils/setup-devenv/setup.sh)の `nvidia-smi` 用イメージは `nvidia/cuda:13.5.1-base-ubuntu26.04` にそろえる。

ホストの OS・ドライバー要件、推論モデル、外部の llama.cpp イメージ、配布名や GPU 予約は変更しない。

## 確認方法

1. [Docker Compose 管理ルール](../../../documents/rules/docker-compose.md)に従い、リポジトリルートで `SINCRO_RECOGNIZER_LAYOUT=current docker compose --profile backend --profile translate build --pull speech-recognizer speech-translator` を実行する。翻訳は既定の `speech-translator-cuda` を使う。
2. 両実行イメージで `/etc/os-release` の `VERSION_ID` が `26.04` であることを確認する。`uv run --no-sync python` で Python 3.14、`torch` と各サービスの主要モジュールの読み込み、`sysconfig` が指す `Python.h` と `gcc` の存在を確認する。NeMo では `numba`、`llvmlite.binding`、`nemo.collections.asr` も読み込む。
3. `bash -n utils/setup-devenv/setup.sh`、`bash utils/setup-devenv/test.sh` を実行する。GPU が使える場合は更新後のガイドの `nvidia-smi` と両実行イメージで PyTorch の小さな CUDA 演算を確認する。GPU が使えない場合は未確認範囲を明記する。

## 確認結果

- CUDA 13.5.1 の Ubuntu 26.04 版で両サービスの Compose ビルドと `uv sync --locked` が成功した。NeMo は `llvm-14-dev` を外し、代替の LLVM 開発パッケージを追加せずに `numba`、`llvmlite.binding`、`nemo.collections.asr` を読み込めた。TinyASR のモデル生成と解放も確認した。
- 両イメージとも UID 1001、Python 3.14.4 で起動スクリプトの読み込み、`gcc` と `Python.h` の存在を確認した。PyTorch 2.15.0 の CUDA テンソルで乗算と合計が期待値どおりになった。モデルを使った GPU 推論は実施していない。
- 導入用スクリプトの構文検査・ShellCheck・条件判定テストと、新しい確認用イメージでの `nvidia-smi` が成功した。検証専用イメージと確認用イメージを削除した。
