# システム全体の品質とコストに基づき日本語解析とMecariの採用方針を再判断する

## 目的

[実会話品質・聴取再評価](../task-261214021435-analyzer-real-dialogue-quality/task.md)と[配置形態とコスト比較](../task-261214021436-analyzer-deployment-and-cost-eval/task.md)の実測・聴取結果をもとに、現行の[ADR-261214](../../../documents/design/decisions/ADR-261214-japanese-analyzer.md)を再検討し、システム全体のサービス品質と保守性の観点で日本語解析とMecariの採用方針・配置形態を確定する。

### 解決する問題

- 現行の[ADR-261214](../../../documents/design/decisions/ADR-261214-japanese-analyzer.md)および[前回の総合評価](../task-261213154441-japanese-analyzer-mecari/task.md)は、`standard-adjusted` 対照の欠落、実質3文・1名・1スタイルの聴取、独立サービス化コストとMecariコストの混同、手動ビルド前提の運用負担という偏った根拠に基づいている。
- 既存実装（任意プロファイルの独立HTTPサービス）を前提に慎重論へ寄せるのではなく、ゼロベースで4つの選択肢を対等に比較し、根拠ある採用方針と必要な実装・撤去タスクを確定する。

## 変更範囲

- 対象
    - 本タスク `task.md`（総合比較表、判断理由、優先した品質観点、後続対応一覧）
    - [ADR-261214](../../../documents/design/decisions/ADR-261214-japanese-analyzer.md)（改訂または確定）
    - [設計索引](../../../documents/design/index.md)（ADR状態・説明の同期が必要な場合）
    - 決定した方針を実現するために必要な後続タスクの起票（`npm run tasks:new`）
- 今回行わないこと
    - 決定に伴う大規模な実装切替・撤去作業そのもの（本タスクで具体的な後続タスクとして起票し、別コミットで実施する）

## 完了条件

