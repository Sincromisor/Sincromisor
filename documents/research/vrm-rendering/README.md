# 3D描画基盤の全面刷新に向けた調査と提案

調査日・外部資料の参照日　2026年12月12日

調査対象　Sincromisor `255369fe6`、Three.js r187、three-vrm 3.5.5

## 目的と結論

ブラウザーでVRMキャラクターと会話する場面と、利用者の表情や姿勢をキャラクターに反映する場面を対象に、描画の滑らかさと動作への追従性を改善するための刷新方針を示す。
本報告は技術選定の提案であり、[現行のキャラクター設計](../../design/frontend/character/overview.md)と通信契約は変更しない。

**Three.jsとthree-vrmを継続し、動作計算、VRMへの適用、描画、品質制御を分離する。** 通常画面でWebGPUとThree.js Shading Language（TSL）を試し、実機で利点を確認できた表示先から採用する。
現行のWebGL 2でも試せる解像度制御と重複計算の削減を先行させる。

**Looking Glassを起動できる2ページは、プレビューからWebGL 2に固定する。** ただし、Chromeの標準XR機能とLooking Glassのセッションが衝突する場合がある。[併用条件と迂回策](#looking-glassとwebgpuの併用条件)を先に確認する。

判断の根拠は次の3点にある。

- 同梱の2モデルでは、輪郭線の描画が現行の描画三角形数の約半分を占めた。輪郭の見え方を保ちながら負荷を調整できる余地がある。
- 現行の依存関係ではWebGPU用材質の読み込みに失敗した。three-vrm 3.6.1を使うと、新レンダラーのWebGL 2経路で両モデルを表示できた。
- 今回はネイティブWebGPUでの処理時間を測定できていない。新レンダラーの採用判断には、同じ画質での描画時間と追従遅延の比較が残る。

## 現行実装と改善の余地

[依存関係の固定値](../../../package-lock.json)と以下の処理を確認した。

| 対象                                                                                                | 現行の処理                                                      | 刷新時に検討すること                                   |
| --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------ |
| [シーン](../../../sincromisor-frontend/src/character/scene/vrmScene.ts)                             | 透過とアンチエイリアスを有効にし、端末のピクセル比を適用する    | UIと独立して3D描画の画素数を制御する                   |
| [キャラクター管理](../../../sincromisor-frontend/src/character/vrmCharacter/vrmCharacterManager.ts) | 描画ごとに動作入力の取得、姿勢変換、合成、表情、VRM更新を進める | 観測が変わったときの計算と、時間経過に伴う補間を分ける |
| [シーンの切り替え](../../../sincromisor-frontend/src/character/scene/conversationScenes.ts)         | 標準室内、上半身の落ち影、窓辺、OBS透過などを切り替える         | 画質を比較する条件をシーンごとに固定する               |
| [顔の陰影](../../../sincromisor-frontend/src/character/scene/vrmFaceShading.ts)                     | `instanceof MToonMaterial`で肌の材質を選ぶ                      | 新旧両方の材質で作者設定の保存と復元を可能にする       |
| [顔アイコンの撮影](../../../sincromisor-frontend/src/character/vrmCharacter/vrmFacePortrait.ts)     | 必要時に専用の`WebGLRenderer`で候補モデルを描く                 | 新材質での撮影と失敗時の内蔵画像への切り替えを確認する |

開始時からキャラクターが無効なら、[初期化処理](../../../sincromisor-frontend/src/app/bootstrap/sincroVrmInitializer.ts)はシーンを作らない。
開始後に非表示へ切り替えた場合は、モデルと床影を隠しても更新ループが続く。通常画面では非表示中に省ける処理を特定し、復帰時の時間差による姿勢の跳びを防ぐ。360度動画やXRでは背景と視点の更新を継続する。

## 同梱モデルの調査

### モデルの構造

[同梱VRM](../../../sincromisor-frontend/public/characters/)を解析し、現行と同じ順序で`removeUnnecessaryVertices`、`combineSkeletons`、`combineMorphs`を適用した。
元の三角形数はファイル内の各プリミティブのインデックス数から、頂点数は読み込み後の各メッシュの位置属性から求めた。

| 指標                                          |   `default.vrm` | `aoi-1.0.7.vrm` |
| --------------------------------------------- | --------------: | --------------: |
| 元の三角形数                                  |          36,470 |          26,303 |
| 頂点数（処理前 → 処理後）                     | 24,951 → 24,951 | 54,367 → 20,141 |
| 骨格数（処理前 → 処理後）                     |           3 → 1 |           3 → 1 |
| 対象メッシュごとのモーフ数（処理前 → 処理後） |         57 → 14 |         57 → 14 |
| 揺れ物のジョイント数                          |              79 |             117 |
| 内蔵画像をRGBA8で展開した場合の概算           |        85.3 MiB |        96.8 MiB |

画像の概算は全内蔵画像の幅と高さの積を合計し、1画素4バイトで換算した。実際の使用範囲、共有、圧縮、縮小画像の列は考慮していない。GPUメモリの実使用量は別途測る必要がある。
骨格とモーフの統合は両モデルですでに効果があり、頂点削減の効果はモデルごとに異なる。

### レンダラーと輪郭線の比較

Chrome 159の独立した比較ページで、同じモデル、構図、照明を使って輪郭線の有無を切り替えた。
表の各セルは**1フレームの描画命令数 / 描画三角形数**を示す。両列とも実際の描画APIはWebGL 2である。

| モデル          | 輪郭線 | 現行の`WebGLRenderer` | `WebGPURenderer`のWebGL 2経路 |
| --------------- | ------ | --------------------: | ----------------------------: |
| `default.vrm`   | あり   |           18 / 68,692 |                   19 / 68,693 |
| `default.vrm`   | なし   |           12 / 35,758 |                   13 / 35,759 |
| `aoi-1.0.7.vrm` | あり   |           16 / 52,274 |                   19 / 52,607 |
| `aoi-1.0.7.vrm` | なし   |            9 / 26,303 |                   12 / 26,636 |

現行で輪郭線を省くと、描画三角形数はそれぞれ約48%、約50%減った。髪や衣服の境界も薄くなったため、顔や髪の輪郭を残し、衣服や遠景から省略する案を優先する。
この割合は頂点や画素の処理時間、フレームレートの改善率には換算できない。

新構成の描画命令数は両モデルで増えた。材質とライブラリの版も同時に変わるため、増加の原因は特定していない。次の比較ではthree-vrm 3.6.1と従来レンダラーの組み合わせも加える。

### 再現条件

1. Three.jsはr187に固定する。現行側はthree-vrm 3.5.5の標準材質、新構成は3.6.1の`MToonNodeMaterial`を使う。新構成では`forceWebGL: true`を指定し、初期化完了を待つ。
2. 各モデルに前節の最適化を適用し、`vrm.update(1 / 60)`で1回進める。キャラクター単体を透過背景、影なし、アンチエイリアスあり、270×270画素で描く。
3. 縦画角30度の透視カメラを使う。正規化した頭のボーンの高さから0.05を引いた値を`h`とし、`(0, h, 1.08)`から`(0, h, 0)`を見る。平行光は位置`(-3, 4, 3)`、色`0xffedd3`、強度1.7、環境光は色`0xeaf1ff`、強度1.1とする。
4. `compileAsync`の完了後に統計をリセットして描画する。次に`isOutline`が真の材質だけを非表示にし、同様に描く。各回の`renderer.info.render`から、現行は`calls`、新構成は`drawCalls`、両方で`triangles`を読む。

これは静止時の描画量を比較する試験である。実際の会話、追跡、背景、落ち影、複数視点を含むアプリ全体の性能は測定していない。

## 描画技術の選定

### WebGPUへの移行条件

[Three.jsの移行ガイド](https://threejs.org/manual/pages/webgpurenderer)によると、`WebGPURenderer`はWebGPUとWebGL 2に対応する。TSLで材質を記述すると、描画先に応じてWGSLまたはGLSLへ変換される。
既存の`ShaderMaterial`や`onBeforeCompile`による変更はそのまま利用できず、シーンによっては従来のレンダラーが速い場合もある。

[three-vrmの導入手順](https://github.com/pixiv/three-vrm#use-with-webgpurenderer)に沿って、[VRMローダー](../../../sincromisor-frontend/src/character/vrmCharacter/vrmModelLoader.ts)の材質を切り替える場合を調べた。

- three-vrm 3.5.5では`@pixiv/three-vrm/nodes`が要求する`transformedNormalView`をr187の`three/tsl`が公開しておらず、読み込みに失敗した。現行のWebGL描画には影響しない。
- [three-vrm 3.6.1](https://github.com/pixiv/three-vrm/releases/tag/v3.6.1)を使った一時環境では読み込み、モデル更新、WebGL 2での描画が両モデルで成功した。`TempNode`の非推奨警告は残った。
- 自動選択でもWebGPUアダプターを取得できず、WebGL 2に切り替わった。新レンダラー内部の切り替えと、従来の`WebGLRenderer`へ戻す操作は区別する。
- [MToonの落ち影に関する報告](https://github.com/pixiv/three-vrm/issues/1912)では、影の部分に作者の陰色が反映されず暗くなる差が指摘されている。今回の影なし比較では判定できない。[上半身の落ち影](../../../sincromisor-frontend/src/character/scene/vrmUpperBodyShadows.ts)と窓辺の肌の陰影を別に確認する。

### 他の選択肢

| 候補                       | 判断                                             | 判断を見直す条件                                                                                                                      |
| -------------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| Three.jsと従来のWebGL 2    | 比較基準と互換経路に残す                         | 新経路で必要な表示と復旧を確認できた場合                                                                                              |
| Babylon.js                 | VRM対応と既存資産の移植負担から見送る            | [調査したローダー](https://github.com/virtual-cast/babylon-vrm-loader)で未完了のVRM 1.0対応を含め、表情・制約・揺れ物を再現できる場合 |
| React Three Fiber          | シーンの宣言的な構築が必要になった段階で検討する | Reactと3Dシーンの同期が保守上の主な負担になった場合                                                                                   |
| Rustとwgpu、独自WebGPU実装 | 材質、VRM、XRの再実装範囲が広く、初期案から外す  | 計測で特定した処理に既存の描画基盤では解消できない制約がある場合                                                                      |

## 推奨する構成

現在の`VRMScene`の派生クラスに集まっている背景、カメラ、出力先の違いを個別に選べるようにする。図は処理の責務とデータの流れを示す。各処理を別スレッドにするかは計測後に決める。

```mermaid
flowchart LR
    input[会話状態・追跡結果] --> motion[動作計算・姿勢合成]
    motion --> pose[時刻付きの姿勢と表情]
    pose --> avatar[補間・VRMへの適用]
    avatar --> render[描画]
    world[背景・照明・カメラ] --> render
    render --> output[通常画面・OBS・XR]
    render --> metrics[性能計測]
    motion --> metrics
    metrics --> quality[品質制御]
    quality --> render
    quality --> world
```

### 動作と描画の時間を分ける

- **観測時**に姿勢や手の特徴量を更新する。モデル固有の計測結果はモデル交換まで再利用し、同一入力に対して繰り返す計算を特定する。
- **描画時**に姿勢の補間、追跡喪失からの復帰、視線、まばたき、口形、揺れ物を進める。状態を持つIKや角速度制限は、更新間隔を変えたときの動作を検証してから分離する。
- **会話時**は[口形の制御規則](../../design/frontend/character/motion.md)を維持する。`telop_ch`のモーラや母音の期限を姿勢推論の頻度に合わせて遅らせない。
- **再生時**は単発描画に指定された時刻を保つ。ライブ入力の遅延は同じ時計で測り、映像内の時刻と`performance.now()`を直接差し引かない。

### 描画資源と表示先を分ける

初期化、モデル交換、停止、復旧を描画基盤で管理する。新しいモデルの材質と描画準備が完了するまで以前のモデルを保持し、交換成功後に古い資源を解放する。
初期化失敗やデバイス喪失時には、選択中のモデルと設定を使って描画経路を再構築する。通常・XRの継続描画は引き続き`setAnimationLoop`に委ねる。

| 表示先                                                                                                   | 移行方針                                                                                                                                                      |
| -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 通常画面・モバイル                                                                                       | 内部解像度を調整できるようにし、新旧の描画経路を比較する                                                                                                      |
| OBS                                                                                                      | [対象ブラウザー](../../design/frontend/pages.md#対象ブラウザーとcss)で透過、色、輪郭、長時間の安定性を確認する。出力品質を固定できるようにする                |
| [360度動画](../../../sincromisor-frontend/src/character/vrm360/vrm360Scene.ts)                           | 動画の更新に合わせて照明情報を再計算し、カメラとキャラクターは独立して更新する                                                                                |
| WebXR・[Looking Glass](../../../sincromisor-frontend/src/character/lookingGlass/lookingGlassVrmScene.ts) | [利用中のライブラリ](https://github.com/Looking-Glass/looking-glass-webxr)が検証しているWebGL経路を維持し、実機で視点、開始・終了、通常画面への復帰を確認する |

## Looking GlassとWebGPUの併用条件

過去の履歴では、VRM 1.0対応時の`2a9edd9a5`でWebGPU用の`MToonNodeMaterial`がコメントとして追加され、`34ecd0aac`で削除されていた。Looking Glassを理由にWebGPUを見送ったと明記した記録は確認できなかった。

### 出力先をページの起動時に選ぶ

| ページ                                                                                                   | 推奨する描画経路                               | 理由                                                       |
| -------------------------------------------------------------------------------------------------------- | ---------------------------------------------- | ---------------------------------------------------------- |
| [通常画面](../../../sincromisor-frontend/src/app/bootstrap/sincroVrmInitializer.ts)                      | ブラウザーではWebGPUを試行、OBSでは当面WebGL 2 | Looking Glassの開始処理がない。OBSは透過出力を別途検証する |
| [Looking Glass専用](../../../sincromisor-frontend/src/app/bootstrap/sincroLookingGlassVrmInitializer.ts) | 従来の`WebGLRenderer`と標準のMToon             | 同じ描画器でプレビュー、立体表示、停止後の復帰を扱う       |
| [360度動画](../../../sincromisor-frontend/src/app/bootstrap/sincroVrm360Initializer.ts)                  | 専用ページと同じ経路                           | このページにもLooking Glassの開始操作がある                |

描画器とVRMの材質を組にして、モデルの読み込み前に選ぶ。動作計算、姿勢、会話状態は共有し、通常画面にLooking Glassのポリフィルを読み込まない。
[キャンバスの仕様](https://developer.mozilla.org/en-US/docs/Web/API/HTMLCanvasElement/getContext)上、WebGPU用に初期化した同じキャンバスからWebGL 2のコンテキストは取得できない。表示中の切り替えが必要になれば、別のキャンバスと描画資源を用意し、モデル、カメラ、入力、動画、時刻を引き継ぐ必要がある。

### 2種類の互換性問題

1. **WebGPUでのXR開始。** [Three.js r187のXR管理](https://github.com/mrdoob/three.js/blob/r187/src/renderers/common/XRManager.js)はWebGPU利用時にセッションの`webgpu`機能と`XRGPUBinding`を必要とする。[Looking Glassの対応機能](https://github.com/Looking-Glass/looking-glass-webxr/blob/main/src/LookingGlassXRDevice.ts)に`webgpu`はなく、[出力レイヤー](https://github.com/Looking-Glass/looking-glass-webxr/blob/main/src/LookingGlassXRWebGLLayer.ts)はWebGL 2のテクスチャとフレームバッファを使う。ブラウザーがWebGPUに対応しても、現行の組み合わせでは直接接続できない。
2. **WebGL 2でのXR開始。** [Looking Glassのポリフィル](https://github.com/Looking-Glass/looking-glass-webxr/blob/main/src/LookingGlassWebXRPolyfill.ts)はブラウザーの`navigator.xr`と`XRWebGLLayer`などを置き換える。一方、[Three.js r187のWebGL向けXR管理](https://github.com/mrdoob/three.js/blob/r187/src/renderers/webxr/WebXRManager.js)はブラウザーに`XRWebGLBinding.prototype.createProjectionLayer`があると標準の投影レイヤーを選ぶ。このときブラウザー標準の`XRWebGLBinding`がポリフィルのセッションを受け付けない。

### 模擬試験で確認した範囲

Chrome 159、Three.js r187、`@lookingglass/webxr` 0.6.0、`@lookingglass/webxr-polyfill` 0.1.1を使用した。独立したページでBridgeとの通信を止め、機器の校正情報と画面検出を模擬した。描画対象は立方体である。
[既存の開始処理](../../../sincromisor-frontend/src/character/lookingGlass/lookingGlassXrController.ts)に合わせ、対応確認を経て`immersive-vr`を要求し、`local-floor`を任意機能とした。

| 条件                                                      | 結果                                                                                                                                        |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `webgpu`を必須にした場合                                  | ポリフィルが`NotSupportedError`を返した                                                                                                     |
| 従来の`WebGLRenderer`と、新レンダラーの`forceWebGL: true` | どちらも`setSession`で`XRWebGLBinding`のセッション型エラーが発生した                                                                        |
| 試験用に両レンダラーで`XRWebGLLayer`を選択                | 4視点でXR描画、終了、通常描画への復帰を各2回確認した                                                                                        |
| Looking Glassのセッションだけを識別して同じ迂回を適用     | 8列×6行、全体256×192画素で、両レンダラーとも48台のカメラと48個の異なる描画領域を確認した。開始から終了、通常描画への復帰までを各2回確認した |

この試験では`unload`の権限制限、レイヤーの重複設定、WebGLの`uniform1fv`への配列指定に関する警告・エラーも出た。各視点の画素の正しさ、実機の立体感、実解像度での性能、VRMや動画との組み合わせは未確認である。

### 迂回策と保守上の判断

前提となるブラウザー機能がある場合は、**Looking Glassの開始処理が取得したセッションだけ**を`WeakSet`に登録し、Three.jsのレイヤー選択で登録済みのセッションに`XRWebGLLayer`を使う。試作では一時的なビルドにこの分岐を加えた。新レンダラー側では開始時と毎フレームの視点取得時の両方に適用した。

r187ではこの分岐を選ぶ公開設定を確認できなかった。製品に反映するなら、まず上流にセッションごとの選択方法を提案し、必要な間だけ対象版を固定した小さな修正を管理する。ブラウザー全体の`XRWebGLBinding`やそのプロトタイプの書き換えは、通常のWebXRにも作用するため避ける。
ポリフィル自体がページ内のXR機能を置き換えるため、通常のヘッドセットとLooking Glassを同じページで切り替える場合は、出力先ごとにページを開き直す方法を優先する。

実機では両ページで起動、視点操作、停止、再開、表示ウィンドウを閉じた後の復帰を確かめる。360度動画の継続と、ポリフィルを初期化していない通常のWebXRへの影響も確認する。
[現在の設定処理](../../../sincromisor-frontend/src/character/lookingGlass/lookingGlassPolyfillLifecycle.ts)は`numViews`と`tileHeight`を渡すが、[ライブラリの設定実装](https://github.com/Looking-Glass/looking-glass-webxr/blob/main/src/LookingGlassConfig.ts)は視点数を列数×行数、タイル高を全体の高さと行数から算出する。Portrait相当の模擬条件では45視点・高さ512の指定に対して48視点・高さ560になった。負荷比較では実際の視点数と描画寸法を記録する。

### Looking Glass自体をWebGPU化する場合

上流ライブラリがWebGPUに対応するまで待つか、機器の校正情報から各視点の投影を計算し、複数視点の画像を格子状に並べたキルトを生成し、機器ごとの表示変換と出力を引き受ける必要がある。WebXRを維持する場合はセッションの機能交渉とWebGPU用のレイヤーも実装対象になる。
[Bridge SDKの公式例](https://github.com/Looking-Glass/bridge-sdk-samples)は別の出力アプリを作る際の参考になるが、C++とOpenGLを使う例であり、ブラウザーからの画像転送と同期の費用が残る。実機でWebGL 2側の限界を特定するまでは独自出力を見送る。

## 実施順と採用判断

1. **基準値を取る。** 同じモデル、台詞、姿勢入力、画面寸法で通常会話と同期を測る。室内、落ち影、窓辺、透過を切り替え、初回表示と定常時を分ける。
2. **現行の描画経路で責務を分ける。** 動作計算、VRM適用、描画を個別に計測し、[既存の口形試験](../../../sincromisor-frontend/src/app/controller/__tests__/sincroChatSpeech.test.ts)と姿勢再生で動作の変化を調べる。
3. **負荷に応じて品質を調整する。** [描画画素数の制限方法](https://threejs.org/manual/pages/responsive.html)を参考にする。端末のピクセル比が2なら、同じ表示領域で比率1の4倍の画素を描く。UIは維持し、3Dの内部解像度、背景演出、落ち影、衣服の輪郭を個別に比較する。品質の低下と復帰には別々の判定条件を設け、頻繁な切り替えを防ぐ。
4. **通常画面で新レンダラーを試す。** three-vrmの更新だけを行った構成、新レンダラーのWebGL 2、ネイティブWebGPUを比較する。画質が同等で、計測した課題が改善した表示先から採用する。
5. **残った負荷に合わせて処理を移す。** 主スレッドが詰まる場合は動作計算のWorker化を試し、転送待ちも含めて比較する。[OffscreenCanvas](https://threejs.org/manual/pages/offscreencanvas.html)は操作入力や動画の受け渡しを含めて評価する。メモリが制約ならテクスチャ圧縮、揺れ物や複数視点の共通処理が重ければGPU計算を検討する。

性能の判定にはフレーム間隔の中央値・95・99パーセンタイル、処理別のCPU時間、取得可能なGPU時間、描画命令数、内部画素数、モデル交換前後のメモリ量を使う。
描画命令を送ったCPU時間とGPUの完了時間は区別する。追跡は[既存の処理時間と機能低下の記録](../../design/frontend/character/tracking.md)も併せて確認する。

最終判断では、同じ台詞と動きで口形の連続性、視線、手の追従、髪や眼鏡の輪郭を確認する。フレーム間隔が改善しても、入力から反映までの遅延が増えたり表情が崩れたりした場合は、その設定の既定採用を見送る。
実機のWebGPU、モバイル、OBS、360度動画、WebXR、Looking Glassでの性能と画質は未確認である。
