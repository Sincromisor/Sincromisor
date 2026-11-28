# Gemma確定転写とCPU暫定字幕を既存チャットへつなぐ

## 背景と目的

[Gemma比較](../task-261126011808-gemma-multimodal-comparison/task.md)が残したE4B転写→Qwen3-14Bを、実ブラウザーでNeMo・CPU確定文の系統と比べられるようにする。発話中の字幕を維持するためKodamaを補助に使い、Gemmaが終端の完全音声から確定文を供給する。この補助付き構成はGemma単体の資源実測とは別に確認する。

## 実装方針と範囲

[CPU認識器](../task-261123214536-cpu-recognizer/task.md)で分離する入力・推論実行・保存・辞書補正を再利用する。Gemma用認識サービスが一つのWebSocketセッションでPCMを所有し、暫定時はKodamaの全文仮説、確定時はGemmaの実転写を返す。CPUの補助仮説を確定文へ代入しない。CPU補助側に別の保存担当を作らず、Gemmaサービスから完全録音と確定結果を一度だけ保存する。

確定文は既存のGo→TextProcessor→AgentServer→合成経路へ渡す。音声直接応答用の通信・履歴・調停タスクは再開しない。配布既定を変える採否は[全体の判断](../task-261123214539-select-chat-input/task.md)が行う。

## 完了条件

- [ ] 16 kHz・モノラル・s16leの差分要求に、同じ識別子・確定フラグで各1応答を返す。通番の飛び、空の暫定仮説、1 MiB受信上限・64 MiB累積上限、切断と推論取消は共通契約を維持する。CPUは発話ごとの逐次認識状態を持ち、累積入力のうち処理済みの標本を再投入せず、別接続の音声・仮説を混ぜない。
- [ ] 確定要求では元の全PCMを順序どおり30秒以下のWAVへ分割し、同じ利用者要求の音声部分へ収める。E4B Q4_0と専用Q8投影器、固定版llama.cpp、転写指示、温度0・seed 123・上限1,024・キャッシュ無効を先行比較と合わせる。正解原稿は渡さず、確定実転写へ適用可能な辞書補正を行う。スコア欠測はCPUタスクで定めた表現を維持する。HTTP異常・空文・打切り・文脈超過は認識失敗とし、暫定文や先頭音声だけで代替しない。
- [ ] 共通保存担当が完全録音・確定結果・補正記録を一度受け取る。保存予約、音声参照、容量、受理後の切断でも保存を終える契約を維持する。推論失敗や受理前の取消では未確定音声を確定録音として保存しない。確定HTTPは有限の待機と取消が可能な処理とし、CPUの同期推論の回収と分ける。HTTPの実行・待機枠に上限を設け、切断時はHTTPの使用終了後にPCMと枠を解放する。取消した要求を自動再実行しない。
- [ ] `gemma-chat`配置を追加し、`chat`だけを提供してGoの接続先と監視対象を`SpeechRecognizerGemma`へそろえる。このサービス内でCPU暫定字幕を処理し、独立したCPU認識サービスとNeMoは起動対象にしない。転写専用llama-serverと返答用Qwen3-14Bは別本体・別推論枠・別接続先とし、初期化、ハッシュ検査、モデル保存領域、healthcheckを用意する。返答モデルを既存のE2B/E4B/Q14へ切り替えられる配布設定も整合させ、モデル別名とAgentServerの選択を一致させる。別ファイルの存在だけでなく固定ハッシュを確認し、公開済みエージェントがある場合も実際の要求と読み込む本体を照合する。
- [ ] `examples/compose.env`、`compose.yml` / `compose/`、設定クラス、Consul登録、`Docker/consul/bandog.sh`、Goの配置・モード応答、関連設計を同期する。待受と公開接続先を混同せず、同居してもポートとサービス名を競合させない。チャット専用配置で`sincro`を選べないことを既存のモード契約で確認する。
- [ ] 補助CPU・Gemma転写・Q14・抽出・RTC・合成・保存を含む実際の構成で、共通の質問→長文訂正→次の曜日確認を接続し、字幕・確定文・保存物・実MCP台帳を照合する。共有機材の負荷と第一本文まで・転写確定までを、先行と同じ尺度で記録し、追加構成の資源条件を確認する。未実装や欠測を単体Gemmaの値で埋めない。

## 確認方法と設計同期

本番Go認識クライアントと新サービスを接続し、短い音声と70秒版の全標本・辞書補正・確定応答を確認する。ローカル/S3互換保存先で録音と結果を読み戻し、補助CPUによる二重保存がないことを確認する。失敗・切断・保存受理前後は共通部分の回帰試験と新HTTP境界の対象試験で確認する。配置はCompose解決結果、実Consul登録、Goの接続、監視を照合する。画面上の総合比較は本タスクを必須依存にした[text-baseline](../task-261123214539-text-baseline/task.md)で行う。

同期先は[音声パイプライン](../../../documents/design/contracts/audio-pipeline-websocket.md)、[RTC契約](../../../documents/design/contracts/frontend-rtc.md)、[認識サービス](../../../documents/design/backend/services/speech-recognizer.md)、[TextProcessor](../../../documents/design/backend/services/text-processor.md)、[AgentServer](../../../documents/design/backend/services/agent-server.md)、[Compose](../../../documents/design/infrastructure/compose.md)、[Consul](../../../documents/design/infrastructure/consul.md)、[保存領域](../../../documents/design/infrastructure/storage.md)、[移行設計](../../../documents/migration/multimodal-asr/README.md)とする。通信形式を変更する場合は破壊的変更を明示し、提供側と利用側を同一変更で更新する。検証原本と機材固有の記録は[公開範囲](../../publication-boundary.md)に従う。
