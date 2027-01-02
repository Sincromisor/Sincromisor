# フロントエンドのページ構成

## 要約

- 現行フロントエンドは `main`、`auth`、`admin`、`simple-vrm`、`vrm360`、`looking-glass-vrm`、`motion-debug`、`pose-landmarker-spike`の8ページを通常ビルド対象にする。
- Babylon.jsの旧ページ（`simple`、`glass`、`character`、`character-glass`、`area360`、`single`、`double`）と関連実装・依存は削除済み。
- 生成元の起動処理は `sincromisor-frontend/src/pages/*`に集約し、Viteの経路別名で既存公開URLを維持する。
- ページ差分は起動項目、初期化処理、シーンの選択肢、ページ固有の設定に限定する。

## 対象範囲

- 対象
    - Vite MPAのページ分類
    - 現行 / 実験用の扱い
    - ページごとの設計確認入口
- 非対象
    - 個別UIコンポーネントの実装詳細
    - 旧形式ページの保守

## ページ一覧

分類の「実験用」も通常ビルドに含まれる。ビルド入力と公開URLの正本は [Vite設定](../../../sincromisor-frontend/vite.config.js) である。

| ページ                  | 生成元の起動処理                           | 公開URL                   | 分類   | 役割                                       | 主な確認文書                                                     |
| ----------------------- | ------------------------------------------ | ------------------------- | ------ | ------------------------------------------ | ---------------------------------------------------------------- |
| `main`                  | `src/pages/main/index.html`                | `/`                       | 現行   | 通常導線の入口                             | 本文「正式トップページ」                                         |
| `auth`                  | `src/pages/auth/index.html`                | `/auth/`                  | 現行   | Passkey認証・初回登録・自分のPasskey管理   | `architecture/passkey-auth-and-roles.md`                         |
| `admin`                 | `src/pages/admin/index.html`               | `/admin/`                 | 現行   | 管理者コンソール（メンバー・家族記憶管理） | `architecture/passkey-auth-and-roles.md`                         |
| `simple-vrm`            | `src/pages/simpleVrm/index.html`           | `/simple-vrm/`            | 現行   | 通常会話の正規ルート                       | `frontend/app-shell.md`, `frontend/character/overview.md`        |
| `vrm360`                | `src/pages/vrm360/index.html`              | `/vrm360/`                | 実験用 | 360表示実験                                | `frontend/character/overview.md`                                 |
| `looking-glass-vrm`     | `src/pages/lookingGlassVrm/index.html`     | `/looking-glass-vrm/`     | 実験用 | Looking Glass + VRM 1.0                    | `frontend/character/overview.md`                                 |
| `motion-debug`          | `src/pages/motionDebug/index.html`         | `/motion-debug/`          | 実験用 | Pose動作の変換 / IK調整                    | `frontend/character/motion.md`, `frontend/character/tracking.md` |
| `pose-landmarker-spike` | `src/pages/poseLandmarkerSpike/index.html` | `/pose-landmarker-spike/` | 実験用 | MediaPipe Pose性能検証                     | `frontend/character/tracking.md`                                 |

## ロゴとファビコン

トップページのヘッダー・フッターと[README](../../../README.md)の先頭見出しでは、[ロゴマーク](../../../sincromisor-frontend/public/favicon.svg)とロゴタイプ「アーチ」を横に並べた[共通のSVG](../../../sincromisor-frontend/public/logo.svg)を使う。代替テキストは「Sincromisor」とする。

採用した字形は[原案](../../images/logotype-concepts/05-arch.svg)の線幅を15に太くし、線端の丸みを抑えている。共通のSVGでは文字の線と線端に同じ `currentColor` を使う。暗い配色では文字を明るくし、背景が明るいトップページでは常に墨色で表示する。マークを変更したときは共通のSVGにも反映する。

白黒で使う場合は、頬紅を省いた[モノクロ版のSVG](../../../sincromisor-frontend/public/favicon-mono.svg)を利用できる。

全ページのファビコンにはロゴマークだけを使う。マークの変更時は、従来のパスから取得するブラウザー向けに [favicon.ico](../../../sincromisor-frontend/public/favicon.ico) も更新する。SVGから描画した16、32、48、64、128、256pxの透過PNGを一つのICOに収める。

## 開発時の起動とビルド

