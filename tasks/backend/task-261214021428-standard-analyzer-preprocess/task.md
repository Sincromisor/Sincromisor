# VOICEVOX標準解析で辞書と前処理規則を比較・適用できるようにする

## 目的

[VoiceVoxStandardAnalyzer](../../../sincromisor-server/japanese-analyzer/src/japanese_analyzer/analyzer.py) でも固有名詞辞書と数値・記号の読み上げ前処理を適用・切替できるようにする。これにより、後続の実会話品質・聴取再評価（`task-261214021435-analyzer-real-dialogue-quality`）で「VOICEVOX標準＋辞書・前処理」という対照条件を成立させ、辞書・規則の成果とMecari本体の成果を混同せずに評価できるようにする。

### 解決する問題

- 現行の [JapaneseAnalyzerProcess.py](../../../sincromisor-server/japanese-analyzer/JapaneseAnalyzerProcess.py) は `analyzer_mode == "voicevox"` のとき `ReadingDictionary` も `normalization_rules` も渡さず、原文を素通しするだけになっている。
- このため前回の評価では、`Sincromisor`（辞書）や `3/4`・`-3℃`（正規化規則）の改善がMecari固有の利点として抱き合わせられ、独立サービスで標準解析を使う価値が「直接接続と同じ音声を返す切り分け用」と過小評価された。

## 変更範囲

- 対象
    - `sincromisor-server/japanese-analyzer/src/japanese_analyzer/analyzer.py`
    - `sincromisor-server/japanese-analyzer/src/japanese_analyzer/text_normalizer.py`（標準解析でも有効に機能させるための最小限のモード整理が必要な場合）
    - `sincromisor-server/japanese-analyzer/JapaneseAnalyzerProcess.py`
    - `sincromisor-server/japanese-analyzer/src/japanese_analyzer/models/process_argument.py`（ヘルプや検証の整合が必要な場合）
    - `sincromisor-server/japanese-analyzer/tests/` の単体・HTTP統合試験
    - [JapaneseAnalyzer設計](../../../documents/design/backend/services/japanese-analyzer.md)
- 今回行わないこと
    - VOICEVOX本体の変更や `/user_dict_word` への自動同期実装（ただしサービス側前処理とVOICEVOXユーザー辞書の責務差は設計文書へ整理する）
    - 既定クエリ取得先（`direct`）やCompose既定構成の変更
    - 大規模品質比較・聴取試験・採否判断

## 完了条件

- [x] **標準解析での辞書・前処理適用と切替**:
    - `VoiceVoxStandardAnalyzer` が `ReadingDictionary` および `enable_normalization_rules` を受け取り、`prepare_reading_text()` 相当の前処理を適用したテキストをVOICEVOX `/audio_query` へ渡せるようにする。
    - `JapaneseAnalyzerProcess` は `analyzer_mode == "voicevox"` でも `--proper-noun-dictionary` と `--normalization-rules`（`true` / `false`）を解釈して渡す。`--normalization-rules false` かつ辞書未指定のときは原文のまま素通しする。
    - `AnalysisResult` および `audio_query_request` 構造化ログに `dictionary_applied_count` と `normalization_applied_count` を記録する（本文・カナ・URLは出力しない）。
- [x] **標準解析向けの最小限の温度記号扱い**:
    - VOICEVOX標準解析は `℃` を「どしー」と読むため、標準解析とMecariの双方で共通に使える前処理規則と、方式ごとに必要な差（例: `℃` → `度` 等の扱い）を明確に整理し、標準解析でも `-3℃` や `気温は-3℃です。` が「マイナス3度」相当へ改善するか、あるいは共通規則の適用境界を実装と設計に明記する。
- [x] **版識別子（`X-Analyzer-Version`）の衝突防止**:
    - `VoiceVoxStandardAnalyzer` の版識別子に規則の有効/無効・版および辞書フィンガープリントを含め、素通し（例: `voicevox-v1-r_off-d_none`）と辞書・規則あり（例: `voicevox-v1-r_<ver>-d_<fp>`）がキャッシュキーで衝突しないようにする。
    - `MecariQueryAnalyzer` からのサービス内標準代替時は素通し扱い（原文のまま標準 `/audio_query` を呼ぶ）と区別し、代替ヘッダーとキャッシュ非保存契約を維持する。
    - 版識別子形式の変更によるキャッシュキー影響（既存 `voicevox-v1` キャッシュとの分離）を設計文書へ明記する。
