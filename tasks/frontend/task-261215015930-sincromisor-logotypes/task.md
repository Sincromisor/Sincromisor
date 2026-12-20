# Sincromisorのロゴマークに合わせたロゴタイプを5案作成する

## 目的

「シンプルかつ洗練された、色褪せないかわいさ」を軸に、[カラーのマーク](../../../sincromisor-frontend/public/favicon.svg)と[モノクロのマーク](../../../sincromisor-frontend/public/favicon-mono.svg)に似合う文字の形を比較する。候補の作成までとし、使用中のマークや画面は変更しない。

## 完了条件

- [x] 字形の異なる5案を、カラーとモノクロの透過SVGで用意する。
- [x] 各案にマークを添え、縮小したときの見え方も一覧で確認できるようにする。

## ロゴタイプ案

![Sincromisorのロゴタイプ5案。左はカラー、右はモノクロの縮小表示](../../../documents/images/logotype-concepts/comparison.png)

| 案          | 文字の特徴                                                          | カラー                                                                 | モノクロ                                                                      |
| ----------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| 01 ほほいろ | 丸い線で描き、二つの「i」の点に頬の色と帽子の傾きを取り入れた。     | [カラー版](../../../documents/images/logotype-concepts/01-blush.svg)   | [モノクロ版](../../../documents/images/logotype-concepts/01-blush-mono.svg)   |
| 02 しずく   | 縦線と横線の太さに差をつけ、「c」と「r」の先を丸めた。              | [カラー版](../../../documents/images/logotype-concepts/02-classic.svg) | [モノクロ版](../../../documents/images/logotype-concepts/02-classic-mono.svg) |
| 03 リボン   | 太い丸文字の最初の「i」に、帽子と同じ角度でリボンを添えた。         | [カラー版](../../../documents/images/logotype-concepts/03-bow.svg)     | [モノクロ版](../../../documents/images/logotype-concepts/03-bow-mono.svg)     |
| 04 そよ風   | 大きく弧を描く「S」に、軽く右へ傾けた手書き風の続き文字を合わせた。 | [カラー版](../../../documents/images/logotype-concepts/04-pen.svg)     | [モノクロ版](../../../documents/images/logotype-concepts/04-pen-mono.svg)     |
| 05 アーチ   | 大文字で字間を広めに取り、「M」の肩を二つのアーチにした。           | [カラー版](../../../documents/images/logotype-concepts/05-arch.svg)    | [モノクロ版](../../../documents/images/logotype-concepts/05-arch-mono.svg)    |

## 確認結果

全10点を `xmllint` で検査した。文字はパスと円で描き、フォントに依存しない。Chromeでマークと並べて表示し、表記と字間を確認した。04の続き文字は縮小すると「r」の輪がつぶれやすい。

マークか文字を変更した場合は、カラーはマーク幅116px、文字幅556px、モノクロはマーク幅44px、文字幅211pxで横に並べ、比較画像を更新する。
