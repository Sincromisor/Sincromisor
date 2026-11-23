# 会話モードの提供可否をGoと設定画面で共有する

## 背景と目的

設定画面は会話モードを固定の候補から選び、Go の `config.json` は ICE と接続先のみを返す。CPU のチャット専用配置で古い `sincro` 設定が残っていても、利用者が理由を知り `chat` を選び直せるようにする。

## 変更範囲

配布設定で選ぶ配置（現行両モード・試作チャット専用・試作両モード）を一つの入力とし、会話モード、利用する認識器の対応を定める。次の配置タスクが同じ選択を Compose と監視へ反映できるよう設定名・値・受け渡しを決める。`full` と `backend` のどちらでも NeMo が起動する現状を踏まえ、配布設定の一つの選択から Compose の実効サービス集合とランタイム設定を導く方法を、3配置の `docker compose config` 相当の結果で設計する。利用者に配置と認識器プロファイルの二重指定を求めない。Go のシグナリング設定応答・Offer 検証、設定画面と接続前の読み込みを同時に更新する。ここでは試作配置を既定にしない。

## 完了条件

- [x] 現行と試作両モードは `chat` と `sincro`、専用配置は `chat` のみを会話の候補として返す。診断用 `echo` と `playback`、ICE 更新時の同一モード照合は従来の契約を保つ。
- [x] 専用配置で `sincro` の新規 Offer を直接送っても下流接続前に理由付きで拒否する。保存済み設定を持つ利用者は接続前の画面で利用可能なモードと拒否理由を確認し、自分で `chat` を選び直せる。ページを開いたまま配置が切り替わった場合も、次の接続前または拒否後に設定を再取得し、古いキャッシュに固定されない。

## 確認方法

Go の設定・Offer の HTTP 試験とフロントの設定・接続試験に同じ配置例を使用する。`config.json` と選択肢が一致し、保存済み `sincro` と診断用モードを区別する。公開通信契約の変更としてフロントとサーバーを同時に確認する。

[配置表](../../../documents/migration/multimodal-asr/README.md#配置とモード選択)・[RTC 契約](../../../documents/design/contracts/frontend-rtc.md)・[設定画面の設計](../../../documents/design/frontend/setting-and-debug-ui/settings-items.md)・[設定応答の実装](../../../sincromisor-server/sincro-rtc/internal/signaling/http_config.go)

## 確認結果

- [共通の3配置例](../../../sincromisor-server/sincro-rtc/internal/signaling/testdata/rtc-mode-layouts.json)をGoのHTTP試験とフロントの接続試験で照合した。チャット専用での `sincro` の初回Offerは理由付きの422となり、セッション作成は0回だった。診断用モードと、更新Offerで既存セッションのモードを照合する経路も確認した。
- 実際のGoとChromeによる起動前画面で、保存済みの `sincro` と拒否理由が表示され、利用者が明示的に `chat` を選ぶと開始できた。同じページで配置を両モードに切り替え、手動の再確認で選択肢が復帰し、保存した `chat` が維持された。Playwrightでは開始直前に両モードからチャット専用へ変える場合も確認した。
- [配置設計](../../../documents/migration/multimodal-asr/README.md#認識器の起動監視への受け渡し)の仮CPUサービスで、3配置と3つのホスト役割の構成を展開した。CPU認識器の実接続と監視は後続の配置タスクで検証する。
- Goの設定・HTTP・RTC・起動経路のテスト、対象の `go vet`、フロントの `npm run gate`、構造検査を通過した。追加で実行した既存のCompose試験にはログサービスと公開ポートに関する期待値の差が4件あり、変更前にも同じ失敗を確認した。
