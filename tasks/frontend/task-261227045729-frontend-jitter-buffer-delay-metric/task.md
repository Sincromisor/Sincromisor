# フロントエンドのWebRTC診断にジッターバッファ平均遅延を追加する

## 背景 / 目的

サーバーログ上の RTP 送出時刻だけでは、ネットワーク伝送後にブラウザーの WebRTC 受信側ジッターバッファで滞留した時間を含む体感遅延を把握できない。現状の [rtcStatsReporter.ts](../../../sincromisor-frontend/src/features/rtc/diagnostics/rtcStatsReporter.ts) は `jitter`（RFC 3550 のパケット揺らぎ）と `currentRoundTripTime` を表示しているが、`RTCInboundRtpStreamStats` の `jitterBufferDelay` と `jitterBufferEmittedCount` の区間差分から得られる平均ジッターバッファ遅延（ms）を計測していない。

本タスクでは、フロントエンドの WebRTC 診断 UI へ平均ジッターバッファ遅延を追加し、後続の[1ターン実測タイムライン分析](../../performance/task-261227045735-voice-pipeline-critical-path-analysis/task.md)でサーバー送出以降の受信バッファ遅延を切り分けられるようにする。

## 完了条件（受け入れ条件）

- [x] [rtcStatsRecords.ts](../../../sincromisor-frontend/src/features/rtc/diagnostics/rtcStatsRecords.ts) で `inbound-rtp`（`audio`）の `jitterBufferDelay` と `jitterBufferEmittedCount` を正規化して取得できるようにする。
- [x] [rtcStatsReporter.ts](../../../sincromisor-frontend/src/features/rtc/diagnostics/rtcStatsReporter.ts) で前回取得値との差分を取り、`deltaEmittedCount > 0` かつ `deltaDelay >= 0` のときだけ `(deltaDelay / deltaEmittedCount) * 1000`（ms）を平均ジッターバッファ遅延として算出し、デバッグ UI のメトリクスへ表示する。初回取得時・未対応ブラウザー・カウンター未増加／リセット時は `-` とし、NaN や負値を出さない。
- [x] `reset()` 時および再接続時に前回カウンターを確実に初期化し、旧セッションとの差分誤計算を防ぐ。
- [x] 既存の `POST /api/v1/RTCSignalingServer/diagnostics` 契約は変更せず、通信量やサーバー側負荷（および GPU 資源消費）を増やさない。
- [x] 追加した診断表示項目を [debug-items.md](../../../documents/design/frontend/setting-and-debug-ui/debug-items.md) へ同期する。

## 設計判断

- 算出式は W3C WebRTC Stats 仕様の区間平均 `(deltaJitterBufferDelay / deltaJitterBufferEmittedCount) * 1000` を用い、累積平均ではなく直近計測区間の遅延を表示する（2026-12-27 参照: MDN `RTCInboundRtpStreamStats.jitterBufferDelay`）。
- 中央ログ送信用 `ice_summary` の契約は今回変更せず、ローカルのデバッグコンソール観測項目に留める。

## スコープ境界

- 対象: `sincromisor-frontend/src/features/rtc/diagnostics/`、`src/features/debug/` の RTC パネル表示・型定義・単体テスト、および設計文書同期。
- 今回行わないこと: サーバー側診断 API（`frontend-rtc.md` の `ice_summary`）の破壊的変更、音声再生パイプラインの制御変更。

## 実装方針

- [rtcStatsRecords.ts](../../../sincromisor-frontend/src/features/rtc/diagnostics/rtcStatsRecords.ts) の `RtcStatsRecord` に `jitterBufferDelay?: number`、`jitterBufferEmittedCount?: number` を追加する。
- [rtcStatsReporter.ts](../../../sincromisor-frontend/src/features/rtc/diagnostics/rtcStatsReporter.ts) に前回カウンター（`previousInboundJitterBuffer`）を持たせ、既存の `calcBitrate` と同じパターンで差分計算関数を実装する。
- [debugConsolePublicTypes.ts](../../../sincromisor-frontend/src/features/debug/model/debugConsolePublicTypes.ts)、[debugConsoleSnapshot.ts](../../../sincromisor-frontend/src/features/debug/model/debugConsoleSnapshot.ts)、[rtcPanel.tsx](../../../sincromisor-frontend/src/features/debug/react/panels/rtcPanel.tsx) に表示項目を追加する。

## テスト

- `sincromisor-frontend` で対象単体テスト（`rtcStatsReporter` 系のテストを追加し、正常差分・初回・増分 0・リセット・欠損値を検証）、Biome 検査、TypeScript 型検査を実行する。
- `npm run tasks:check:structure` を実行する。

## ドキュメント同期の要否

要。デバッグ UI の観測項目が増えるため、[debug-items.md](../../../documents/design/frontend/setting-and-debug-ui/debug-items.md) を同期する。

## 確認結果

- 変更・追加対象 7 ファイルに対して Biome 検査（0 エラー）、`npm run typecheck` を通過。
- Vitest は `features/rtc/diagnostics/`（3 ファイル 50 テスト、新規 `rtcStatsReporter.test.ts` 31 テスト含む）および `features/debug/ features/rtc/`（17 ファイル 149 テスト）を通過。
- `npm run tasks:check:structure` は `frontend-structure: strict=6, warnings=0, failures=0` で通過。
- 変更した設計文書（`debug-items.md`）およびタスク文書は Prettier 検査と `tasks:fixlinks -- --check` を通過。
- 未実行の確認: 実ブラウザー上の接続での実測表示確認（単体テストで統計境界・再接続初期化を検証済み）。
- コメント点検: PASS。独立評価（[eval.md](eval.md)）: PASS。
