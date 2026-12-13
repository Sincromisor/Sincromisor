# Mecariの句分断・平板無声化・前処理誤置換を修正する

## 目的

[Mecariクエリ変換](../../../sincromisor-server/japanese-analyzer/src/japanese_analyzer/kana_converter.py)と[読み上げ前処理](../../../sincromisor-server/japanese-analyzer/src/japanese_analyzer/text_normalizer.py)で確認された不具合と過剰置換を修正し、後続の実会話品質・聴取再評価（`task-261214021435-analyzer-real-dialogue-quality`）でMecari本来の発音・アクセント予測を正しく比較できる状態にする。

### 解決する問題

1. **`sil-s` による強制句分断と平板末尾の無声化衝突**: `kana_converter.py` は括弧などの `silence_level="short"`（`sil-s`）を休止にしない一方で `current = None` としてアクセント句を強制終了する。実モデルで「価格は1,280円（税込）です。」「東京（とうきょう）です。」を変換すると末尾「です」が独立句 `デ_ス'` となり、`_select_devoiced_indices` が平板型（`nucleus is None`）を除外しないため、無声化記号 `_` と末尾アクセント印 `'` が同一モーラに衝突した `_ス'` が出力される。
2. **慣用的な無声化の不足**: Mecariは母音無声化を出力せず、VOICEVOX `/accent_phrases?is_kana=true` は入力の `_` をそのまま固定する。現行の `_select_devoiced_indices` は「ですね」「ますね」の「ス」を有声のまま残すため、「今日はいい天気ですね。」などで標準解析と差が出る。
3. **前処理規則の過剰置換と局所パッチ**: `text_normalizer.py` の `_NEGATIVE_NUMBER_PATTERN` は英数字直後だけを除外しているため、「フェーズ-2」「レベル-3」「チャプター-1」を「マイナス」へ誤置換する。またスラッシュ規則は `r2` でも「残りは3/4になった。」への特定語句ハードコードに留まり、「進捗は3/4になった。」「容量の3/4になった。」「3/4に減った。」を日付（`3月4日`）へ誤変換する。

## 変更範囲

- 対象
    - `sincromisor-server/japanese-analyzer/src/japanese_analyzer/kana_converter.py`
    - `sincromisor-server/japanese-analyzer/src/japanese_analyzer/text_normalizer.py`
    - `sincromisor-server/japanese-analyzer/tests/` の単体・実モデル回帰試験
    - [JapaneseAnalyzer設計](../../../documents/design/backend/services/japanese-analyzer.md) の調整方針・限界・版識別子の記述
- 今回行わないこと
    - `VoiceVoxStandardAnalyzer` への前処理追加（別タスク（`task-261214021428-standard-analyzer-preprocess`））
    - C++ワーカー・モデル読込みの変更（別タスク（`task-261214021429-mecari-worker-core-and-mmap`））
    - 採否判断・ADR改定・大規模な聴取比較

## 完了条件

- [x] **句分断と平板無声化の修正**:
    - `kana_converter.py` で、無声化モーラに末尾アクセント印 `'` が同時付与される `_ス'` 等を生成しないようにし、`sil-s` 境界と後続付属語（「です」「ます」等）の句構成を整理する。
    - 実Mecariモデルで「価格は1,280円（税込）です。」「東京（とうきょう）です。」を変換し、異常な `_ス'` が発生しないこと、および実VOICEVOX `/accent_phrases?is_kana=true` と `/synthesis` で正常に合成できることを確認する。
- [x] **慣用無声化ルールの整理**:
    - 「ですね」「ますね」「でした」「ました」など東京方言で一般的な「です／ます」の無声化条件を整理し、「今日はいい天気ですね。」の「ス」が無声化されること、および疑問文末の語尾上昇（upspeak）保護（例: 「東京へ行きますか？」）を壊さないことを単体・実モデル試験で固定する。
