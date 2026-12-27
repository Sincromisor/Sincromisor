# 応答生成・再生中のユーザー発話再開で安全に割り込み停止するBarge-in制御を導入する

## 背景 / 目的

音声対話において、エージェントの応答生成中や長い読み上げの再生中にユーザーが話し始めたとき、古い応答を最後まで流し続けると対話テンポが大きく損なわれる。また、GPU 資源が限られる環境では、ユーザーがすでに次の発話へ移っているにもかかわらず不要な LLM 生成や TTS 合成を継続すると、GPU スロット・VRAM を無駄に占有して次発話の応答遅延を悪化させる。

先行の[発話単位キャンセル機構](../task-261227045741-utterance-cancel-contract-and-control/task.md)を土台として、本タスクではユーザーの発話再開をトリガーに進行中の応答を安全に割り込み停止する Barge-in 制御を導入する。

## 完了条件（受け入れ条件）

- [x] 応答生成中または音声再生中にユーザーの新規発話を検知した際、`sincro-rtc` が進行中の応答（LLM 生成・TTS 合成・Go 再生キュー・未送信テロップ）を発話単位キャンセル機構で中断し、新規発話の処理へ遷移できるようにする。
- [x] スピーカー再生音の回り込み（エコー）や短い突発雑音による誤割り込みを防ぐ最小の抑止条件（例: 一定時間以上の連続発話検出または有効な暫定認識の到来を条件とする等）を設計・実装する。
- [x] 環境変数または設定で Barge-in の有効／無効を切り替えられるようにし、エコーキャンセラーが効きにくい端末や診断用途でも安全に運用できる既定値を定める。設定追加時は `examples/compose.env`、Compose、設定クラス、設計文書を同期する。
- [x] 割り込み停止後のフロントエンド表示（テロップ、口形、チャット履歴）が破綻せず、中断された応答が未完了のまま誤って口形・音声を復活させない。
- [x] GPU 資源が限られる環境でも安定してサービスを継続できるよう、割り込み連発時（短時間に複数回割り込みが発生するケース）に `llama-server` スロットの滞留・キュー溢れ・セッション切断を起こさず後続発話へ回復できることを確認する。
- [x] [sincro-rtc.md](../../../documents/design/backend/services/sincro-rtc.md)、[frontend-rtc.md](../../../documents/design/contracts/frontend-rtc.md)（フロント側への通知や契約変更がある場合）、[compose.md](../../../documents/design/infrastructure/compose.md) を同期する。

## 設計判断

- 割り込み停止の実行は [task-261227045741-utterance-cancel-contract-and-control](../task-261227045741-utterance-cancel-contract-and-control/task.md) の発話単位キャンセル機構のみを用い、世代再初期化にフォールバックしない。
- フロントエンドの既存 DataChannel 契約（`text_ch` / `telop_ch`）への破壊的変更は、割り込みに伴う表示・口形停止で真に必要な場合のみ最小限で導入し、契約文書とフロント・Go を同時更新する。
- 割り込み発生回数・理由を本文なしで構造化ログへ記録し、誤割り込みの頻度を観測可能にする。

## スコープ境界

- 対象: `sincro-rtc` の割り込み判定・キャンセル発火ロジック、設定追加、必要に応じたフロントエンドの再生中断・口形停止整合、単体・結合テスト、設計文書同期。
- 今回行わないこと: 投機的 LLM 生成（[別タスク](../../performance/task-261227045756-preemptive-llm-generation/task.md)）、ブラウザー側の新規 AEC アルゴリズム実装。

## 実装方針

- `sincro-rtc/internal/pipeline` および `internal/rtc` で、現在進行中の応答・再生状態と、Extractor / Recognizer からの新規発話通知を照合し、抑止条件を満たした時点でキャンセル機構を発火する。
- 再生キュー破棄時は `output.Processor` が即座に無音フレームへ戻り、フロントエンドの口形期限が自然終了または明示停止で整合するようにする。
- 割り込みが短時間に連続した場合も、キャンセル要求を冪等・直列に扱い、下流の未完了要求枠を確実に解放する。

## 確認結果

- 独立評価: [eval.md](eval.md)（`PASS`、試行 2 回）
- Go: `gofmt -l .`、`go vet ./...`、`go test -count=1 -race`（`internal/config`、`internal/pipeline/...`、`internal/rtc/datachannel`、`internal/rtc/network`、および `internal/rtc` / `internal/media/output` / `cmd/sincro-rtc` のサンドボックス実行可能全件）通過。
    - 対象外（環境制約）: 非ループバック IPv4 不在のため Pion ローカルピア接続・プロセス結合テスト（`internal/media/output` 2 件、`internal/rtc` 12 件、`cmd/sincro-rtc` 2 件）は実ネットワーク環境で確認が必要。
- フロントエンド: Biome、`npm run typecheck`、`npm run test`（194 ファイル 1,086 件通過、2 ファイル 3 件スキップ）通過。
- 構造・Compose・Markdown・リンク: `npm run tasks:check:structure`（`failures=0`）、`npm run infra:test:compose`（16 件通過）、`npm run check:md`、`npm run tasks:fixlinks -- --check` 通過。
- コメント点検: PASS。

## テスト

- Go: `go test -race ./internal/pipeline/... ./internal/media/output/... ./internal/rtc/...`（生成中割り込み、再生中割り込み、短雑音の誤検知抑止、連続割り込み後の通常発話継続、機能無効時の従来動作）。
- フロントエンド（変更がある場合）: 対象単体テスト、Biome、TypeScript 型検査。
- `npm run tasks:check:structure`、`npm run infra:test:compose`（設定変更時）。

## ドキュメント同期の要否

要。Barge-in の動作仕様・設定・ログ項目を [sincro-rtc.md](../../../documents/design/backend/services/sincro-rtc.md) および関連する契約・Compose 文書へ同期する。

## 関連

- 依存タスク: [発話単位キャンセル機構](../task-261227045741-utterance-cancel-contract-and-control/task.md)
