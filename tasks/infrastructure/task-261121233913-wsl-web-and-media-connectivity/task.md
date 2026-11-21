# WSLの接続確認手順を標準のWeb入口と音声用UDPに合わせる

## 背景

[WSLの導入後の確認手順](../../../utils/setup-devenv/README.md)では、LAN端末からTCP 8001への到達を確認するよう案内している。標準構成ではブラウザーのシグナリングはフロントエンドのCaddyを経由する。8001をホストへ公開するのは分散配置の追加設定であり、標準構成が正常でもそのポートへの直接接続は成立しない。

## 変更範囲

WSL手順の「導入後の確認と起動」にあるネットワークの説明を直す。Windows側からのローカル利用、LAN端末からのHTTPS経由の利用、音声用UDPの確認を順に案内する。HTTPS終端の設定は[別端末からの利用ガイド](../../../documents/guides/network-deployment.md)を参照する。導入前の準備は[Node.jsとnpmの版を早期確認するタスク](../task-261121231810-wsl-early-node-version-check/task.md)が扱う。

## 完了条件と確認方法

- [x] ローカルのWeb入口が `http://localhost:8086`、LAN端末のWeb入口が管理者の用意したHTTPSのURLであることを説明する。標準構成の疎通確認先を[フロントエンドの公開設定](../../../compose/frontend.yml)と[Caddyの転送設定](../../../configs/Caddyfile)に照らして確認する。
- [x] ページの表示を確認した後、音声が通らない場合は広告IPv4と `SINCRO_PION_MEDIA_UDP_PORT` の到達性を調べられる。[RTCのUDP公開設定](../../../compose/sincro-rtc.yml)と[分散配置用のTCP公開設定](../../../compose/distributed.yml)に照らし、標準構成でブラウザーからTCP 8001への直接接続を求める記述を修正する。

## 確認結果

標準Composeの8086:80/tcpとRTCのUDP公開、Caddyのシグナリング転送、分散用ComposeのTCP 8001公開を照合した。HTTPSの手順への相対リンクと見出しを確認した。
