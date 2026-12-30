# 実会話分布と標準前処理対照を含む品質・聴取比較をやり直す

## 目的

[前回の品質比較](../task-261213154713-analyzer-quality/task.md)にあった対照群の欠落、入力の偏り、ブラインド聴取の検出力不足を解消し、後続の[採用方針の再判断](../task-261214021440-analyzer-adoption-reassessment/task.md)で使える客観的な読み・聴感の根拠を揃える。

### 前回比較の欠陥と今回直す点

1. **対照群の欠落**: 前回は `direct` / `standard`（辞書・規則なし）と `mecari`（あり/なし）を比較し、**VOICEVOX標準＋辞書・前処理** が抜けていたため、辞書・規則の成果とMecari本体の成果が交絡した。今回は[標準解析の前処理対応](../task-261214021428-standard-analyzer-preprocess/task.md)を使って5条件で切り分ける。
2. **入力セットの偏り**: 前回24文は同形異音語・人工短文に偏り、LLMの実会話出力（ISO日付、時刻範囲、金額、小数・単位、英字略語、[SpeechPhrases](../../../sincromisor-server/text-processor/src/text_processor/speech_phrases.py) で分割される句、文脈付きの同形語）が不足していた。また意味破綻と文脈ゼロの人工短文1例の誤読が同列の1件として合算されていた。
3. **聴取実験の検出力不足**: 前回の短縮版6組にはWAVがビット単位で完全同一の2文（17・18番）が混入し、14番も誤読例だったため、自然さを実質比較できたのは3文・1名・1スタイルのみで、読みが改善した文は1文も聴取していなかった。

## 変更範囲

- 対象
    - 本タスク配下の `artifacts/`（公開可能な例文CSV、比較スクリプト、集計結果、再現手順、入力・原本のSHA-256）
    - 非公開原本 `work/private-artifacts/task-261214021435-analyzer-real-dialogue-quality/`（生成WAV、生JSON、ブラインド試聴用パッケージと対応表）
    - 本タスク `task.md` への集計結果・聴取結果・限界の記録
- 今回行わないこと
    - 解析コード・前処理規則・辞書の改修（不具合が見つかった場合は隠さず記録し、改ざんしない）
    - 採否の最終決定とADR更新（[後続タスク](../task-261214021440-analyzer-adoption-reassessment/task.md)で行う）

## 完了条件