画面を編集するときは、リポジトリのルートから次を実行する。Viteの `/` でトップページ、`/simple-vrm/` で会話ページを確認できる。

```sh
npm --prefix sincromisor-frontend run dev
```

会話ページは同じオリジンの `/api/v1/RTCSignalingServer/config.json` から接続設定を取得する。Vite単体ではRTCのAPIを提供・転送しないため、この要求は404になる。

マイクの音声を往復させるときは、[RTCのローカルChrome動作確認](../../../sincromisor-server/sincro-rtc/README.md#ローカルchrome動作確認)に従い、ビルドしたフロントエンドをRTCから配信する。「入力音声を折り返す」を選ぶと、Consulや下流の音声サービスを起動せずに確認できる。

`npm run dev`と `npm run build`は前処理で `assets:prepare`を実行し、インストール済みの `@mediapipe/tasks-vision/wasm`から `public/mediapipe-wasm`を同期する。この配信先は生成物専用とし、手動の素材を置かない。コピーを一時領域で完了してから生成先を交換するため、古い素材・壊れたリンクを残さず、コピー元が不在なら既存の配信素材を保持して失敗する。開発環境のセットアップとDockerビルドも同じスクリプトを使う。単独で準備する場合は `npm --prefix sincromisor-frontend run assets:prepare`を実行する。

通常ビルドは次のコマンドを使う。`npm run typecheck && vite build`により型を確認し、ページ一覧の全ページを `sincromisor-frontend/dist/`に出力する。

```sh
npm --prefix sincromisor-frontend run build
```

### 対象ブラウザーとCSS

最低対象は最新版OBS Studioのブラウザーソースとする。[OBS Studio 33.0.0](https://github.com/obsproject/obs-studio/releases/tag/33.0.0)のCEF / Chromium 150を基準に、[Vite設定](../../../sincromisor-frontend/vite.config.js)の`build.cssTarget`を`chrome150`としている（2026-10-25参照）。旧OBS・旧ブラウザーは動作対象外とする。

[PostCSS設定](../../../sincromisor-frontend/postcss.config.js)はネスト展開とカスケードレイヤーの平坦化だけを行う。レイヤー順をセレクターの詳細度へ変換し、OBSが追加する低詳細度の通常CSSにアプリの指定が一律に負けることを防ぐ。開発・本番で同じ処理を使う。色・CSS変数などはブラウザーのネイティブ実装を使い、本番出力の圧縮とCSSの取り込みはViteへ委ねる。JavaScriptのビルド対象はViteの既定を使う。

ReactのJSX変換と開発時のFast Refreshは `@vitejs/plugin-react` のOxc経路を使う。SWC固有プラグインを必要としないため、別のSWC変換器は導入しない。根拠は[Vite公式プラグイン説明](https://vite.dev/plugins/)（2026-11-07確認）。

OBS更新時は同梱CEFの版を確認し、CSS対象を引き上げる際はトップ・起動前設定の広幅／狭幅での配置と操作を比較する。新しいCSS構文はCEFの対応を確認して採用する。他エンジンのブラウザーは、版の新しさだけで対応済みと判断しない。
追加CSSの通常の`dialog`指定はアプリの寸法・枠色を上書きせず、`!important`による明示指定は反映する。`npm run browser:test:css`は専用サーバーを起動・終了し、開発・本番の3ページと2画面幅で、OBS既定CSS・通常指定・`!important`・挿入位置の違いを[ブラウザーテスト](../../../sincromisor-frontend/tests/styles/obsCss.spec.ts)で確認する。

### 型検査だけを実行する

リポジトリルートまたは `sincromisor-frontend/`で `npm run typecheck`を実行すると、素材準備やViteビルドを行わず型検査だけを実行する。開発サーバーと並べて監視する場合は別端末でルートなら `npm run typecheck -- --watch`（`sincromisor-frontend/`なら `npm run typecheck:watch`）を起動し、Ctrl+Cで終了する。`npm run build`も同じ検査を必須とし、成功後にViteビルドへ進む。

## 正式トップページ

`/`と `/index.html`は、手を振るキャラクターの全身像と挨拶を中心にしたトップページである。広い画面では左右に「キャラクターと話す」「キャラクターになる」を配置し、狭い画面では画像の下に縦に並べる。返事を受け取る会話と自分の言葉の読み上げの違いを各入口で伝える。アイコン、見出し、説明、矢印の全体が一つのリンクになる。音声診断は独立した節にまとめ、ヘッドホンの注意とサンプル再生の用途を示す。

吹き出しは端末の現地時刻に合わせ、5時から「おはよう!」、11時から「こんにちは!」、17時から「こんばんは!」、23時から翌5時まで「おやすみ!」と表示する。`src/pages/main/greeting.ts`が次の切り替え時刻に更新し、非表示から戻ったときにも時刻を確認する。

各リンクから会話ページへ直接進む。通常の体験の入口は `/simple-vrm/?talkMode=chat`と `/simple-vrm/?talkMode=sincro`である。リアルタイム音声翻訳は `/simple-vrm/?talkMode=translate` へ直接進むか、`/simple-vrm/` の起動前設定で「リアルタイム音声翻訳」を選ぶ。音声診断は `/simple-vrm/?talkMode=echo`と `/simple-vrm/?talkMode=playback`を使う。トップでは選択状態を持たず、Reactの共通枠組み、RTC、機器取得を起動しない。

`simpleVrm/mainVrm.ts`は既知の5値（`chat`、`sincro`、`translate`、`echo`、`playback`）だけを初期設定として `bootstrap`へ渡す。明示的な初期化が機器利用可否を確認して設定を適用し、購読・アイコン復元を接続した後、OBS自動開始を判断する。保存した利用者設定をページ既定値より後、URL設定より前に復元する。未指定・不正値は保存値を使い、利用者は起動前設定で変更できる。保存単位は既知のページ識別子で、URLの末尾表記に依存しない。詳細は[保存と復元](setting-and-debug-ui/settings-design.md#保存と復元)を参照する。

360度表示、Looking Glass、GitHubへの導線を持つ。トップページのHTMLとCSSは `src/pages/main/`に置く。FAQ、画面幅への追従、フォーカス表示、動きを減らす設定に対応する。

トップページの見出しと挨拶はヒラギノ丸ゴシックを優先し、利用できない場合は本文と同じゴシック体を使う。本文の既定フォントはBIZ UDPGothicとする。未導入端末では共通の `fonts.css`に定義された、同梱のBIZ UDPGothic由来のサブセットを使う。

キャラクター画像は5〜6頭身を目安とするトゥーン調の全身像とし、大きな目、整理された髪の形、簡潔な服と陰影で親しみやすさを表す。ダークブラウンのボブ、オレンジの三角の髪留め、赤いオーバル型アンダーリムメガネ、細身の脚を特徴とする。メガネは目を縮小せずに掛ける。画像は背景と足元の影を持たない透過PNGとし、背景色はCSSで指定する。服装は白寄りの半袖シャツ、髪留めと同じオレンジの細めのネクタイ、ダークグレーの膝丈のラップ風スカート、足首の上に少し見える白いソックス、靴ひもを残したシンプルな白い薄底スニーカーとし、ヘッドホンは付けない。背景の円と足元の影はCSSで描き、画面幅にかかわらず全身を収める。

### 採用画像と更新方法

表示用画像は [character.png](../../../sincromisor-frontend/public/images/main/character.png)（1024×1536、RGBA）である。[home-character-source.png](../../images/home-character-source.png) は背景透過前の編集原本として文書用に保持し、アプリの配信対象には含めない。原本は `image_gen`による編集、透過版はローカル画像処理で作成した。

#### 採用につながった最終記録のプロンプト（原文）

ダークブラウンの髪・白寄りのシャツ・細身の脚を持つ画像に、次の編集を指示した。これはネクタイとソックスの調整時に保存された原文であり、メガネ追加後の完成画像を一度に生成するプロンプトではない。

```text
Use case: precise-object-edit. Edit the supplied full-body dark-brown-haired toon character with the white short-sleeved shirt. Make ONLY two very small changes: (1) Recolor the entire necktie, both knot and hanging blade, from charcoal gray to the SAME warm orange as the existing triangular hairclip, preserving the tie shape and restrained cel-shaded highlights/shadows. Match the hairclip orange exactly in the lit base color; do not recolor the hairclip. (2) Make the plain ivory socks just a tiny bit shorter: lower their top edges by about 10–15 percent of the currently visible sock shaft height, approximately one to two centimeters in character scale. Keep a small visible cuff above each shoe, still short crew socks, not hidden/no-show socks. Preserve absolutely everything else: rich dark brown bob hairstyle and hairclip, amber eyes, expression, face, approximately six-head-tall proportions, accepted slender legs, leg lengths, stance, waving hand and pose, near-white collared short-sleeved shirt and pocket, dark gray knee-length wrap-effect skirt, white and gray low-profile sneakers, clean simple toon illustration style, plain pale-peach background and grounding shadow. Do not change body or leg thickness, do not add accessories or headphones. Full figure visible from hair to soles, identical composition and image dimensions, no text, no UI, no watermark.
```

#### 完成画像に採用した追加指示

メガネ付き画像の生成指示は原文が保存されていないため、記録に残る指定内容を示す。

- オレンジのネクタイ幅をわずかに狭くする。
- 目を変えず、赤いオーバル型アンダーリムメガネを加える。
- 靴ひもを残し、スニーカーの装飾を減らす。

透過版はこの生成原本から背景と足元の影だけを取り除き、輪郭の背景色の混色を補正する。メガネの移動・補完は行わず、目とメガネ周辺の元画素を保持する。白い衣服・ソックス・靴の内部は不透明のままにする。

更新時は原本と上記の外見・指示を参照し、透過PNGを同じ表示用パスへ保存する。全身像と紹介カードが同じ画像を参照すること、明暗の背景で輪郭が自然であること、PC・スマートフォンで全身と顔の切り抜きが収まることを確認する。

## 責務

- 起動ファイル
    - `src/pages/*`配下に置き、ページ固有の初期化処理を呼ぶ薄い入口に保つ。
    - 生成元のディレクトリはcamelCase、公開URLは既存kebab-case経路を維持する。
    - `simple-vrm`のVRM項目は `src/pages/simpleVrm/mainVrm.ts`、3ページ共通のReactパネルと購読フックは `src/app/settings/react/*`に置く。
    - `vrm360` / `looking-glass-vrm`のReactパネルは各 `src/pages/<page>/react/*`に置き、通常アプリの共通枠組みへページ固有パネルの読込関数を渡す。3ページとも共通画面とページ初期化を先行し、常設設定の初回表示時にだけ対象のパネルを読み込む。
- Vite経路別名
    - devでは旧公開URLを `src/pages/*`のHTMLへ内部書き換えする。
    - ビルド後は `dist/pages/*/index.html`を `dist/<public-route>/index.html`へ移し、プレビュー / 配信URLを変えない。
- 起動元
    - 3つのVRMページのHTMLは `mainReact.tsx`だけを読み込む。各 `mainVrm*.ts`は配置済みDOM参照からページ固有の初期化を行う関数を公開し、独立したloadイベントは登録しない。
- 初期化処理
    - `app/bootstrap`の基底・派生初期化処理がページ既定値とシーンを選び、共通の開始・設定接続を行う。配置済みDOM参照の契約もアプリ層が持つ。
    - 全VRMページ（`simple-vrm`、`motion-debug`、`looking-glass-vrm`、`vrm360`）と透過の顔アイコン撮影は `WebGPURenderer` と `MToonNodeMaterial` に一本化している。描画方式の選択は `vrmRendererBackend.ts` に集約し、通常ブラウザーの `simple-vrm` / `motion-debug` はWebGPU優先（非対応時はWebGL 2へ自動移行）、OBS Studioのブラウザーソース（`window.obsstudio` 検出時）・`looking-glass-vrm`・`vrm360`・顔アイコン撮影は初回から `forceWebGL: true` のWebGL 2固定を選ぶ。実機比較や検証用途に限り、`?vrmForceWebGL=1` または `window.__SINCRO_VRM_FORCE_WEBGL__` で描画方式を固定でき、一般向け設定UIには露出しない。通常画面ではLooking Glassポリフィルを初期化しない。
- Reactによるアプリの共通枠組み
    - 共通UIを描画し、ページ差分はプロパティ / 制御処理選択肢へ閉じ込める。
- 開発者向けページ
    - `motion-debug`はAppShell / RTC / チャット / 起動前ダイアログを持たず、カメラ / 追跡処理 / VRM動作の変換の観測に限定する。
    - `motion-debug`は `?vrm=/characters/<file>.vrm`で公開 `characters/`配下のVRMを指定できる。指定がない場合や、異なるオリジン / `characters/`外のURLは `/characters/default.vrm`に戻す。
    - `motion-debug`は開発者向け表示画面としてライブ / 記録 / 再生 / 指標モードを持ち、記録済み動作ログの層状態、再生状態、`MotionMetricSummary`を同じ画面で確認する。
    - カメラ・固定動画・再生ログの入力切替と停止は、取得・追跡初期化・再生開始などの待機中も受け付ける。旧入力のストリームと動画資源を解放し、後着した成功・失敗は現在の追跡・再生・表示に反映しない。
    - Playwrightから使う `window.__SINCRO_MOTION_DEBUG__`はフロントエンド開発者用ツールの内部APIとして扱い、本番エンドポイント / JSON契約には含めない。
    - ページ制御処理は `MotionDebugApp`を共通窓口とし、VRM URL検証、カメラ / 固定データ由来、TrackerRuntime橋渡し、再生、指標 / QA、ウィンドウAPI接続、VRMシーン / 描画頻度を `src/pages/motionDebug/motionDebug*Runtime.ts`と関連モジュールに分ける。公開ウィンドウAPI名・引数・戻り値は `types.ts`の `MotionDebugApi`を正本にし、内部モジュール境界の都合で増減させない。

## 変更時の確認

- 新しい通常ページを追加する場合
    - Vite設定の `pageRouteAliases`へ入力名 `inputName`、生成元 `source`、公開位置 `publicPath`、開発URLの別名 `devRoutes`を1件追加する。ビルド入力・開発時の書き換え・出力HTMLの配置はこの定義から導出する
    - アプリの共通枠組み取り付け
    - 設定 / デバッグ利用可否
    - `documents/design/index.md`
- 実験用ページを通常導線へ昇格する場合
    - ビルド / 手動確認
    - 既知の制約
    - 設計文書の更新
- 旧形式を復活させる判断が必要な場合
    - ADRを追加して理由を明記する。

## 共通設定とページ固有の操作

3つのVRMページは、起動前の概要・詳細と常設の共通5分類を共有する。Looking Glassの設定・状態・開始停止は対応ページの常設設定に専用分類として追加する。通常の「体験」や「画面・保存」は維持し、通常ページにLooking Glassの状態は表示しない。VRM選択は起動前に置き、常設設定から現在モデルの確認と起動前設定への復帰ができる。

## 初期設定への復帰

共通の3ページの設定画面から全ページの保存設定とVRMを初期化できる。この操作に限り `talkMode`を解除して同じページを再読込し、その他のクエリーとハッシュは保つ。通常起動のURL優先とOBS自動開始は維持する。削除対象と失敗時の扱いは[全設定の初期化](setting-and-debug-ui/settings-design.md#全設定の初期化)を参照する。

## 参照

- `documents/design/frontend/app-shell.md`
- `documents/design/archive/legacy-flat/frontend_ui.md`
- `documents/design/archive/legacy-flat/frontend_migration_react.md`

## 開始前のデータ利用

開始前の概要・詳細では、ヘッダーの「トップへ戻る」の隣に「データの扱いについて」を置く。音声の送信・認識データと会話履歴のサーバー保存、カメラ映像のブラウザー内追跡、VRM・設定のブラウザー保存は、この操作で開く共通モーダルにまとめ、本文や各タブには繰り返し表示しない。説明は選択中の体験に応じて切り替える。閉じるボタン・Esc・背景クリックで元の画面へ戻り、開いた操作へフォーカスを戻す。機器権限の拒否案内は設定画面に残す。概要の「カメラを使う」で追跡とカメラ選択を無効化でき、開始せずトップへ戻る導線を維持する。

## 会話履歴の閲覧

右側ツールメニューの「会話履歴」から保持中の会話30件を時系列で開ける。設定・診断とは同時表示せず、マウス・タッチ・キーボードで本文をスクロールする。末尾では新着へ追従し、過去を閲覧中は発話IDと表示位置を保つ。保持上限で発話が消えた場合も、残る発話の位置を保つ。「最新へ」で追従に戻す。モデルアイコンと同一IDの本文更新を共有し、履歴の永続保存は追加しない。

リアルタイム音声翻訳では、翻訳音声を既存のテロップと会話履歴に同期させる。カメラ追従中も口形は受信した翻訳音声に合わせる。右上の操作から話し終えて残りの翻訳を受け取ってから終了できる。
