# 窓のある部屋パッケージを作る

## 目的と前提

室内画と窓外の景色を分離し、月別の景色・日差し・雨や雪・朝夕の空と照明変化（`timeline`）を備えた背景パッケージを作る手順である。ZIP の圧縮・会話画面への登録・一般的な形式エラーの確認は [静止画1枚で背景を作って会話画面に追加する](scene-background-image.md#2-zip-にまとめて会話画面へ登録する) と共通する。

完成例は [湖畔の部屋の素材と設定](../../sincromisor-frontend/public/scene-packages/lakeside-room/) および [朝・昼・夕・夜の比較](../images/window-day-cycle.webp) を参照する。

## 1. 最小 2 枚の画像で窓を合わせる

空のフォルダーへ、ガラス部分だけを透過させた室内画と、窓外の景色の 2 枚を用意する（作例: [window-room.webp](../../sincromisor-frontend/public/images/scenes/window-room.webp) と [window-month-03.webp](../../sincromisor-frontend/public/images/scenes/window-month-03.webp)）。

同じフォルダーへ最小の `scene.json` を UTF-8 で保存する。

```json
{
    "version": 1,
    "id": "my-window",
    "label": "わたしの窓辺",
    "art": {
        "kind": "window",
        "months": "window-month-03.webp",
        "room": "window-room.webp",
        "aspect": 1.7768331562167907,
        "anchor": 0.12,
        "inset": [0, 0.77, 0.15, 0.06]
    }
}
```

- `aspect`: 室内画の「幅 ÷ 高さ」（`0.1`〜`10`）。
- `inset`: 原画の外縁からガラス全体を囲む長方形までの余白比を **上・右・下・左** の順で指定する（各 `0`〜`1`、上下合計・左右合計とも `1` 未満）。
- `anchor`: 縦長画面で左右を切り抜く横方向基準（`0` 左端〜`0.5` 中央〜`1` 右端）。
- `months` に 1 ファイルのみ書いた場合は 12 か月共通になり、日差し・降水・`timeline` を省略しても標準の明暗変化が適用される。

基準の室内画は強い日差しを描き込まず柔らかい拡散光で描き、ガラス透過マスクを共通利用すると時間帯別の室内画でもズレが出ない。

## 2. 季節・日差し・雨雪・軽量画像を追加する

必要な項目だけを `art` に追加する。

- **月別の景色（`months`）**: `"default"` と差し替える月（`"1"`〜`"12"`）のオブジェクト、または 1〜12 月の 12 要素配列で指定する。
- **日差し（`sunlight`）**: 1 枚のファイル名、または太陽高度（`0`〜`90` 度）と画像の配列で指定する（全室内画で窓枠・透過位置を `room` と揃える）。
- **雨・雪（`rain`・`snow`）**: 透明背景のシームレス静止画（作例: [window-rain.webp](../../sincromisor-frontend/public/images/scenes/window-rain.webp)、[window-snow.webp](../../sincromisor-frontend/public/images/scenes/window-snow.webp)）を指定する。
- **軽量版画像**: `room`・`sunlight`・`timeline[].room` は文字列の代わりに `{ "rich": "room.webp", "light": "room-small.webp" }` を指定できる。

## 3. 朝夕の時間帯演出（`timeline`）を追加する

`timeline`（1〜64 区間）で日の出・日没や指定時刻に応じた空・室内画・照明補正を追加できる。

```json
"timeline": [
    {
        "from": "sunrise-15m",
        "to": "sunrise+45m",
        "fadeIn": 60,
        "fadeOut": 75,
        "sky": "window-dawn-sky.webp",
        "room": "window-dawn.webp",
        "brightnessOffset": 0.15,
        "lampOffset": -0.1
    }
]
```

| 項目                             | 内容                                                                        |
| -------------------------------- | --------------------------------------------------------------------------- |
| `from`・`to`（必須）             | `"HH:MM"`（日付跨ぎ可）または `"sunrise"` / `"sunset"` ± 分数（720 分以内） |
| `fadeIn`・`fadeOut`              | 前後のフェード時間（`0`〜`720` 分、省略時 `0`）                             |
| `sky`・`room`                    | 空の画像・室内画（色や明るさのみ調整する場合は省略可）                      |
| `skyColor`・`keyColor`           | 空光色・人物主光色の `#RRGGBB` 指定                                         |
| `brightnessOffset`・`lampOffset` | 室内の明るさ・室内灯の相対補正（`-1`〜`1`）                                 |

空と室内それぞれで重みが正の区間のうち配列末尾から最大 2 枚が合成されるため、下の絵を残したい場合はフェード区間が 3 重にならないように時刻を離す。登録後は会話画面の設定で時刻（6/12/18/22 時）・月・雨雪・「軽さ重視」を切り替えて確認する。
