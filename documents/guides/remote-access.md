# サーバー1台を別端末・WSL2から使う

## 目的と前提

単一ホストで動かしている Sincromisor を、LAN 内のスマートフォン・別 PC、または WSL2 上の Docker Engine からホストの Windows ブラウザーで利用するための手順である。

既定構成は `127.0.0.1` のみへバインドしている。HTTPS 終端・証明書・必要なファイアウォール設定は管理者が用意する。複数サーバーへ処理を分散する場合は [処理を複数ホストへ分散する](distributed-deployment.md) を参照する。

## WSL2 から Windows ブラウザーで使う場合

- **`networkingMode=mirrored`**: TCP・UDP ともに既定（`127.0.0.1`）のまま `http://localhost:8086/` で利用できる。
- **既定の NAT モード**: `http://localhost:8086/` の TCP は WSL2 の自動転送で届くが、音声用 UDP（3479）は転送されない。`.env` で `SINCRO_PION_PUBLIC_IPV4` と `SINCRO_PION_MEDIA_BIND_HOST` に WSL2 の `eth0` IPv4（または `SINCRO_PION_MEDIA_BIND_HOST=0.0.0.0`）を指定し、`sincro-rtc` を再作成する。WSL 再起動で IP が変わった場合は設定を更新する。

## 1. HTTPS の入口を準備する

先にサーバー自身で `full,chat` を起動し、`http://localhost:8086/` が開くことを確認する。標準の [Caddy 設定](../../configs/Caddyfile) は HTTP のみで、HTTPS と証明書は含まない。LAN 内でも `http://<サーバーIP>:8086/` ではブラウザーの制約によりマイク・カメラを利用できない。

管理下の HTTPS 終端（Caddy・Nginx・Tailscale 等）で次を用意する。

1. 利用端末から名前解決・接続できるホスト名と HTTPS の URL を決める。
2. そのホスト名に有効な証明書を設定し、利用端末・ブラウザーが発行元を信頼する状態にする（プライベート CA の場合は端末側へ信頼導入し、証明書警告の無視で代用しない）。
3. HTTPS 終端からフロントエンドへ、静的ファイルと `/api/` を含むパス全体を転送する。終端が同一ホストのプロセスなら転送先は `http://127.0.0.1:8086`（既定の `SINCRO_FRONTEND_BIND_HOST=127.0.0.1` のまま利用可）。終端が別ホストなら `.env` で `SINCRO_FRONTEND_BIND_HOST=<管理ネットワークIPv4>` を指定して `sincro-frontend` を再作成する。終端が別コンテナの場合はそのコンテナ自身の `127.0.0.1` を転送先にしない。
4. 画面と API を同じ HTTPS オリジンから提供する。Mastra Studio（`4111`）とログ検索（`9428`）は一般利用者向けへ公開しない。

## 2. メディアの IPv4 と UDP を設定する

サーバーのリポジトリルートにある `.env` で、次の項目の `#` を外して設定する。

```dotenv
SINCRO_PION_PUBLIC_IPV4=<利用端末から届くサーバーのIPv4>
SINCRO_PION_MEDIA_BIND_HOST=<待ち受けるNICのIPv4または0.0.0.0>
SINCRO_PION_MEDIA_UDP_PORT=3479
```

- LAN 内だけで使う場合はサーバーの LAN IPv4 でよく、グローバル IP は不要である。
- NAT 越えで広告 IP とホスト NIC の IP が異なる場合は、`SINCRO_PION_PUBLIC_IPV4` に到達先 IPv4、`SINCRO_PION_MEDIA_BIND_HOST` にホスト NIC の IPv4（または `0.0.0.0`）を指定する。
- ホストのファイアウォール（`ufw` / `firewalld`）やルーターで `3479/udp`（変更時は設定値と一致するポート）を許可する。HTTPS（TCP）だけでは音声は通らない。
- 現行は IPv4・UDP の直接接続が前提で、TURN は未対応である。

## 3. 設定を反映して確認する

リポジトリルートで対象サービスを再作成する（`restart` では `.env` の変更が反映されない）。

```sh
docker compose config --quiet
docker compose up -d --no-deps sincro-rtc
# SINCRO_FRONTEND_BIND_HOST を変更した場合のみ実行
docker compose up -d --no-deps sincro-frontend
docker compose ps sincro-rtc
```

利用端末で次を確認する。

1. 用意した HTTPS の URL を開き、証明書警告なく画面が表示されること。
2. 同じ URL の末尾へ `/api/v1/RTCSignalingServer/statuses` を付けて応答が返ること。
3. 会話画面でマイクを許可して「開始」を押し、認識字幕と応答音声が返ること。

複数人で使う場合は疎通確認後に [Passkey 認証の導入とメンバー招待](passkey-setup.md) を参照する。

## うまくいかないとき

| 症状                           | 確認すること                                                                                                                                |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| 画面が開かない                 | 名前解決、HTTPS 終端の転送先（同一ホストなら `127.0.0.1:8086`）、別ホスト終端時の `SINCRO_FRONTEND_BIND_HOST` を確認する。                  |
| マイク・カメラを許可できない   | 信頼済み HTTPS オリジンで開いているか、ブラウザー・OS の機器許可を確認する。HTTP の LAN IP や SSH ポートフォワードの UDP 非転送に注意する。 |
| 画面は開くが会話へ接続できない | 同じ HTTPS オリジンで RTC API が応答するか、`SINCRO_PION_PUBLIC_IPV4`・`SINCRO_PION_MEDIA_BIND_HOST`・`3479/udp` の到達性を確認する。       |
| 接続後に応答がない             | `docker compose ps` で全サービスの準備完了を確認し、[障害切り分け](logging-troubleshooting.md) で失敗箇所を調べる。                         |