- [x] **前処理規則の誤置換修正（特定文への継ぎ当て禁止）**:
    - `_NEGATIVE_NUMBER_PATTERN` が「フェーズ-2」「レベル-3」「チャプター-1」「東京-大阪間」を負号へ誤置換しないようにし、「-3℃」「気温は-3℃です。」「気温は-3.5℃です。」の負号補完を維持する。
    - スラッシュ規則について、特定1文の語句列挙（`残りは...になった` のような場当たり的条件）に頼らず、日付文脈の過剰一致を抑える方針へ改める。少なくとも「残りは3/4になった。」「進捗は3/4になった。」「容量の3/4になった。」「3/4に減った。」を日付へ壊さず、「3/4に会議がある。」「3/4(水)に実施」「ケーキを3/4食べた」「確率は1/2です。」が期待どおりになることを実モデルで確認する。
    - 規則を追加・変更した結果、Mecari単独で正しく読める入力を逆に悪化させていないか、境界例（裸の `3/4`、ISO日付、時刻範囲、型番等）を回帰試験へ含める。
- [x] **キャッシュ版の更新と設計同期**:
    - `MECARI_QUERY_CONVERTER_VERSION` と `NORMALIZATION_RULES_VERSION` を更新し、旧版のキャッシュキーと混在しないことを試験で確認する。
    - [JapaneseAnalyzer設計](../../../documents/design/backend/services/japanese-analyzer.md) の調整方針・変換方針・版識別子例を最新実装へ同期する。

## 確認方法

- リポジトリルートで以下を実行し、すべて通過すること。
    - `uv run --group dev ruff check sincromisor-server/japanese-analyzer`
    - `uv run --group dev ruff format --check sincromisor-server/japanese-analyzer`
    - `uv run --group dev --group japanese-analyzer ty check sincromisor-server/japanese-analyzer`
    - `SINCRO_MECARI_WORKER_BIN=work.agents/mecari-build/mecari_worker SINCRO_MECARI_MODEL_PATH=work.agents/mecari-models/mecari_prons_pitch.bin uv run --group dev --group japanese-analyzer pytest sincromisor-server/japanese-analyzer/tests`
- ローカルの実VOICEVOX（または一時コンテナ起動の `ghcr.io/sincromisor/voicevox:latest`、確認後は停止・削除）に対し、修正対象の代表文で `/accent_phrases?is_kana=true` と `/synthesis` が成功することを確認する。
- 変更したMarkdownを Prettier と `npm run tasks:fixlinks -- --check` で確認する。

## 関連

- 先行タスク: [クエリ変換](../task-261213154712-mecari-query/task.md)、[残量表現の修正](../task-261214014945-analyzer-remaining-fraction/task.md)
- 後続タスク: 実会話品質・聴取再評価（`task-261214021435-analyzer-real-dialogue-quality`）、配置形態とコスト比較（`task-261214021436-analyzer-deployment-and-cost-eval`）

## 確認結果

- 実モデルで括弧直後の「です」にも句開始予測があることを確認した。変換版 `q2` では「税込）です」「とうきょう）です」の末尾がそれぞれ `ゼエコミデス'`、`トオキョオデス'` となった。スタイル0で両文、「ですね」「ますね」「でした」「ました」「東京へ行きますか？」「3/4に減った。」「気温は-3.5℃です。」の9文すべてでカナ指定の句取得とWAV合成が成功した。標準代替はなく、疑問文末のカは有声だった。
- 規則版 `r3` で量の変化、日付、分数、負号と無調整の境界例を実モデルで確認した。番号のハイフンは前処理を行わない。「フェーズ-2」「チャプター-1」はモデル単独でも負号として読む。型番全般の読みを変える一律のハイフン除去は行っていない。
- 実モデルを含むpytest 79件、Ruffの検査・整形、ty、Prettier、リンク検査を確認した。変換後のアクセント位置と短い境界の判断をコメントに明記した。
