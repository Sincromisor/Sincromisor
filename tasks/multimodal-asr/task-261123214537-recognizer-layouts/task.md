# 配置に応じて認識器の起動・監視・接続先をそろえる

## 背景と目的

`full,chat` は NeMo を起動し、Go の認識接続と `bandog` は固定名 `SpeechRecognizer` を使う。NeMo を停止した CPU 確定文の比較と、`sincro` を併用する配置を、それぞれ再現できるようにする。

## 変更範囲

選んだ組で CPU 認識器が後段へ確定文を供給するときに着手する。CPU が暫定字幕だけを担当する組の接続先は、その組の実装タスクで定める。前段で定めた配置の選択を起動・監視・接続先の共通の根拠にする。CPU 認識器の資材・イメージと登録、`compose.yml` / `compose/`、`examples/compose.env`、`Docker/consul/bandog.sh`、Go の認識器クライアントと探索を接続する。モデル用保存領域、設定クラス、Consul の登録先と死活確認、Compose・Consul 設計も同期する。

## 完了条件

- [ ] 現行両モードは NeMo のみ、チャット専用は CPU のみ、試作両モードでは `chat` は CPU、`sincro` は NeMo に接続する。CPU 用の Consul 名は `SpeechRecognizerCPU` とし NeMo と区別する。待受と登録先を分け、両方が起動しても競合しない。
- [ ] CPU の確定文は辞書補正を経て既存の TextProcessor、履歴、ツール、合成経路へ届く。比較用の文字入力は音声投影器を読み込まない。専用配置で必要な抽出・合成・保存等の依存がそろい、`full` が NeMo を暗黙起動しない。
- [ ] 各配置で起動したサービス、Consul の正常登録、Go が実際に開いた接続、`bandog`、画面の選択肢が配置表に一致する。専用配置で CPU が不在なら監視異常になり、NeMo の不在は正常と判定する。

## 確認方法

配布用の設定例で解決した Compose 構成を比較し、試験用に起動した構成の登録・接続・監視を実測する。`scripts/tests/bandog-consul.test.mjs` を利用し、CPU の文字入力で合成音声の一往復を確認する。専用配置の選択拒否は前段の試験を使う。

[配置ごとの要件](../../../documents/migration/multimodal-asr/README.md#配置とモード選択)・[Compose 設計](../../../documents/design/infrastructure/compose.md)・[Consul 設計](../../../documents/design/infrastructure/consul.md)・[現在の認識器接続](../../../sincromisor-server/sincro-rtc/internal/pipeline/client/recognizer.go)

## 再開と着手条件

2026-11-26に取りやめを取り消し、比較待ちの `open` に戻す。NeMo＋E4Bのみを統合対象にした旧判断では、CPUによる余裕を後段強化に使う問いを満たしていなかった。実装は[三系統の品質比較](../task-261124002927-asr-llm-recovery/task.md)が必要な役割を確定してから着手する。確定文用・補助字幕用の違いに応じて仕様と依存を更新する。再び不要と判断する場合は、[全体の比較表](../task-261123214539-select-chat-input/task.md)に目的に沿う除外根拠を残す。

## 品質比較で確定した対象

CPU確定文のE4B/Qwen3-14B比較に必要な`current`・`cpu-chat`・`hybrid`を実装する。続く[Gemma統合](../task-261128180226-gemma-recognizer-integration/task.md)が別の`gemma-chat`配置、専用転写モデルと返答モデルの設定を追加する。本タスクとGemma統合を[ブラウザー比較](../task-261123214539-text-baseline/task.md)の必須依存にし、未実装の系統を比較から外さない。
