# Mecari ライセンスと配布元情報

このディレクトリは、[google/mecari](https://github.com/google/mecari) のソースおよび公開学習済みモデルを日本語解析サービス内で利用するためのライセンス・帰属表記を保持する（2026-12-13参照）。モデル本体（`mecari_prons_pitch.bin`）はGitへ追加せず、ビルド時または事前準備時にSHA-256検証付きで取得する。

## 採用した版とチェックサム

| 項目                   | 値                                                                 |
| ---------------------- | ------------------------------------------------------------------ |
| リポジトリ             | `https://github.com/google/mecari`                                 |
| 固定ソースコミット     | `5faf9a60aa70ca7433ed476d7a0a80c22f476b5a`                         |
| 公開モデルリリース     | `models-20261212`                                                  |
| 配布アーカイブ         | `mecari_prons_pitch.bin.xz`（25,876,900 bytes）                    |
| 配布アーカイブ SHA-256 | `43c1a804539430e2551fcabe7b6f5ee8f5de0052d3d44602797afbee0a3f27f3` |
| 展開後モデル           | `mecari_prons_pitch.bin`（29,374,808 bytes、識別子 `MJLL`）        |
| 展開後モデル SHA-256   | `6ca3ca6343233bf4b853f37ec88de5b331ce6fd71e36b84e30372cb6b6e88281` |
| ライセンス             | Apache License 2.0（[LICENSE](LICENSE)）                           |
| 著作権表示             | `Copyright 2026 Google LLC.`                                       |

## モデルと依存ライブラリの扱い

- 学習データは非公開であるが、公開モデル（`mecari_prons_pitch.bin`）は公式リリース説明に従い Apache License 2.0 で配布されている。
- `mecari_worker` バイナリへ静的リンクされる主要C++依存ライブラリの帰属情報は [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES) にまとめる。
- ソースコミットやモデルリリースを更新する場合は、`sincromisor-server/japanese-analyzer/src/japanese_analyzer/mecari/assets.py`、`sincromisor-server/japanese-analyzer/native/mecari_worker/Dockerfile.builder`、`Docker/japanese-analyzer/Dockerfile`、本書、および [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES) を同時に更新する。
