# 公開から7日以上経過した依存ライブラリを更新する

## 背景 / 目的

公式配布元の公開日時を確認し、2026-11-23 03:03:41（日本時間）時点で公開から7日以上経過した互換性のあるライブラリを取り込む。対象はフロントエンドと共通開発ツールのnpmワークスペース、AgentServer、Pythonワークスペース、RTCのGoモジュール、VOICEVOXの固定ライブラリ。

## 更新結果

| 対象           | 主な更新                                                                                         |
| -------------- | ------------------------------------------------------------------------------------------------ |
| フロントエンド | Three.js 0.187.0、MediaPipe 1.2.3、ONNX Runtime Web 1.31.1、hls.js 1.7.4                         |
| 共通開発ツール | Vite 8.3.8、Vitest 5.1.0、Playwright Test 1.65.1、Playwright CLI 0.1.24、Biome 2.6.8             |
| AgentServer    | Mastra CLI 1.39.0、core 1.83.0、Editor 0.17.1、Memory 1.41.1、libSQL 1.30.0、MCP 2.9.0           |
| Python         | FastAPI 0.163.1、Starlette 1.10.0、Pydantic 2.14.3、ONNX Runtime 1.32.0、boto3 / botocore 1.44.3 |
| Go             | Pion WebRTC 4.2.26、ICE 4.4.9、Transport 5.1.5、Prometheus common 0.74.0                         |

npmは公開日時を指定してロックを再解決し、新たに採用した版を配布成果物まで照合した。PythonはPyPIの配布ファイルの公開日時で候補を絞り、日付指定を外した後も採用版が変わらないことを確認した。GoはモジュールプロキシとPionの公式リリースで日付を確認した。直接依存は安定版を選び、Playwright CLIとOpenTelemetryなどの上流依存が要求するプレリリースも7日条件を満たした。

- Playwright CLIは `tab-new --isolated-context` と `cookie-delete --domain` が利用できるようになった。AgentServerの設計文書は採用したMastraの版に同期した。
- Pion WebRTC 4.2.27以降、DTLS 3.1.16、Vitest 5.1.1、FastAPI 0.165.0などは公開から7日未満のため採用を見送った。
- OmegaConf 2.4.0はNeMo 3.0.0が要求する2.3以下の条件と両立しない。PyTorch 2.15.0はCUDA Toolkit 13.2系とTriton 3.9への変更を伴い、既存のCUDA 13.0系の実行構成でGPU推論を確認できなかったため、2.14.1を維持した。W&B 0.31.0は新規のベータ依存を追加するため0.30.0を維持した。
- ReazonSpeechは採用済み3.0.0より新しい正式リリースがなかった。VOICEVOX Coreと専用ONNX Runtimeも採用版より新しい候補がなかった。

## 確認結果

- フロントエンドの `npm ci`、Biome、型検査付き本番ビルド、単体試験851件（3件省略）が成功した。Chromeのサンドボックス確認1件と、開発・本番配信のCSS試験12件も成功した。
- AgentServerの `npm ci`、型検査、12試験、Studio付きの本番ビルドが成功した。配布成果物でMCP client/server 2.4.0を確認し、一時DBを使った起動で認証付きエージェント一覧と認証なしの拒否を確認した。
- Pythonのロックはコンテナで採用するuv 0.13.5でも検査が成功した。全サービスと開発・比較用依存を導入し、ty、現行ソースの386試験・7サブテストが成功した（3件省略）。386件には固定SileroとSmart TurnのCPU推論を含む。Ruffの指摘は更新前後で同じ54件だった。
- Go 1.26.10で `go mod verify`、`go mod tidy -diff`、全パッケージの試験、本番バイナリのビルドが成功した。
- RTCのブラウザー統合試験は、ループバックに複数のIPv4アドレスがある場合にサーバーが起動を拒否する既存条件で、更新前後とも起動時に停止した。実GPUでの音声認識と実LLMとの会話は未確認。

## 調査元

2026-11-23に[npm公式レジストリ](https://registry.npmjs.org/)、[PyPI](https://pypi.org/)、[Goモジュールプロキシ](https://proxy.golang.org/)を参照した。互換性と公開日は[Three.js移行ガイド](https://github.com/mrdoob/three.js/wiki/Migration-Guide)、[Pion WebRTCリリース](https://github.com/pion/webrtc/releases)、[Pion DTLSリリース](https://github.com/pion/dtls/releases)、[NVIDIAのCUDA互換性資料](https://docs.nvidia.com/deploy/cuda-compatibility/latest/minor-version-compatibility.html)で補足した。
