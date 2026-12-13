# Mecariの発音とアクセントからVOICEVOXクエリを作る

## 目的

[Mecariの予測結果](../task-261213154711-mecari-runtime/task.md)を[日本語解析サービス](../task-261213154711-analyzer-query-api/task.md)内でVOICEVOX用に変換する。利用側の要求を変更せず、サービスの設定で標準解析とMecari解析を選べるようにする。

## 変更範囲

`sincromisor-server/japanese-analyzer/` の発音調整とクエリ作成を担当する。原文は表示用に保持し、読み上げ用の正規化、辞書の読みの優先、数字・記号の扱いをサービス内に集約する。[固有名詞辞書](../../../documents/design/contracts/proper-noun-dictionary.md) の既存CSV契約は変えず、読み上げ用途での `surface -> yomi` 適用方針（`enabled=false` 除外、複数読み・曖昧語の扱い、辞書未設定時の動作、辞書適用箇所のアクセント扱い）をサービス内に閉じる。

## 完了条件と確認

- [x] モーラ単位でアクセント句・核を変換し、平板型、拗音、長音、無声化、休止と疑問文末を扱う。VOICEVOXの `/accent_phrases?is_kana=true` で指定話者の音素長と音高を取得し、標準 `/audio_query` と同じ既定項目（`speedScale` 等、話者・エンジンの既定 `outputSamplingRate`、`kana`）を備えた完全な [VoiceVoxQuery](../../../sincromisor-server/sincro-models/src/sincro_models/VoiceVoxQuery.py) を組み立てて返す。AquesTalk風記法における平板型・尾高型の扱いを含め、実際に「東京へ行きますか？」などで合成できる。
- [x] 「14:30」「ケーキを3/4食べた」「-3℃」「Sincromisor」などで規則と辞書の作用を試験し、辞書・調整規則を適用した箇所とMecari単独の予測を後続で切り分けられるようにする。誤読が残る場合も隠さず[品質比較](../task-261213154713-analyzer-quality/task.md)へ引き継ぐ。平板型・無声化・辞書優先の扱いを含め、調整方針と限界をサービス設計に記す。
- [x] 解析・変換不能時（発音モーラのない入力や `/accent_phrases` の記法不正等の4xxを含む）はサービス内で標準解析に戻し、応答ヘッダーで代替を識別できる。VOICEVOX自体の障害（接続失敗・タイムアウト・5xx）とは区別し、後者では標準 `/audio_query` へ重複要求しない。モデル未準備時の死活確認（HTTP 503）と、方式・モデル・辞書（有無と内容）・調整規則の更新が版識別子へ反映されることを確認する。

Composeへの組込み、キャッシュと合成処理の変更、採否判断は含めない。

## 確認結果

- 静的検査・型検査・単体およびHTTP統合試験
    - `uv run --no-config --offline --group dev ruff check sincromisor-server/japanese-analyzer` / `ruff format --check`: 通過
    - `uv run --no-config --offline --group dev --group japanese-analyzer ty check sincromisor-server/japanese-analyzer`: 通過
    - `SINCRO_MECARI_WORKER_BIN=work.agents/mecari-build/mecari_worker SINCRO_MECARI_MODEL_PATH=work.agents/mecari-models/mecari_prons_pitch.bin uv run --no-config --offline --group dev --group japanese-analyzer pytest sincromisor-server/japanese-analyzer/tests`: 55件通過（辞書CSV契約・`enabled=false` 除外・複数読み/`ambiguous=true` 抑止・辞書優先、数値記号規則と `--normalization-rules false` / `MecariQueryPlan` による切り分け、平板・尾高・拗音・長音・無声化・疑問文末upspeak保護・休止、`/accent_phrases` と `/engine_manifest` 既定 `outputSamplingRate` キャッシュ、モデル未準備503、版識別子更新、4xx/変換不能時の標準代替と5xx/タイムアウト/接続失敗時の重複要求抑止、本文・カナ・URL秘匿）
    - Prettier・`npm run tasks:fixlinks -- --check`: 通過
- 実Mecariモデル＋実VOICEVOXエンジン合成確認
    - ローカルの `ghcr.io/sincromisor/voicevox:latest` を一時コンテナで起動し、`JapaneseAnalyzerProcess.py --analyzer-mode mecari --proper-noun-dictionary sincromisor-server/speech-recognizer-nemo/tests/fixtures/proper_nouns.csv` 経由でクエリ取得から `/synthesis` まで検証（検証後に一時コンテナを停止・削除し残存0件を確認）。
    - `GET /statuses`: HTTP 200、`analyzer_mode: "mecari"`、`analyzer_version: "mecari-q1-m_models-20261212_6ca3ca634323-r_r1-d_csv_075962b7dba3"`。
    - 合成確認（すべて24kHz WAV生成、標準 `/audio_query` の既定項目と一致、運用ログへの本文・カナ・URL非出力を確認）:
        - 「東京へ行きますか？」（`style_id=0 / 2`）: `トオキョオエ'/イキマ'_スカ？`（40,704 / 38,656フレーム）
        - 「14:30に集合です。」（規則・辞書非適用、Mecari単独）: `ジュ'ウヨジ/サンジュ'ップンニ/シュウゴオデ'_ス`（56,320フレーム）
        - 「ケーキを3/4食べた」（`fraction_slash` 適用）: `ケ'エキオ/ヨンブンノ'/サンタ'ベタ`（48,128フレーム。規則OFFのMecari単独では `サ'ンガツ/ヨッカタ'ベタ`）
        - 「-3℃」 / 「気温は-3℃です。」（`negative_number` 適用）: `マイナスサ'ンド` / `キオンワ'/マイナスサ'ンドデ_ス`（27,136 / 45,824フレーム。文中では規則OFFのMecari単独で負号が `∅` へ脱落）
        - 「Sincromisorです」（辞書適用）: `シンクロミソ'オルデ_ス`（36,864フレーム。辞書なしのMecari単独では `シンクロ'ミサアデ_ス`）
        - 「橋と端と箸」: `ハシ'ト/ハ_シト'ハシ`（32,256フレーム）
        - 「？！。、」（発音モーラ不在の代替）: `X-Analyzer-Mode: voicevox`、`X-Analyzer-Fallback: true`、`kana=""`（4,608フレーム）
- 品質比較（`task-261213154713-analyzer-quality`）への引継ぎ事項
    - 調整方針・限界（裸の `3/4`、規則外の文脈語彙、助詞なし句末での平板型・尾高型の同一記法化、慣用的無声化 `デ_スネ` の対象外、`橋と端と箸` のようなMecari側の句統合）と、`--normalization-rules false`・辞書未設定・`MecariQueryPlan` による切り分け手順を [japanese-analyzer.md](../../../documents/design/backend/services/japanese-analyzer.md) に記録した。

全体の目的と分担は[総合評価タスク](../task-261213154441-japanese-analyzer-mecari/task.md)を参照する。
