# 実会話の読み・聴感比較

## 目的

[固定例文](cases.csv)の64評価文と65番の代替対照を、同じVOICEVOX・話者・会話用合成設定で5条件比較する。前回の24評価文に実会話で出現する数値、略語、文脈付き同形語、句分割を加えた。出現頻度を推定した標本ではないため、実会話全体の誤読率の推計には用いない。

| 条件              | 解析先               | 前処理規則・辞書 |
| ----------------- | -------------------- | ---------------- |
| direct            | VOICEVOX直接         | なし             |
| standard-raw      | 独立サービス・標準   | なし             |
| standard-adjusted | 独立サービス・標準   | あり             |
| mecari-raw        | 独立サービス・Mecari | なし             |
| mecari-adjusted   | 独立サービス・Mecari | あり             |

全条件で前後無音各0.1秒、句末休止0.1秒、48kHzモノラル16ビットの完全WAVを用いる。例文1行を1合成単位とする。52〜53と54〜55は `SpeechPhrases` で分割される先頭句・後続句に対応する。

## 合成と検証

[解析サービスの準備手順](../../../../documents/design/backend/services/japanese-analyzer-mecari.md)に従い、現在のソースからワーカーをビルドし、モデルを用意する。[音声合成エンジン](../../../../documents/design/backend/services/voice-synthesizer.md#合成エンジン)をループバックで利用できる状態にし、解析用ポート18081を空ける。

リポジトリルートで実行する。

```sh
art=tasks/backend/task-261214021435-analyzer-real-dialogue-quality/artifacts
uv run --group japanese-analyzer --group voice-synthesizer python "$art/compare.py" --port 50021 --styles 0,3
uv run --group japanese-analyzer --group voice-synthesizer python "$art/evaluate.py"
```

- `compare.py` は各方式の実サービスを順に起動し、既定のスタイル0・3で各65文、計650件を実合成する。副スタイルも全件とする。スタイル0を先頭にして `--styles 0,2` のように変更できる。実際の話者名・スタイル名は `/speakers` から取得する。所要時間は使用環境に依存し、各条件の経過秒をログに出す。
- ワーカー・モデルの既定パスは `work.agents/mecari-build/mecari_worker` と `work.agents/mecari-models/mecari_prons_pitch.bin` で、`--worker` と `--model` で指定できる。辞書は[公開固定辞書](../../../../sincromisor-server/speech-recognizer-nemo/tests/fixtures/proper_nouns.csv)を使う。合成前後で入力・実装・モデルのハッシュを照合する。
- 原本には各クエリの実HTTP状態、生JSON、解析状態、生クエリと会話用調整後クエリ、解析ヘッダーの値、WAVのSHA-256を記録する。directは解析サービスのヘッダー・状態が存在しないためnullを保存する。解析版は辞書・規則・モデルの設定から期待版を求めて照合する。
- `evaluate.py` は完了印、全件の原本・ハッシュ・HTTP状態・版・会話用調整を照合して `summary.json` と `summary.md` を公開成果物として出力する。65番の代替対照は読みの採点外とし、評価文で代替が発生した場合もその文を当該条件と方式間の一致判定から除外して明示する。WAV同一・差分件数は物理的な音声同一性の集計で、代替分も含む。65番のWAV同一性はJSONに別記する。

## 読みの評価基準

- 期待読み・許容読みは合成前に固定し、許容読みを `|` で区切る。モーラ表記をひらがなに変換し、長音を直前母音へ展開して、お段＋うとえ段＋いの長音表記を揃える。助詞は該当位置の異表記をCSVに明記する。促音・撥音、数値、単位、子音の違いは保持する。
- Aは意味を左右する数値・固有名詞など、Bは文脈・語彙に依存する読み、Cは主に聴感の差を見る日常会話などとする。各区分の一致・不一致・代替除外を別々に示す。Cの読みの不一致も記録し、アクセント・無声化・自然さの判定は聴取で行う。
- 改善は不一致から一致、悪化はその逆。不変不一致には別の誤読への変化も含む。差分はスタイルごとに算出し、特に direct → standard-adjusted で標準解析に対する辞書・規則の寄与を、standard-adjusted → mecari-adjusted で調整あり同士の差を確認する。モード別の前処理置換先が異なる場合があるため、適用規則IDも併せて確認する。

## ブラインド試聴

```sh
uv run --group japanese-analyzer --group voice-synthesizer python "$art/build_blind.py"
```

- 両比較方式で読みが変化した全候補と、standard-adjusted 対 mecari-adjusted で読みが同じ音声差の全候補を抽出する。代替・対照・SHA-256同一ペアを除外する。両種類の差分と2スタイル以上の候補が揃うことを確認する。音声差にはアクセント・無声化・間・その他の合成差が含まれ得る。
- 聴取者には非公開原本内の `blind/` だけを渡す。無作為な順序の個別WAV（`pairs/<対ID>_A.wav`、`_B.wav`）と連続トラック `pairs.wav` がある。同じ対の間隔は0.5秒、次の対までは2秒。開始秒は `ratings.csv` に記載する。
- 聴取者は `ratings.csv` の各観点に `A`、`B`、`差なし`、`判断保留`、`対象外` のいずれかを記入する。疑問文末など該当しない観点は対象外とする。備考は自由記入。対ID、入力、スタイル、開始秒の固定欄は文字列として保持する。評価者が複数の場合は回答CSVを個別に保存する。
- 回答後に `score_blind.py` を実行する。方式対応表、個別WAV、連続トラックの全区間、原本SHA-256、回答の全行を検証し、比較方式・スタイル・選出分類・観点ごとの投票を非公開の `blind-score-<回答SHA-256先頭16桁>.json` に保存する。別の回答を集計する場合は `--ratings <回答CSV>` を指定する。聴取完了と実回答の確認は人間が行う。

```sh
uv run --group japanese-analyzer --group voice-synthesizer python "$art/score_blind.py"
```

## 成果物の保存先

非公開原本は `work/private-artifacts/task-261214021435-analyzer-real-dialogue-quality/` に所有者限定の権限で保存する。既存出力がある場合は合成を拒否する。明示的に `--force` を指定した場合は既存ディレクトリを同じ非公開領域の別名へ退避して新規合成する。聴取パッケージと回答結果の上書きも拒否する。

方式対応表 `blind-key.csv` と連続トラックのハッシュ `blind-track.sha256` は `blind/` の外で保管する。公開領域には固定CSV、スクリプト、集計と入力・原本のSHA-256、再現手順のみを置く。[公開範囲](../../../publication-boundary.md)に従う。
