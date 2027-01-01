# WSL2 の開発・動作検証環境

## 目的

プレーンな Ubuntu 26.04（x86_64）の WSL2 に、Sincromisor の開発とローカル動作検証に必要なものを導入する。Docker Engine は WSL 内で動かす。導入中はインターネット接続と `sudo` が必要となり、Python 全サービス依存や CUDA 関連パッケージの取得には大きな空き容量と時間を要する。

## Windows 側の準備

1. Windows の管理者 PowerShell で `wsl --update` を実行する。`wsl --list --online` で表示される Ubuntu 26.04 の名前を使って `wsl --install -d <名前>` で導入し、一般ユーザーを作る。`wsl -l -v` で VERSION が `2` であることを確認する。
2. GPU を使う場合は Windows 側に CUDA 13 対応の NVIDIA ドライバーを導入する。プロジェクトの[GPU 条件](../../documents/design/infrastructure/compose.md#nemoのgpu基盤)も確認する。WSL 内に `nvidia-driver-*`、`nvidia-open`、`cuda-drivers` は導入しない。
3. Ubuntu で `cat /proc/1/comm` が `systemd` になることを確認する。異なる場合は `/etc/wsl.conf` の既存設定を保持して `[boot]` 節に `systemd=true` を設定し、PowerShell の `wsl --shutdown` 後に Ubuntu を開き直す。
4. Docker Desktop のこのディストリビューションへの WSL 統合は無効にする。既存の別 Docker パッケージがある場合、スクリプトは削除せず停止する。

WSL の再起動は他の WSL 作業も終了するため、作業を保存してから行う。

## 実行

Ubuntu 内でソースを取得する。Windows の `/mnt/c` 配下ではなく、Linux 側のホームディレクトリを使用する。

```sh
sudo apt-get update
sudo apt-get install -y git
git clone https://github.com/Sincromisor/Sincromisor.git ~/Sincromisor
cd ~/Sincromisor
```

新しいWSL環境では、まず `sudo apt-get install -y nodejs npm` で版の確認に必要なコマンドを用意する。リポジトリのルートで `npm pkg get engines` を実行し、必要なNode.jsとnpmの版範囲を確認する。公式配布または普段使っているバージョン管理ツールでその範囲を満たす版（Node 26系・npm 11系）を選ぶ。例えばnvmを導入済みなら、同じシェルで次を実行する。

```sh
nvm install 26
```

版検査が通ったら、同じシェルで導入を開始する。

```sh
node scripts/check-node-version.mjs
bash utils/setup-devenv/setup.sh
export PATH="$HOME/.local/bin:$PATH"
```

`PATH` 設定は必要に応じて `~/.bashrc` などへ追加する。スクリプト全体には `sudo` を付けない。

| 指定            | 動作                                                                                                                     |
| --------------- | ------------------------------------------------------------------------------------------------------------------------ |
| 指定なし        | 開発ツール、全サービスの Python 依存、Docker、NVIDIA Container Toolkit を導入し、CUDA コンテナで GPU を確認する          |
| `--without-gpu` | Toolkit 導入と GPU 確認を省く。GPU のない環境で静的検査・単体テストなどを行う場合に使う。Python 全サービス依存は導入する |
| `--browser`     | Google Chromeとブラウザー用OS依存を追加する。Playwright CLIはリポジトリの固定済み依存を使う。ほかの指定と併用できる      |

Ubuntu 標準の Go、C/C++ ビルドツール、FFmpeg、Opus、音声処理ライブラリ、Git、ripgrep、ShellCheck を導入する。Python は uv で `.python-version` の 3.14 を用意し、`uv sync --locked --group dev --group full` を実行する。Go の必要バージョンは `go.mod` と標準の自動ツールチェーン取得に従う。

スクリプトは冒頭でNode.jsとnpmの版を確認する。ルートで `npm ci` を一度実行し、共通の `assets:prepare`でMediaPipeのWASMをインストール済みパッケージへ同期する。生成先の古い素材とリンクは交換する。`.env`、`env/*.env` とモデルキャッシュ用ディレクトリは存在しない場合だけ作る。再実行できるが、`node_modules` と Python 仮想環境はロックに同期され、Docker の GPU 設定時はデーモンを再起動する。APT リポジトリは `sincromisor-*` 名で登録する。既存環境への移植・他方式との混在は対象外とする。

Docker グループへの自動追加は行わない。以降の Docker 操作には `sudo docker` を使う。Compose のサービス、認識モデル、AgentServer、LLM、VRM 素材はこのスクリプトでは起動・取得しない。

## 導入後の確認と起動

リポジトリのルートで、変更対象に応じて以下を実行する。

```sh
npm run build
npm test
uv run --group dev --group full ruff check .
uv run --group dev --group full ty check .
uv run --group dev --group full pytest
(cd sincromisor-server/sincro-rtc && GOTOOLCHAIN=auto go test ./...)
```

会話の確認では、[起動手順](../../README.md#ローカル環境でサーバーを動かす)に従って `.env` の広告 IPv4 などを編集し、`sudo docker compose pull`（ソースから作る場合は `sudo docker compose build`）、`sudo docker compose up -d` を実行する。AgentServerを起動しない構成では「キャラクターになる」を選ぶ。

1. 同じPCのWindows側からは、ブラウザーで `http://localhost:8086` を開く。標準構成ではフロントエンドのCaddyが `127.0.0.1:8086` でページを配信し、同じオリジンへのシグナリング要求をRTCへ転送する。
2. WSL2 のネットワーク方式が `networkingMode=mirrored` の場合は TCP・UDP とも既定（`127.0.0.1`）のまま動作する。既定の NAT モードでは TCP `8086` は `localhostForwarding` で届くが UDP `3479` は転送されないため、`.env` で `SINCRO_PION_PUBLIC_IPV4` と `SINCRO_PION_MEDIA_BIND_HOST` に WSL2 の `eth0` IPv4（または `SINCRO_PION_MEDIA_BIND_HOST=0.0.0.0`）を指定して `sincro-rtc` を再作成する。
3. LANの別端末では、管理者が用意したHTTPSのURLを開く。[別端末からの利用ガイド](../../documents/guides/network-deployment.md#サーバー1台を別端末から使う)に従い、証明書とページ・APIの転送を確認する。ページが表示されたら、マイク・カメラを許可して開始する。
4. ページは表示できても音声が通らない場合は、`.env` の `SINCRO_PION_PUBLIC_IPV4` がブラウザーから届くIPv4か、`SINCRO_PION_MEDIA_BIND_HOST` と `SINCRO_PION_MEDIA_UDP_PORT` にUDPが届くかを確認する。WSLの再起動で広告先が変わった場合は設定を更新してRTCを再作成する。LANから利用する場合はWSLのネットワーク方式とWindows・Hyper-Vのファイアウォールも確認する。`netsh interface portproxy` はTCP専用で、音声用UDPは転送しない。

`--browser` を指定した場合は `npm run browser -- -s=sincromisor open http://localhost:8086 --browser=chrome --profile="$HOME/.local/share/PlaywrightProfiles/sincromisor"` で画面を確認し、`npm run browser -- -s=sincromisor close` で終了する。実マイク・カメラの会話確認は Windows 側のブラウザーで行う。

スクリプト自体の確認は `bash -n utils/setup-devenv/setup.sh`、`shellcheck utils/setup-devenv/*.sh`、`bash utils/setup-devenv/test.sh` で行う。Ubuntu 26.04 / WSL2 での一括導入と実 GPU・ブラウザーでの動作は、この変更の作成環境では未検証である。

## 参照元

2026-09-13 に公式手順を確認した。採用範囲は次のとおり。

- [Ubuntu の Node.js](https://packages.ubuntu.com/resolute/nodejs): 標準パッケージ導入後、`package.json` の `engines` に指定した版へ公式配布または既存のバージョン管理ツールで切り替える。セットアップは不一致時に停止する。
- [Docker Engine](https://docs.docker.com/engine/install/ubuntu/): Ubuntu 26.04 向け公式 APT、Compose、Buildx を導入する。
- [NVIDIA Container Toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html): 安定版 APT と Docker ランタイム設定を利用する。
- [CUDA on WSL](https://docs.nvidia.com/cuda/wsl-user-guide/index.html): Windows ドライバーを利用し、Linux ドライバーを追加しない。
- [WSL の systemd](https://learn.microsoft.com/en-us/windows/wsl/systemd)、[WSL ネットワーク](https://learn.microsoft.com/en-us/windows/wsl/networking): Windows 側の手動準備と接続条件を確認する。
- [uv](https://docs.astral.sh/uv/getting-started/installation/)、[Go ツールチェーン](https://go.dev/doc/toolchain)、[Playwright CLI](https://github.com/microsoft/playwright-cli): 公式の導入とバージョン選択機能を使う。

`--browser`は固定済みPlaywrightの導入コマンドでシステムChromeを導入する。
操作CLIと自動テストはこのChromeを使う。通常の`npm ci`ではブラウザーを導入・更新しない。
導入後はOS側でChromeを更新し、[ブラウザーの更新と保護](../../documents/rules/playwright-cli.md#ブラウザーの更新と保護)に従って確認する。
