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

- [ ] **前提となる証拠の充足確認（欠測での暫定完了禁止）**:
    - [実会話品質・聴取再評価](../task-261214021435-analyzer-real-dialogue-quality/task.md)（人間の実聴取集計を含む）と[配置形態とコスト比較](../task-261214021436-analyzer-deployment-and-cost-eval/task.md)（並列性能・同居比較・自動準備検証を含む）がいずれも `done / PASS` で揃っていることを確認する。
    - 必要な聴取や実測が欠けたまま「現行維持を暫定継続して完了」とすることは禁止する。
- [ ] **4選択肢を対等に比較する（現行維持を暗黙の既定解にしない）**:
    - 次の4案すべてについて、実会話での致命的誤読率（A区分）、ASR固有名詞辞書との対話一貫性、ブラインド聴取結果、単一・同時並列の最初PCM待ち時間、システム全体に対する常駐メモリ比率、ローカル起動原則（`docker compose up` のみ）への適合度、利用者運用負担、開発者保守負担、障害時UXを同一基準で対比する。
        1. **直接接続のみ維持**（独立サービス・Mecariを撤去。必要ならVoiceSynthesizer内またはVOICEVOX `/user_dict_word` で最小限の辞書適用）
        2. **VOICEVOX標準＋共通前処理（辞書・規則）を既定化**（Mecariは不採用・撤去。配置は `voice-synthesizer` 内統合と独立サービスのどちらが適切かも判断）
        3. **`voice-synthesizer` 同居のMecari（自動準備付き）を既定化**（独立HTTPサービスは撤去し、保守・メモリ・往復遅延を削減）
        4. **独立HTTPサービス＋Mecariを既定化、または任意プロファイルで限定採用**（限定採用を選ぶ場合も、「なぜ同居既定化や標準＋前処理既定化より優れるか」を数値と聴取結果で明確に説明する）
- [ ] **ADR改定と後続実装・撤去タスクの具体化**:
    - [ADR-261214](../../../documents/design/decisions/ADR-261214-japanese-analyzer.md) を新しい証拠（実会話評価・並列性能・配置比較・自動準備評価）へ更新し、旧 `r1` 評価に基づく記述を置き換える。
    - 採用した方針と現在の実装との差分（例: 同居ワーカー化、自動準備・マルチステージビルド化、不要な独立サービス・プロファイルやMecariの撤去、障害時の時限復帰やキャッシュ運用改善、既定設定の切替）を洗い出し、そのまま実行できる粒度の後続タスクを起票する（差分が0件で起票不要と判断する場合は、その具体的理由を明記する）。

## 確認方法

- 先行2タスクの実測値・版・聴取結果とADR・本タスク記述の数値整合を確認する。
- 後続タスクを起票した場合は `npm run tasks:index`、`npm run tasks:check`、`npm run tasks:next` で依存グラフと整合を確認する。
- 変更したMarkdownを Prettier と `npm run tasks:fixlinks -- --check` で確認する。

## 関連

- 先行タスク: [実会話品質・聴取再評価](../task-261214021435-analyzer-real-dialogue-quality/task.md)、[配置形態とコスト比較](../task-261214021436-analyzer-deployment-and-cost-eval/task.md)
- 見直し対象: [前回の総合評価](../task-261213154441-japanese-analyzer-mecari/task.md)、[ADR-261214](../../../documents/design/decisions/ADR-261214-japanese-analyzer.md)
