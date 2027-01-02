# 動作要件の補足と環境別チューニング

## 目的と前提

[README](../../README.md) の標準要件から外れる環境（12 GB GPU、RTX 20 系など BF16 非対応 GPU、ヘッドレス Linux サーバー、ポートやサブネットの競合環境）で起動・調整するための補足である。設定変更後は `docker compose up -d` で対象サービスを再作成して反映する。

## GPU・VRAM に合わせた調整

| 環境                                          | 調整内容                                                                                                                                                                                    |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 12 GB 級 GPU でシンクロモードのみ使う         | `.env` を `COMPOSE_PROFILES=full`（`chat` を外す）に変更して LLM と AgentServer を起動しない。                                                                                              |
| 12 GB 級 GPU でチャットも試す                 | `env/speech.env` で `SINCRO_RECOGNIZER_PRECISION=int8`（約 0.7 GiB）、または `.env` で CPU 認識（`SINCRO_RECOGNIZER_LAYOUT=cpu-chat` / `cpu-all`）を選ぶ。                                  |
| 別の推論サーバーや外部 OpenAI 互換 API を使う | `.env` で `SINCRO_LLM_ENGINE=external` を選び、`env/chat.env` で `SINCRO_AGENT_LLM_URL` と `SINCRO_AGENT_LLM_MODEL`（必要なら `env/secrets.env` で `SINCRO_AGENT_LLM_API_KEY`）を設定する。 |
| RTX 20 系など BF16 非対応 GPU                 | 既定の `bf16` は Ampere（RTX 30 系）以降必須のため、`env/speech.env` で `SINCRO_RECOGNIZER_PRECISION=fp32` を明示する。                                                                     |
| 待機中の VRAM を節約したい / 常駐させたい     | `env/chat.env` の `SINCRO_LLAMA_SLEEP_IDLE_SECONDS` と `env/speech.env` の `SINCRO_RECOGNIZER_IDLE_OFFLOAD_SECONDS`（既定 300 秒、`0` で常駐）を調整する。                                  |

## NVIDIA Container Toolkit の事前確認

NVIDIA Container Toolkit を導入した直後は Docker ランタイム設定と再起動が必要である。起動前に次で GPU がコンテナから見えることを確認する。

```sh
sudo nvidia-ctk runtime configure --runtime=docker
sudo systemctl restart docker
docker run --rm --gpus all nvidia/cuda:13.5.1-base-ubuntu26.04 nvidia-smi
```

## ヘッドレス Linux サーバーから管理画面を開く

Mastra Studio（`127.0.0.1:4111`）とログ検索画面（`127.0.0.1:9428`）はセキュリティ上ループバックのみへ公開している。ヘッドレス環境から開く場合は、手元の PC から SSH ポートフォワードで接続する。

```sh
ssh -L 4111:127.0.0.1:4111 -L 9428:127.0.0.1:9428 <ユーザー>@<サーバー>
```

会話画面そのものを別 PC・スマホから使う場合は SSH ポートフォワードでは音声 UDP が通らないため、[サーバー1台を別端末・WSL2から使う](remote-access.md) に従う。

## サブネット・ポートの衝突回避

- Docker 内部サブネット（既定 `172.28.0.0/16`）が既存ネットワークや VPN と重複する場合は、`.env` の `SINCRO_COMPOSE_NETWORK_SUBNET` を未使用サブネット（例: `172.29.0.0/16`）へ変更する。
- ログ収集ポート（既定 `127.0.0.1:24224`）が他サービスと競合する場合は、`env/advanced.env` の `SINCRO_LOG_COLLECTOR_PORT` を空きポートへ変更し全サービスを再作成する。
- WebRTC メディアポート（既定 `3479/udp`）を変更する場合は `.env` の `SINCRO_PION_MEDIA_UDP_PORT` を変更し、ファイアウォール設定と揃える。