- [x] **実VOICEVOXでの動作確認と設計同期**:
    - 実VOICEVOXに対し、`analyzer_mode=voicevox` で「無調整（規則OFF・辞書なし）」と「調整あり（規則ON・公開テスト辞書 `proper_nouns.csv`）」の両条件を起動し、「Sincromisorです。」「3/4に会議がある。」「ケーキを3/4食べた」「気温は-3℃です。」のクエリ（カナ）とヘッダー（`X-Analyzer-Mode` / `X-Analyzer-Version` / `X-Analyzer-Fallback`）を比較確認する。
    - [JapaneseAnalyzer設計](../../../documents/design/backend/services/japanese-analyzer.md) を更新し、標準解析での辞書・前処理の扱い、版識別子形式、およびVOICEVOX標準の `/user_dict_word` との責務差を簡潔に記す。

## 確認方法

- リポジトリルートで以下を実行し、すべて通過すること。
    - `uv run --group dev ruff check sincromisor-server/japanese-analyzer`
    - `uv run --group dev ruff format --check sincromisor-server/japanese-analyzer`
    - `uv run --group dev --group japanese-analyzer ty check sincromisor-server/japanese-analyzer`
    - `uv run --group dev --group japanese-analyzer pytest sincromisor-server/japanese-analyzer/tests`（実モデル環境がある場合は `SINCRO_MECARI_WORKER_BIN` / `SINCRO_MECARI_MODEL_PATH` 付きでも通過すること）
- 実VOICEVOXに対する上記4文の疎通結果（無調整と調整ありの `kana` と版識別子）を `task.md` の確認結果へ記録する。
- 変更したMarkdownを Prettier と `npm run tasks:fixlinks -- --check` で確認する。

## 関連

- 先行タスク: [標準クエリAPI](../task-261213154711-analyzer-query-api/task.md)、[発音調整とクエリ生成](../task-261213154712-mecari-query/task.md)
- 後続タスク: 実会話品質・聴取再評価（`task-261214021435-analyzer-real-dialogue-quality`）、配置形態とコスト比較（`task-261214021436-analyzer-deployment-and-cost-eval`）

## 確認結果

実VOICEVOXのスタイル0を使い、標準解析を無調整と規則有効・公開辞書 `proper_nouns.csv` ありの2条件で起動した。全応答で `X-Analyzer-Mode` は `voicevox`、`X-Analyzer-Fallback` は `false`。状態応答と `X-Analyzer-Version` は一致し、無調整は `voicevox-v1-r_off-d_none`、調整ありは `voicevox-v1-r_r3-d_csv_075962b7dba3` だった。

| 入力              | 無調整のカナ                     | 調整後のカナ                          |
| ----------------- | -------------------------------- | ------------------------------------- |
| Sincromisorです。 | `シ'ンクロミサアデ_ス`           | `シ'ン/クロミソ'オルデ_ス`            |
| 3/4に会議がある。 | `サン'、ヨ'ンニ/カ'イギガ/ア'ル` | `サ'ンガツ/ヨッカニ'/カ'イギガ/ア'ル` |
| ケーキを3/4食べた | `ケ'エキオ/サン'、ヨ'ン/タベ'タ` | `ケ'エキオ/ヨン'ブンノ/サン'/タベ'タ` |
| 気温は-3℃です。   | `キオンワ'、サンドシイデ'_ス`    | `キオンワ'/マイナス'/サン'ドデ_ス`    |
| -3℃               | `サンドシイ'`                    | `マイナス'/サン'ド`                   |

- 標準解析で「4分の3」が「ヨンプンノサン」になったため、分数を「4ぶんの3」とする方式差も設けた。直接接続の既定とエンジン側辞書は変更していない。
- 辞書と規則の全4条件で送信文、版、適用件数とログ秘匿を確認した。Mecariの代替では負号を含む原文と無調整版、代替ヘッダーを確認した。利用側の保存条件は引き続き代替を除外する。
- 実モデルを含むpytest 81件、Ruffの検査・整形、ty、Prettier、リンク検査を確認した。前処理の方式差と版の扱いを設計とコメントへ反映した。