[調査・比較・評価タスクの完了判断](../../workflow-reference.md#調査比較評価タスクの完了判断)に従う。

- [x] **前提となる証拠の充足確認**:
    - [実会話品質・聴取再評価](../task-261214021435-analyzer-real-dialogue-quality/task.md)（64 評価文×5 条件×2 スタイルの客観比較・試聴パッケージ整備）と[配置形態とコスト比較](../task-261214021436-analyzer-deployment-and-cost-eval/task.md)（1/4/8 並列性能・同居比較・自動準備ビルド検証・障害試験）がいずれも `done / PASS` で揃っていることを確認した。1 名の趣味開発として 124 ペアの網羅聴取は完了ゲートにせず、客観的な誤読改善・資源比率・運用負担の根拠から方針を決定する。
- [x] **4選択肢を対等に比較する（現行維持を暗黙の既定解にしない）**:
    - 次の4案すべてについて、実会話での致命的誤読率（A区分）、ASR固有名詞辞書との対話一貫性、聴感・韻律の位置付け、単一・同時並列の最初PCM待ち時間、システム全体に対する常駐メモリ比率、ローカル起動原則（`docker compose up` のみ）への適合度、利用者運用負担、開発者保守負担、障害時UXを同一基準で対比する。
        1. **直接接続のみ維持**（独立サービス・Mecariを撤去。必要ならVoiceSynthesizer内またはVOICEVOX `/user_dict_word` で最小限の辞書適用）
        2. **VOICEVOX標準＋共通前処理（辞書・規則）を既定化**（Mecariは不採用・撤去。配置は `voice-synthesizer` 内統合と独立サービスのどちらが適切かも判断）
        3. **`voice-synthesizer` 同居のMecari（自動準備付き）を既定化**（独立HTTPサービスは撤去し、保守・メモリ・往復遅延を削減）
        4. **独立HTTPサービス＋Mecariを既定化、または任意プロファイルで限定採用**（限定採用を選ぶ場合も、「なぜ同居既定化や標準＋前処理既定化より優れるか」を数値と聴取結果で明確に説明する）
- [x] **ADR改定と後続実装・撤去タスクの具体化**:
    - [ADR-261214](../../../documents/design/decisions/ADR-261214-japanese-analyzer.md) を新しい証拠（実会話評価・並列性能・配置比較・自動準備評価）へ更新し、旧 `r1` 評価に基づく記述を置き換える。
    - 採用した方針と現在の実装との差分（同居ワーカー化・自動準備マルチステージビルド化・独立サービスと任意プロファイルの撤去）を洗い出し、そのまま実行できる粒度の後続タスクを起票する。

## 確認方法

- 先行2タスクの実測値・版・聴取結果とADR・本タスク記述の数値整合を確認する。
- 後続タスクを起票した場合は `npm run tasks:index`、`npm run tasks:check`、`npm run tasks:next` で依存グラフと整合を確認する。
- 変更したMarkdownを Prettier と `npm run tasks:fixlinks -- --check` で確認する。

## 関連

- 先行タスク: [実会話品質・聴取再評価](../task-261214021435-analyzer-real-dialogue-quality/task.md)、[配置形態とコスト比較](../task-261214021436-analyzer-deployment-and-cost-eval/task.md)
- 見直し対象: [前回の総合評価](../task-261213154441-japanese-analyzer-mecari/task.md)、[ADR-261214](../../../documents/design/decisions/ADR-261214-japanese-analyzer.md)
- 後続タスク: [japanese-analyzerにMecari自動準備ビルドを組み込み既定起動へ統合する](../../infrastructure/task-261231054641-enable-japanese-analyzer-default-mecari/task.md)、[voice-synthesizerの日本語解析障害時の復帰とキャッシュ運用を改善する](../task-261231054641-improve-analyzer-client-recovery/task.md)

## 再判断結果（2026-12-31）

### 決定した方針

**案 4（自動準備・既定化版）: 独立 HTTP サービス `japanese-analyzer` をマルチステージビルドによる Mecari 自動準備付きで標準構成（`full,backend`）へ組み込んで既定化し、`voice-synthesizer` の既定取得先を `japanese_analyzer` へ切り替える（併せて障害時の復帰・キャッシュ運用を改善する）。**

### 4 選択肢の総合比較

根拠は [task-261214021435](../task-261214021435-analyzer-real-dialogue-quality/task.md)（64 評価文×5 条件×2 スタイル）および [task-261214021436](../task-261214021436-analyzer-deployment-and-cost-eval/task.md)（1/4/8 並列実測・全体 RSS 6,991 MiB 比・マルチステージ自動準備検証・障害試験）。

| 評価軸                            | 案 1: 直接接続のみ維持 | 案 2: 標準＋前処理 既定化  | 案 3: `voice-synthesizer` 同居 Mecari 既定化              | 案 4: 独立 `japanese-analyzer`＋Mecari 自動準備で既定化（採用）    |
| --------------------------------- | ---------------------- | -------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------ |
| 致命的誤読 A 区分（21 文）        | 6 / 21 一致            | 15 / 21 一致（+9 改善）    | 20 / 21 一致（+5 改善: 時刻・時刻範囲・ISO/スラッシュ日） | **20 / 21 一致**（同左）                                           |
| B・C 区分と文脈差                 | B 17/21、C 22/22       | B 17/21、C 22/22           | B 17/21、C 21/22（無文脈「端」1 件のみ悪化）              | B 17/21、C 21/22（文脈付き「テーブルの端」は正常）                 |
| ASR 固有名詞辞書との一貫性        | なし（別途同期が必要） | 共通 CSV 辞書を適用        | 共通 CSV 辞書を適用                                       | 共通 CSV 辞書を標準構成でそのまま適用                              |
| 1 並列クエリ / 最初 PCM (ms)      | 8.52 / 218.82          | 6.31 / 216.60（同居）      | 8.92 / 212.30                                             | 11.38 / 216.23（同居比 +2.5 ms、最初 PCM は同等）                  |
| 常駐メモリ増（全体 6,991 MiB 比） | 0 MiB (0.00%)          | +0.8〜1.5 MiB（同居）      | +40〜45 MiB (0.58〜0.65%)                                 | **+115〜118 MiB (1.64〜1.69%)**（同居比 +75 MiB・+1.07%）          |
| `docker compose up` 原則          | 適合                   | 適合                       | 適合（ただし VOICEVOX 側 Dockerfile へ C++ ビルド混載）   | **適合**（`japanese-analyzer` 側で自動準備し `full,backend` 統合） |
| 責務分離・別 TTS・他サービス連携  | なし                   | 同居だと他サービス共有不可 | `voice-synthesizer` とビルド結合、他サービス共有不可      | **維持**（VOICEVOX 合成と分離、別 TTS・他サービスへ HTTP 共有可）  |
| 障害時 UX とキャッシュ            | 障害分離不要           | HTTP 障害なし              | 子プロセス自動再起動                                      | `analyzer_client.py` のタイムアウト短縮・時限復帰改善で対処        |

### 判断理由と優先した観点

1. **実会話で頻出する時刻・日付・数値・固有名詞の誤読解消**: LLM の実会話応答に頻出する `14:30`・`10:00〜11:30`・`2026-12-14`・`2026/12/14` は標準＋前処理（案 2）でも数字列挙のまま残るが、Mecari で A 区分が 6/21 → 20/21 まで改善する。
2. **VOICEVOX 合成コンテナとの責務分離・別 TTS 差し替え・他サービス連携の維持**: `voice-synthesizer` は実質 VOICEVOX 専用であり、そこへ Clang/Bazel の C++ ビルドと Mecari モデルを抱え込むと同居コンテナが複雑化し、別の音声合成フレームワークへの差し替えや音声合成以外の他サービス（字幕・ルビ等）との共有も難しくなる。独立 HTTP サービスの追加コストは全体メモリの約 1.07%（約 75 MiB）・クエリ +2.5 ms に留まり、責務分離を維持する対価として十分に小さい。
3. **手動ビルドと任意プロファイル運用の解消**: 従来の運用負担の主因は独立サービス化ではなく、手動ビルド前提と任意プロファイル（`analyzer`）にあった。`Docker/japanese-analyzer/Dockerfile` にマルチステージ自動準備を組み込んで標準構成へ統合することで、`docker compose up` のみで動作する原則を満たせる。
4. **独立 HTTP 特有の障害挙動はクライアント側で解消**: 現行 `analyzer_client.py` の 30 秒待機と接続終了までのキャッシュ全停止は、独立維持の前提で別タスクとして改善する。

### 後続タスク

1. [japanese-analyzerにMecari自動準備ビルドを組み込み既定起動へ統合する](../../infrastructure/task-261231054641-enable-japanese-analyzer-default-mecari/task.md)
2. [voice-synthesizerの日本語解析障害時の復帰とキャッシュ運用を改善する](../task-261231054641-improve-analyzer-client-recovery/task.md)

（当初起票した同居化・撤去の 2 タスク `task-261231053121` / `task-261231053126` は、責務分離と他サービス連携を優先する方針確認を受けて上記へ置き換えた。）

## 確認結果

- 先行 2 タスクの実測値・版識別子と本タスク・[ADR-261214](../../../documents/design/decisions/ADR-261214-japanese-analyzer.md)・[設計索引](../../../documents/design/index.md)の記述整合を確認した。
- 後続 2 タスクを起票し、`npm run tasks:index`・`npm run tasks:check`・Prettier・`npm run tasks:fixlinks -- --check` を通過した。
