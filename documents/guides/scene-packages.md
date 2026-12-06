# 自分の背景を追加する

通常の会話画面（simple-vrm）の「画面・保存」で背景を選べる。自分だけで使うときはZIPをブラウザーに取り込む。ほかの利用者にも配布したいときは、同じZIPの中身を管理者に渡す。

## 静止画の背景を作る

1. [午後の部屋の作例ZIP](../../sincromisor-frontend/public/scene-examples/afternoon-room.zip)を展開する。中には `scene.json` と `room.webp` がある。
2. `room.webp` を自分の静止画に差し替える。PNGを使う場合は、例えば `room.png` として保存し、次の `image` も同じ名前にする。
3. `scene.json` の `id` と `label` を変更する。`id` は保存用の識別子、`label` は設定欄に出る名前。

```json
{
    "version": 1,
    "id": "my-room",
    "label": "自分の部屋",
    "art": { "kind": "image", "image": "room.webp" }
}
```

4. `scene.json` と画像をまとめてZIPにする。ZIPを開いてすぐ `scene.json` が見える階層にする。親フォルダーやOSが作る補助ファイルは含めない。
5. 「画面・保存」の「個人背景を追加（ZIP）」でファイルを選ぶ。追加した背景を「シーン」から選ぶとプレビューと会話画面に反映される。同じブラウザーで再読み込みしても選択は保持される。
6. 取り除くときはその個人背景を選び、「選択中の個人背景を削除」を押す。変更版を同じIDで登録する場合も、先に旧版を削除する。元のZIPは手元に保管できる。

管理者は `scene.json` と画像をID名のディレクトリに置き、配布一覧へ登録する。個人版と配布版に同じIDを使っても別々に選べる。[全利用者への配布手順](network-deployment.md#会話用の背景を全利用者に配布する)

## 月・天候・採光が変わる背景を作る

[標準の窓辺の定義と素材](../../sincromisor-frontend/public/images/scenes/)を元にする。定義の `art.months` に1月から12月の窓外画像を並べる。`room`、`low`、`middle`、`high` は、同じ構図で窓を透過させた室内画。差し替えると、月・時刻に応じて日差しが変わる。`rich` に見た目重視の画像、`light` に軽さ重視の画像を指定する。窓の位置が違う絵では `inset` と `anchor` も合わせる。雨・雪の粒には繰り返し可能な透過画像を使う。

ID・画像名・サイズなどの制限は[背景シーンのパッケージ形式](../design/frontend/scene-packages.md)を参照する。

### 朝焼け・夕焼けを描き分ける

[標準の窓辺の定義](../../sincromisor-frontend/public/images/scenes/scene.json)では版2の `art.timeline` を使う。朝と夕方の専用原画は、昼の原画と同じ構図・窓枠の透過位置で作る。空だけの絵を `sky` に指定すると、月別の枝葉を残しながら雲や空の色を変えられる。[朝・昼・夕・夜の表示例](../images/window-day-cycle.webp)

例えば次の配列を `art.timeline` に入れると、日の出から30分後と日没時に空の色を指定できる。昼と夜の時点では標準の色へ戻る。

```json
[
    { "at": 0 },
    { "at": { "event": "sunrise", "offset": 30 }, "skyColor": "#f4c7c0" },
    { "at": 720 },
    { "at": { "event": "sunset", "offset": 0 }, "skyColor": "#ef976d" }
]
```

1時間ごとに描き分けたい場合は、`at` に0、60、120、…、1380を指定する。色だけを変える時点に画像は不要。同じ原画を参照する場合はZIPにも1枚だけ入れる。
