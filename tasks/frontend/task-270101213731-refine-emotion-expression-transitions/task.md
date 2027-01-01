# 表情遷移のクロスフェード・オーバーシュート・余韻の導入

## 背景 / 目的

現状の [faceEmotionController.ts](../../../sincromisor-frontend/src/character/behavior/faceEmotionController.ts) は、1つの感情プリセットだけを有効化して他を即座に `0.0` へ戻す排他制御であり、フェードイン・フェードアウトも同一時間の線形台形カーブである。そのため、感情が切り替わるときに前の表情が1フレームで消え、驚きや喜びの立ち上がりにも張りがなく「紙芝居感」が出やすい。

各プリセットの重みを独立に管理するブレンドシェイプ合成、立ち上がり時の適度なオーバーシュート、立ち上がり速く戻りが長い非対称余韻を導入し、表情の移り変わりを自然にする。

## 完了条件（受け入れ条件）

- [x] `FaceEmotionController` が各感情プリセット（`relaxed`, `happy`, `sad`, `angry`, `surprised`）の現在重みを独立に保持し、新感情の開始時に旧感情を即 `0.0` に落とさず滑らかにクロスフェード（ブレンド遷移）する。
- [x] 立ち上がり（アタック）と戻り（リリース）を非対称カーブとし、感情に応じた余韻が残るようにする。`surprised`・`happy` 等のリアクション系感情では目標強度をわずかに超えてから落ち着くオーバーシュートを適用する（総和や個別値は `[0, 1]` に安全収束）。
- [x] `chat` モードの通常待機時にごく控えめなベース表情（例：`relaxed` の微弱ブレンド、欠損モデルでは安全に無視）を適用し、発話感情や `allowAiEmotion === false` 時は適切に調停・解除する。
- [x] 既存の口形 viseme との重複 morph bind 除去・セッション世代切替時のリセット・同一 `message_id` 再トリガー抑止を維持する。
- [x] 既存および新規の Vitest 単体テスト（クロスフェード・オーバーシュート・非対称余韻・リセット）、Biome 検査、型チェック、`npm run tasks:check:structure` が通過する。

## 設計判断

- 汎用 VRM 対応を維持し、モデル固有モーフ名は直接参照せず VRM 標準プリセットのみを使う。
- 表情エンベロープの純粋計算ロジックは `faceEmotionController.ts` が300行を超えないよう必要に応じ分離する。

## スコープ境界

- **対象**: `sincromisor-frontend/src/character/behavior/faceEmotionController.ts`（および必要なら同ディレクトリの補助モジュール）と `__tests__/faceEmotionController.test.ts`。
- **対象外**: `sincro` モードのカメラ顔リターゲットによる笑顔反映（別タスク）、口形リップシンク（別タスク）。

## 実装方針

1. 感情プリセットごとのエンベロープ計算（オーバーシュート付きイージング立ち上がり、ホールド、長めの ease-out リリース）を実装する。
2. 新規感情トリガー時に既存のアクティブ感情をリリーストラックへ移し、複数プリセットの重みをブレンド適用する。
3. 待機時の微弱ベース表情（`relaxed`）と、セッションリセット・`allowAiEmotion=false` 時の解除処理を整える。
4. 単体テストを追加して遷移途中の中間ブレンド、オーバーシュート頂点、余韻長、リセット挙動を検証する。

## テスト

- 対象 Vitest（`src/character/behavior/__tests__/`、`src/app/controller/__tests__/sincroChatSpeech.test.ts`）: 9 ファイル 43 テスト通過。
- Biome 検査（変更・新規 4 ファイル）: 通過。
- `npm run typecheck`: 変更・新規ファイルはエラー 0 件（既存の `src/features/auth/*` 4 件のみ）。
- `npm run tasks:check:structure`: `frontend-structure: strict=3, warnings=0, failures=0` で通過。
- コメント点検: PASS（エンベロープ仕様定数・独立トラック状態機械・VRM適用責務へ日本語 TSDoc と実装コメントを整備）。

## ドキュメント同期の要否

後続の統合・文書同期タスクで `documents/design/frontend/character/motion.md` を一括更新する。
