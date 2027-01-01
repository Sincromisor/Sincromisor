# リップシンクの非対称アタック/リリースとノイズゲート・音量変調の改善

## 背景 / 目的

現状のリップシンクには、発話の抑揚や話し終わりの自然さを損ねる2つの課題がある。

- `translate` モードでは、[audioLipSyncFrame.ts](../../../sincromisor-frontend/src/features/audio/audioLipSync/audioLipSyncFrame.ts) のノイズゲートが単一閾値（`volume >= 0.05`）でヒステリシスを持たず、さらに [faceMorphController.ts](../../../sincromisor-frontend/src/character/behavior/faceMorphController.ts) がスプリング補間をバイパスして生値を直接書き込んでいるため、微小雑音や語尾で口がパタつきやすい。
- `chat` モードでは、臨界減衰スプリングの開閉時定数がほぼ対称（開き 36ms / 閉じ 40ms）であり、また再生音声の音量（RMS）が口の開き量へ反映されないため、ささやき声と強調発話のメリハリが出ない。

これらにヒステリシス付きノイズゲート、非対称アタック/リリース、任意の音量（RMS）変調を導入する。

## 完了条件（受け入れ条件）

- [x] `audioLipSyncFrame.ts`（および `AudioLipSyncController`）がヒステリシス付きノイズゲート（発話開始閾値 > 発話終了閾値）をサポートし、閾値付近の微小雑音で `speaking` がちらつかない。
- [x] `FaceMorphController` の `translate` モードが生値直書きではなく非対称アタック/リリース（速く開き、滑らかに閉じる）で口形を追従し、停止・無音時は滑らかに閉口する。
- [x] `FaceMorphController` の `chat` モードが開閉時定数を非対称化（開く側を速く、閉じる側をやや緩やか）しつつ、既存の口形試験（[faceMorphController.test.ts](../../../sincromisor-frontend/src/character/behavior/__tests__/faceMorphController.test.ts) と [sincroChatSpeech.test.ts](../../../sincromisor-frontend/src/app/controller/__tests__/sincroChatSpeech.test.ts)）の滑らかさ・切替条件を満たす。
- [x] `chat` モードの口形計算が任意の音量係数（RMS 由来、未供給時は 1.0）による開き幅変調（例：0.75〜1.15倍の安全なクランプ）を受け取れる設計とし、利用可能な場合は再生音声または行動スナップショットから接続する（未接続時も完全互換）。
- [x] 既存および新規の Vitest 単体テスト、Biome 検査、型チェック、`npm run tasks:check:structure` が通過する。

## 設計判断

- 既存の `telop_ch` 通信契約は変更しない。
- `toAudioLipSyncFrame` の既存シグネチャ互換を保つため、ヒステリシス用の前回発話状態は任意引数（または状態付きゲート関数）として追加する。
- `chat` 側の開閉時定数は既存の「確認します」結合テスト・二階差分テストの品質基準を悪化させない範囲で調整する。

## スコープ境界

- **対象**: `sincromisor-frontend/src/features/audio/audioLipSync/`（`audioLipSyncFrame.ts`, `audioLipSyncController.ts`）、`sincromisor-frontend/src/character/behavior/faceMorphController.ts`、必要に応じ `characterBehaviorTypes.ts` 等の最小接続点と対応テスト。
- **対象外**: `telop_ch` サーバー送信仕様、wLipSync プロファイルバイナリ、`sincro` カメラ口形の全面変更。

## 実装方針

1. `audioLipSyncFrame.ts` にヒステリシス付きノイズゲート判定を追加し、`AudioLipSyncController` で前回 `speaking` 状態を保持して渡す。
2. `FaceMorphController` で `translate` モードにも非対称スプリング追従を適用し、`chat` モードの開閉時定数を非対称化する。
3. `chat` モードの目標開き幅に任意の音量（RMS）変調係数を導入し、ささやき〜強調の強弱を表現できるようにする。
4. 単体テスト・結合テストでヒステリシス、アタック/リリース非対称性、音量変調、既存回帰基準を確認する。

## テスト

- 対象 Vitest（`src/features/audio/audioLipSync/__tests__/`、`src/character/behavior/__tests__/faceMorphCurve.test.ts`、`src/character/behavior/__tests__/faceMorphController.test.ts`、`src/app/controller/__tests__/sincroChatSpeech.test.ts`）: 5 ファイル 28 テスト通過。
- Biome 検査（変更・新規 9 ファイル）: 通過。
- `npm run typecheck`: 変更・新規ファイルはエラー 0 件（既存の `src/features/auth/*` 4 件のみ）。
- `npm run tasks:check:structure`: `frontend-structure: inventory=30, strict=5, warnings=0, failures=0` で通過。
- コメント点検: PASS（ヒステリシス閾値・非対称時定数・音量変調クランプ・欠損フォールバックの理由を日本語コメントで整備）。

## ドキュメント同期の要否

後続の統合・文書同期タスクで `documents/design/frontend/character/motion.md` を一括更新する。