[調査・比較・評価タスクの完了判断](../../workflow-reference.md#調査比較評価タスクの完了判断)および[成果物の公開範囲](../../publication-boundary.md)に従う。

- [x] **5条件の同一条件比較を実施する**:
    - `direct`（VOICEVOX直接・無調整）、`standard-raw`（独立サービス標準・規則OFF・辞書なし）、`standard-adjusted`（独立サービス標準・規則ON・辞書あり）、`mecari-raw`（Mecari単独・規則OFF・辞書なし）、`mecari-adjusted`（Mecari・規則ON・辞書あり）の5条件すべてで、同一入力・同一VOICEVOX版・同一会話用調整（前後無音・休止長・48kHzモノラル）を揃えて実合成する。
    - 依存先（[Mecari変換・前処理修正](../task-261214021428-mecari-kana-and-normalizer-fix/task.md)、[標準解析前処理](../task-261214021428-standard-analyzer-preprocess/task.md)）の最新版とモデル・辞書・規則の版および実際の応答ヘッダー（方式・版・代替有無）を全件照合し、代替結果をMecariの成果へ数えない。
- [x] **実会話分布を反映した60文以上の公開例文CSVを合成前に固定する**:
    - 前回の回帰確認文（時刻・日付・分数・負号・固有名詞・`橋/箸/端`・無声化・疑問文・代替対照）に加え、実会話のLLM出力と `SpeechPhrases` の句分割を想定した以下の分類を系統的に含める。
        - 時刻・時刻範囲（例: `14:30`, `10:00〜11:30`）、ISO日付・年月日（例: `2026-12-14`）、金額・括弧付き表記（例: `1,280円（税込）`）、小数・単位・負号（例: `3.5km`, `-3.5℃`）、型番・ハイフン付き非負号（例: `フェーズ-2`, `UTF-8`）
        - 英字略語・カタカナ外来語・サービス名（例: `API`, `URL`, `GitHub`, `Sincromisor` など辞書登録語と未登録語の両方）
        - 文脈付きの「端」「橋」「箸」（例: `テーブルの端が見える。`）および一般的な漢語・複合語
        - `SpeechPhrases` で読点分割された先頭短句と後続句、日常会話の相づち・疑問文・感嘆文
    - 合成前に期待する読みと許容範囲、および誤読時の影響区分を固定する。
- [x] **単純一致件数だけの合算を禁止し、誤読の深刻度別に集計する**:
    - 誤読を「A: 意味が変わる／通じない致命的誤読（時刻・日付・数値・負号・単位・固有名詞の破綻）」「B: 文脈依存や同形異音語の誤読」「C: 許容範囲内の表記・読み差」に分けて5条件の件数と代表例を示す。
    - 特に `standard-adjusted` と `mecari-adjusted` の差分（前処理・辞書だけでは直らずMecari本体で改善した件数と、逆にMecariで悪化した件数）を明確に切り分ける。
- [ ] **差分のある音声のみ・複数話者スタイルを含むブラインド聴取を実施する**:
    - 聴取対象には **比較する2方式間でWAVのSHA-256が異なる文だけ** を自動抽出する。同一WAVのペアをブラインド試聴へ混ぜることは禁止する。
    - 「読みが改善した文（`standard-adjusted` 対 `mecari-adjusted` および `direct` 対 `mecari-adjusted`）」「読みは同じだがアクセント・無声化・間が異なる文」の両方から選出し、少なくとも2種類の話者スタイル（例: 四国めたん スタイル0 と別スタイルまたは別話者）を含めた試聴パッケージを `work/private-artifacts/task-261214021435-analyzer-real-dialogue-quality/blind/` に作成する。
    - 実際の聴取回答を集計するまで `done / PASS` にしない。機械比較による代用を禁止し、人間の聴取待ちとなった段階では試聴手順と対応表の整合を確認したうえで解除条件を明記して `blocked` にする。
- [x] **公開・非公開の分離と再現手順**:
    - 音声原本・未加工JSON・対応表は `work/private-artifacts/task-261214021435-analyzer-real-dialogue-quality/` へ置き、公開側には例文CSV、比較・抽出スクリプト、集計結果、使用版、SHA-256、再現手順のみを残す。

## 確認方法

- 比較・抽出スクリプトの Ruff / ty 検査、実サービスと実VOICEVOXを用いた5条件全件の正常合成とヘッダー照合、ブラインドパッケージに同一WAVペアが0件であることの機械検証。
- 聴取完了後、回答・対応表・原本のSHA-256照合と集計結果の検算。
- `npm run tasks:check`、Prettier、`npm run tasks:fixlinks -- --check`。

## 関連

- 先行タスク: [前回の品質比較](../task-261213154713-analyzer-quality/task.md)、[Mecari変換・前処理修正](../task-261214021428-mecari-kana-and-normalizer-fix/task.md)、[標準解析前処理](../task-261214021428-standard-analyzer-preprocess/task.md)
- 後続タスク: [採用方針の再判断](../task-261214021440-analyzer-adoption-reassessment/task.md)

## 実行結果（2026-12-31・人間のブラインド聴取待ち）

実 VOICEVOX と実 `japanese-analyzer` による 5 条件・2 スタイル全 650 件の合成、深刻度別集計、および同一 WAV 0 件のブラインド試聴パッケージ生成までを完了した。人間の実聴取回答が揃うまで `done / PASS` にせず、解除条件を明記して `blocked` とする。

### 合成条件・使用版・SHA-256

- 対象ソース: `3d1453f34`、公開成果物・再現手順は [artifacts/README.md](artifacts/README.md) と [artifacts/summary.md](artifacts/summary.md)、全件集計は [artifacts/summary.json](artifacts/summary.json)。
- 合成エンジン: ローカル `ghcr.io/sincromisor/voicevox:latest`（一時コンテナ起動後に停止・回収済み、イメージ新規ビルドなし）。エンジンマニフェスト `0.26.2+sincromisor.c66f534106465c7f3186c031018f6b28dd3c2223.3dfbff49ffd8`（HTTP `/engine_manifest` 応答 `0.26.2 (manifest 0.13.1)`、`/version` は `latest`、`/core_versions` は `0.17.0`、CPU 4 スレッド）。
- 話者スタイル: スタイル 0（四国めたん・あまあま）、スタイル 3（ずんだもん・ノーマル）。前後無音・句末休止各 0.1 秒、48 kHz モノラル 16 ビット完全 WAV に統一。
- 解析版（全 650 件で HTTP 200・ヘッダー・状態応答と一致を確認）:
    - `direct`: `latest`（代替 0）
    - `standard-raw`: `voicevox-v1-r_off-d_none`（代替 0）
    - `standard-adjusted`: `voicevox-v1-r_r3-d_csv_075962b7dba3_v2`（代替 0）
    - `mecari-raw`: `mecari-q2-m_models-20261212_6ca3ca634323-r_off-d_none`（代替は 65 番 `？！。、` のみ各スタイル 1 件、評価 64 文は 0 件）
    - `mecari-adjusted`: `mecari-q2-m_models-20261212_6ca3ca634323-r_r3-d_csv_075962b7dba3_v2`（代替は 65 番のみ各スタイル 1 件、評価 64 文は 0 件）
- 主要入力・原本の SHA-256:
    - [例文 CSV](artifacts/cases.csv): `5f3edc5df9cdf8e3fe467c76aca515a0197786f0722035f793696b657fd18381`（64 評価文: A 21 / B 21 / C 22 ＋ 代替対照 65 番）
    - 公開辞書: `075962b7dba3e37575e19dfdff932d8ebb070eb7085420f6d54bc670036ad0fe`
    - `mecari_worker`: `8d95853cb8bc0ac1d93a3b717b84d2205d6131b7b04ca236d6ac5c6d9bba3fa0`
    - `mecari_prons_pitch.bin`: `6ca3ca6343233bf4b853f37ec88de5b331ce6fd71e36b84e30372cb6b6e88281`
    - ブラインド連続トラック `blind/pairs.wav`: `6e1d3b0dbd84c93f2ca980185da494198c79707f4cb35d6c95f6aabd171716f4`

### 深刻度別の読み比較（両スタイル共通結果）

スタイル 0・スタイル 3 とも、5 条件の読みの一致・不一致件数は完全に一致した。各欄は「一致 / 不一致 / 代替除外」（評価 64 文、65 番除外）。C 区分の優劣（アクセント・無声化・間・自然さ）は人間聴取で判定する。

| 条件                | A（致命的誤読 21 文） | B（文脈・同形語等 21 文） | C（日常会話・韻律等 22 文） |
| ------------------- | --------------------: | ------------------------: | --------------------------: |
| `direct`            |            6 / 15 / 0 |                17 / 4 / 0 |                  22 / 0 / 0 |
| `standard-raw`      |            6 / 15 / 0 |                17 / 4 / 0 |                  22 / 0 / 0 |
| `standard-adjusted` |            15 / 6 / 0 |                17 / 4 / 0 |                  22 / 0 / 0 |
| `mecari-raw`        |            15 / 6 / 0 |                17 / 4 / 0 |                  21 / 1 / 0 |
| `mecari-adjusted`   |            20 / 1 / 0 |                17 / 4 / 0 |                  21 / 1 / 0 |

### 前処理・辞書の寄与と Mecari 本体の純差分

- **`direct` → `standard-adjusted`（共通前処理・辞書の効果）**:
    - 改善 9 件（すべて A 区分: `03` スラッシュ日付、`04`・`05`・`21`・`33` 分数、`06`・`07`・`32` 負号・温度、`08` 辞書登録語 `Sincromisor`）、悪化 0 件。WAV 差分は 9/64 文。
    - `direct` と `standard-raw` は全 64 文で読み・WAV ともに同一だった。
- **`standard-adjusted` → `mecari-adjusted`（前処理・辞書では直らず Mecari 本体で変化した差分）**:
    - **改善 5 件（すべて A 区分）**: `01`（`14:30`）、`02`（`14:30に集合です。`）、`25`（`10:00〜11:30`）、`26`（`2026-12-14`）、`28`（`2026/12/14`）。時刻・時刻範囲・ISO/スラッシュ年月日では標準解析が数字列挙になるのに対し、Mecari は時刻・日付として読み上げた。
    - **悪化 1 件（C 区分・文脈なし単独短文）**: `14`（`端が見える。` → `たんがみえる`）。一方、文脈付きの `43`（`テーブルの端が見える。`）は Mecari でも `はしがみえる` に一致した。
    - **不変不一致 5 件**: `11`（`夜道に人気がない。` → `にんき`）、`12`（`市場で魚を買う。` → `しじょう`）、`22`（`営業時間は9-17時です。` — 標準は「きゅうじゅうしちじ」、Mecari は「きゅうからじゅうしちじ」で範囲が伝わるが事前条件「くじ／くから」外のため不一致扱い）、`24`（`生物は冷蔵庫に入れてね。` → `せいぶつ`）、`50`（`こんな風に並べてください。` → `かぜ`）。
    - **WAV 差分**: 44/64 文で WAV が異なった（うち読み一致かつアクセント・無声化・間のみ異なる文をブラインド試聴へ抽出）。
    - 型番・ハイフン付き非負号（`34` `フェーズ-2に進みます。`、`35` `UTF-8で保存してください。`、`36` `チャプター-1から読むね。`、`37` `東京-大阪間...`）および未登録サービス名（`40` `GitHub`、`42` `VOICEVOX`）は、両調整あり条件で期待・許容範囲に一致した。

### ブラインド試聴パッケージと解除条件

- 非公開出力先 `work/private-artifacts/task-261214021435-analyzer-real-dialogue-quality/blind/` に 124 ペアの試聴パッケージを生成し、`blind-key.csv` と `blind-track.sha256` を `blind/` の外へ分離した。
    - 機械検証結果: 有効ペア 124 件、**同一 WAV ペア 0 件**。
    - 内訳: スタイル 0 が 62 件・スタイル 3 が 62 件、`standard-adjusted` 対 `mecari-adjusted` が 88 件・`direct` 対 `mecari-adjusted` が 36 件、選出分類は「読みの変化」54 件・「同じ読み・音声差」70 件。
- **聴取手順・ブロック解除条件**:
    1. 聴取者は `work/private-artifacts/task-261214021435-analyzer-real-dialogue-quality/blind/` の個別 WAV（`pairs/<対ID>_A.wav`, `_B.wav`）または連続トラック `pairs.wav` を聴取し、同ディレクトリの `ratings.csv` に回答を記入する（`blind-key.csv` は聴取完了まで開かない）。
    2. 回答後、リポジトリルートで `.venv/bin/python tasks/backend/task-261214021435-analyzer-real-dialogue-quality/artifacts/score_blind.py` を実行して対応表・原本 SHA-256 照合と集計を行う。
    3. 聴取結果と評価の限界を本 `task.md` に記録し、`npm run tasks:done` で完了させる。

### 確認結果（合成・機械比較・パッケージ生成段階）

- `artifacts/` 全 Python ファイルに対し `ruff check`、`ruff format --check`、`ty check` 通過。
- 650 件全件の HTTP 200・版識別子・ヘッダー・会話用調整・代替分離を `evaluate.py` で機械検証、ブラインド 124 ペアの同一 WAV 0 件を `build_blind.py` で機械検証。
- 検証用一時 VOICEVOX コンテナ（`sincro-eval-voicevox`、既存イメージ `ghcr.io/sincromisor/voicevox:latest` 利用）は合成後に停止・自動削除され、残存コンテナ 0 を確認した。
- 変更した Markdown に対し Prettier・`npm run tasks:check`・`npm run tasks:fixlinks -- --check` を実施した。
