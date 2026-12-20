# フロントエンドのキャラクター概要

## 要約

- キャラクター層はThree.js + `@pixiv/three-vrm`でVRM 1.0を読み込み、描画・表情・骨制御を行う。
- `chat`は対話相手を見る会話モード、`sincro`はユーザーの顔・姿勢を動作へ変換する同期モードとして扱う。
- MediaPipeの生結果は制御処理へ直接渡さず、追跡スナップショットと動作の変換処理を挟む。

## 対象範囲

- 対象
    - VRMシーン / キャラクター管理処理
    - 顔 / 動作 / 追跡の大枠
    - 会話モードによる責務分離
- 非対象
    - RTC送受信データの詳細
    - バックエンドのテロップ生成

## 責務

- `src/character/scene`
    - VRMシーン、カメラ、照明を置く。ページ起動処理は `src/app/bootstrap`が所有する。
- `src/character/runtime/sincroMotionComputation.ts`
    - 共通表現生成と時系列・意図推定の共通手順を持つ。本番の観測蓄積と公開要約は `SincroMotionObserveOnlyPipeline`に残し、Pose以外の観測更新では状態付き推定を進めない。
- `src/character/behavior`
    - 会話、VAD、視線、表情、まばたきなどの振る舞い状態と制御処理を置く。
- `src/character/retargeting`
    - 顔 / 姿勢追跡スナップショットからVRM向けの動作値へ変換する処理を置く。
- `src/character/ik`
    - 腕IKソルバー、幾何計算、制約、疎通確認を置く。
- [`sincroVrmPoseComposer.ts`](../../../../sincromisor-frontend/src/character/runtime/sincroVrmPoseComposer.ts)
    - `SincroVrmPoseComposerService`が本番へ適用する最終姿勢を計算し、前回姿勢と指の保持状態を管理する。VRMへの書き込みは `VRMCharacterManager`から `normalizedPoseWriter`へ委ねる。保存・診断キー `composerDryRun`は維持する。
- `src/character/vrmPose`
    - VRM正規化済みローカル姿勢、`VrmPoseComposer`、所有するボーン / 値の制限 / 警告の姿勢合成処理契約を置く。
- `src/character/lookingGlass` / `src/character/vrm360`
    - Looking Glass / VRM360固有シーン実行時を置く。両ページは起動時から `WebGPURenderer`（`forceWebGL: true`）と `MToonNodeMaterial` を用い、XR開始時に描画器やキャンバスを交換しない。`LookingGlassXRController` がセッション取得・終了・入力を所有し、`lookingGlassXrBaseLayer.ts` により Looking Glass 登録セッション中だけ `XRWebGLLayer` を選択する。ポリフィル初期化前は標準の `VRButton` 動作を保ち、初期化後は `VRButton` の開始・停止も同一の `LookingGlassXRController` へ集約する（標準XRへ戻す場合はページを再読み込みする）。標準VRセッションが進行中の間は Looking Glass の開始を受け付けない。Looking Glass の視点操作はXRセッション開始時に表示先キャンバスへ接続し、終了時に解除する。アプリ開始・設定接続は `src/app/bootstrap`の共通手順で行う。
    - 両ページともLooking Glass出力は毎回水平な視点から始める。[視点の補正](../../../../sincromisor-frontend/src/character/lookingGlass/lookingGlassView.ts)は登録済みセッションのレイヤーに限り、Three.js r187のWebGLバックエンドが行うY座標の反転を相殺する。これによりキルトの左下から行をまたいで視点が順に並ぶ。終了時にレイヤーの補正を解除する。
    - 顔や視線の追跡が首の向きを決めていないときは、両端の視点の中点を向く。Three.jsが左端の視点をカメラへ書き戻すため、多視点描画と通常プレビューでカメラを分ける。
    - 専用画面では出力中だけ人物の背後に影を受ける壁を置き、照明を斜め前から当てる。停止・復帰時は壁を隠し、照明を元に戻す。360度動画では映像を背景に使い、映像に応じた照明を保つ。
- `src/character/vrmCharacter`
    - VRMキャラクター管理処理と動作制御処理のうち、振る舞い / 動作の変換 / IKに属さないVRM適用処理を置く。
- `src/character/motionEvaluation`
    - motion-debugログスキーマ、段階6ソルバー / 段階7 profile-calibration / 段階9 semantic-motion / finalPoseスナップショット解析処理、再生指標、基準解析処理を置く。
- `src/character/reliability`
    - `ReliabilityMap` v1を置き、Pose / Hand / Face / ROI / カメラ品質由来の観測品質を開発者が確認できるスナップショットとして保存する。
    - 段階8ではHand / Face入力があるフレームの頭部 / 手 / 指信頼性を埋める。ジェスチャー信頼性は仮の値のまま維持し、段階9のMotionIntent推定処理が時系列 / 信頼性 / 手 / 任意ジェスチャー観測値から意味に基づく動作意図を推定する。
- `src/character/motionIntent`
    - `MotionIntentState` v1を置き、時系列 / 信頼性 / 手 / ジェスチャーの後段で左右腕と体幹の動作意図を保存可能な開発者が確認できる契約として表す。
    - `schemaVersion`は `sincro.motion-intent.v1`に固定し、ジェスチャーRecognizerの元のラベルは `sourceGestureLabel`に閉じて `intent`列挙値へ混ぜない。
    - `createSemanticMotionPoseLayer()`は `MotionIntentState`と完成版 `AvatarMotionProfile`から `semantic`姿勢レイヤーを作る補助処理であり、プリセットID、暫定腕上書き、診断用スナップショットを開発者専用に観測できるようにする。本番のVRMボーン書き込み順序は変更しない。
    - `createFingerCurlPoseLayer()`は `SincroHandMotionSnapshot`と `MotionIntentState`、完成版 `AvatarMotionProfile`から指の曲げ用の `semantic`姿勢レイヤーを作る補助処理である。入力は低次元手特徴量とプロファイル対応能力に限定し、MediaPipe未加工のランドマーク、VRM Object3D、元のボーンノードは読まない。
- `VRMScene`
    - 描画処理、カメラ、照明、サイズ変更、描画ループ、破棄処理を所有する。継続描画は通常・XRとも描画器の `setAnimationLoop` へ予約を委ねる。非同期初期化を行う描画器では、初期化完了まで描画・XR開始・`render: ready` 診断を行わず、破棄後に後着した初期化やループ登録の結果も回収して実行しない。通常起動のみ初期化完了後に即時初回描画し、環境→キャラクター→描画の順序と単発再生の明示時刻を維持する。XR終了後の通常予約もレンダラーが復帰させる。
    - 全VRMページと顔アイコン撮影は `WebGPURenderer` と `MToonNodeMaterial` へ一本化しており、旧 `WebGLRenderer` / `MToonMaterial` の移行分岐は持たない。描画器選択は `vrmRendererBackend.ts` へ集約し、通常ブラウザーの `simple-vrm` / `motion-debug` はWebGPU優先、OBS（`window.obsstudio` あり）・`looking-glass-vrm`・`vrm360`・顔アイコン撮影（`portrait`）は `forceWebGL: true` のWebGL 2固定とする。実採用バックエンド（`webgpu` / `webgl2`）は `VRMScene.actualBackend`、初期化ログ、および開発・試験用の `window.__SINCRO_VRM_RENDER_METRICS__.getSnapshot().backend` から確認できる。
    - `motion-debug`も `WebGPURenderer`（自動選択、比較用に生成時またはURL/windowフラグで `forceWebGL` 指定可）と `MToonNodeMaterial` を用いる。再生の開始・コマ送りが描画器と初回VRMの準備完了前に呼ばれた場合は、準備完了まで先頭フレームを欠落させず待機し、準備完了後に保存済み `mediaTimeMs` をそのまま渡して描画する。待機中の停止・入力切替時は古い再生を取り消し、初期化失敗は画面状態 `error` へ通知して未処理拒否を残さない。
    - 稼働中の描画デバイス／コンテキスト喪失は `vrmRendererLossRecovery.ts` が `WebGPURenderer.onDeviceLost` で監視する。意図的破棄（`dispose()`・`reason: "destroyed"`）および旧世代描画器からの後着通知は無視する。喪失時は既存の端末診断語彙（WebGL 2 は `webgl`、WebGPU は `render`）で `lost` を記録し、XR セッションがあれば各所有者（Looking Glass は `LookingGlassXRController`、標準 WebXR はセッション終了）へ終了を委譲してプレビューへ戻したうえで描画器を再準備する。再構築完了・再描画再開後にのみ `restored` を記録し、没入表示の再開は利用者の明示操作に限る。自動復旧に失敗した場合は理由と再試行案内を示し、`SincroAppLifecycleController` 経由で体験稼働中のまま描画器だけを再試行できる。
    - 3D キャンバスの内部解像度は `vrmRenderResolution.ts` で管理し、通常画面では端末の `devicePixelRatio` を上限 1.5 に抑えたうえで内部解像度スケール（0.5〜1.0）を適用する（リサイズ・標準 XR の `sessionend`・Looking Glass 復帰・喪失復旧後も維持し、XR 提示中は Three.js へ委ねる）。OBS 透過出力では配信品質の変動を防ぐため上限・スケールを適用せず固定品質を維持する。通常画面で `setCharacterVisible(false)` になった間は `vrmSceneIdlePause.ts` が 1 フレームだけ消去を描画したうえでアニメーションループと Three.js 内部の `requestAnimationFrame` を停止し、再表示時は `VRMCharacterManager.resetMotionTimer()` で姿勢・口形・視線・揺れ物の経過時間差と体幹位相の跳ね上がりを防ぐ（描画器喪失中の再表示でも確実に初期化する）。360度動画と XR ページ（および XR 提示中）では背景・視点更新を継続する。
    - 通常画面（`simple-vrm`）では `vrmAdaptiveQuality.ts`・`vrmOutlineQuality.ts`・`vrmSceneQualityCoordinator.ts` が描画ループのフレーム間隔から負荷を判定し、見た目の影響が小さい順（`full` → `resolution-high` 0.85 → `resolution-low` 0.70 → `reduced-outlines` 衣服・靴系輪郭のみ省略 → `reduced-shadows` 上半身落ち影停止）に品質段階を切り替える。低下（平均 25 ms 以上が 2 秒継続）と復帰（平均 18 ms 以下が 8 秒継続、復帰直後の再低下時は 30 秒保留）にヒステリシスを設け、初期化・モデル/シーン交換・非表示再開・タブ復帰・XR終了・喪失復旧後は 1 秒かつ 10 フレームのウォームアップを挟む。輪郭線の省略では顔・目・口・髪・眼鏡・頭・肌を保護して衣服・靴系のみ対象とし、元の `visible` 状態を材質参照ごとに保持して品質復帰・モデル交換・破棄時に復元する。さらにサーバー同居環境向けに、利用者設定 `vrmQualityMode`（既定 `"auto"` / 省 GPU `"low-gpu"`）を追加し、`"low-gpu"` では 30 fps 上限（`vrmFrameRateLimit.ts`）・0.70 倍解像度・衣服輪郭省略・上半身落ち影停止を一括適用する。自動低下の遷移先には `"low-gpu"` を含めない。加えて `vrmIdleFrameRateController.ts` が通常画面の静止待機（発話・リップシンク・表情変化・顔/姿勢トラッキング・視線移動・カメラ移動・ドラッグ/ホイール操作・表示復帰等の変化が 3000 ms 以上途絶えた状態）を検知すると実効描画レートを 15 fps へ落とし、いずれかの活動を検知した瞬間の次フレームで即座に通常レートへ復帰させる（待機中の 15 fps フレームは `VrmAdaptiveQualityPolicy` の負荷計測対象外とし、復帰時に評価窓を初期化して誤降格を防ぐ）。OBS ブラウザーソースおよび `obs` 透過シーンでは自動低下・省 GPU モード・静止可変 FPS・試験固定を問わず常に `full`（実 DPR 維持・FPS 上限なし）に固定し、Looking Glass / XR 提示中・`motion-debug` 等でも FPS 制限を適用しない。開発・試験用の `window.__SINCRO_VRM_RENDER_METRICS__` から `setQualityTier("auto" | tier)` と `getSnapshot().quality` で品質段階の比較計測ができる。
- `VRMCharacterManager`
    - VRM読み込み、制御処理初期化、毎フレーム更新を持つ。表情ログは任意の `onEmotionLog`を表情制御へ渡し、アプリとmotion-debugの入口が既存テキストログへ接続する。
    - ページ初期化処理はアプリの姿勢設定窓口を使い、生成済みシーンへ正規化後の設定を適用する。設定の所有と操作通知はアプリ側、motion-debugの明示適用は独立ページ側が担う。
    - 診断は任意の `VRMDiagnostics`コールバックへプロファイル、姿勢変換結果、合成要約、適用注釈付き詳細の順に返す。診断未接続でも姿勢計算・適用は継続し、通常・360度・Looking Glassのアプリ窓口とmotion-debugの入口が診断管理へ接続する。
- [`normalizedPoseWriter.ts`](../../../../sincromisor-frontend/src/character/vrmCharacter/normalizedPoseWriter.ts)
    - 現在フレームの最終姿勢の検査、所有ボーンの欠損補完、VRMへの一括書き込みを担う。管理処理は適用順序と診断への注釈付与を保持する。
- `CharacterBehaviorState`
    - VAD、視線、テキスト / テロップ、AI発話、エラー、会話モードをスナップショット化する。
- `CharacterRootStabilizer`
    - VRM内部更新後に腰の位置と初期回転を復元する。上半身の最終姿勢は姿勢合成処理が一括適用する。
- Motion制御処理
    - 頭部、目、顔、腕、脚、上半身をVRM向け値で更新する。
- Trackers / 動作の変換処理
    - MediaPipe結果を正規化スナップショットへ変換し、VRM向けの動作値へ変換する。
- 信頼性 / 診断Replay
    - motion-debugはライブスナップショットと `frame.reliability`に `ReliabilityMap`を保存し、保存済み信頼性を再生閲覧画面の正本にする。
    - `MotionDebugSnapshot.hand` / `frame.hand`はHandスナップショットのデバッグ / 再生用任意格納先であり、未加工のランドマークや切り抜きオブジェクトは含めない。
    - `frame.metrics.tracker.roi`はHand / Face ROIの一時停止状態、代替処理件数、省略件数、許容時間超過件数、理由コードを保存するデバッグ / 再生用任意統計である。全画面Face / Poseの既存実行頻度と予算目標 / 観測済み構造は維持する。
    - 旧ログに `frame.reliability`が無い場合だけ姿勢スナップショット由来の姿勢のみの仮の値信頼性を代替処理表示し、保存されていないHand / Face観測は再構成しない。
    - `frame.intent`はMotionIntent v1の任意格納先として保存する。再生閲覧画面は保存済み `frame.intent`を `parseMotionIntentState()`で検証し、欠損を `not_recorded`、スキーマ違反を `invalid`として表示するが、旧ログ互換のためログ読み込み全体では厳格に検証しない。`pose-snapshot`再生のライブスナップショットには処理工程再実行結果としての最新意図を別に出し、保存済み意図で推定処理状態は上書きしない。
- IK / 姿勢合成処理
    - `SincroArmIkSolver`は腕IKクォータニオンと制約理由を返す。
    - `VrmPoseComposer`は代替処理 / 追跡 / 意味に基づく動作 / 待機 / 演出層から正規化済みローカル姿勢と `ownedBones`を作る。意味に基づく動作のレイヤーは `small_wave`、`point_forward_or_up`、`thumbs_up_hold`、`peace_hold`、`shy_hand_near_face`、`explain_open_palm`、`soft_clap_like`、`lost_to_comfort`のプリセットIDを持ち、`upperArm` / `lowerArm` / 手相当の部分上書きに限定する。
    - 指の曲げ意味に基づく動作のレイヤーは腕意味に基づく動作のプリセットとは別に `finger-curl:<side>`として作る。指グループは `thumb`、`index`、`middle`、`ringLittle`に固定し、`ring` / `little`は同じグループ曲げを使う。曲げ配分は `AvatarMotionProfile.fingers.curlDistribution`を正本にし、欠損指のボーン列は存在ボーンの重みだけを正規化して代替処理する。
    - 指クォータニオンは曲げローカル `+X`、指の開きローカル `+Z`、親指の対向動作ローカル `+Y`の低次元対応付けから作り、左右の指の開き / 対向動作符号だけを反転する。未加工のランドマークから指ごとの3D回転を直接作らず、層 / デバッグには通常のクォータニオンオブジェクトだけを保存する。
    - 制作済み範囲制限やAnimationMixerを使う場合も準備段階に留め、姿勢合成処理へ渡す最終表現は `semantic`姿勢差分とする。
    - motion-debugは `frame.solver.phase6`に段階6ソルバースナップショット、`frame.solver.phase7`に段階7の完成版 `AvatarMotionProfile` / 較正スナップショット、`frame.solver.phase9`に段階9意味に基づく動作 / 指診断用スナップショット、`frame.finalPose`に姿勢合成処理結果を保存・表示する。本番では合成サービスが計算した同一フレームの最終姿勢を上半身へ一括適用する。
    - 本番の合成サービスは、保存済み `MotionIntentState`、低次元Handスナップショット、完成版 `AvatarMotionProfile`が有効なフレームだけ意味に基づく動作の姿勢 / 指の曲げ層を姿勢合成処理入力へ追加する。開発者向けの切り戻しフラグは設けず、未加工のランドマーク、ジェスチャーRecognizer未加工の結果、VRM Object3D、元のボーンノードは層生成入力にしない。
    - 正規化済み姿勢の全面適用段階は本番の常時パスであり、同一フレームの利用可能な合成結果 `finalPose`を `VRMCharacterManager.update()`から `normalizedPoseWriter`を介して `vrm.humanoid.setNormalizedPose()`へ1回渡す。追跡フレームの `active`が `false`の場合、代替処理層は体幹 / 肩を単位回転、`upperArm` / `lowerArm` / 手を腕を下ろした `CHARACTER_ARM_REST_POSE`にする。全面段階が所有するその他の欠損ボーンは毎フレーム単位クォータニオンで埋め、前フレームの指姿勢を残さない。利用不可 / 無効 / 欠損プロファイル / 結果欠損では古くなったfinalPoseを使わず、腕 / 体幹 / 肩の旧段階別の切り戻し書き込み処理も本番代替処理として実行しない。利用不可理由は診断Console要約 / 指標用の観測情報として残す。頭部 / 首 / 脚 / 表情は姿勢合成処理の所有対象に含めず、従来制御処理で更新する。意味に基づく動作 / 指の層生成も入力検証を経て常に試みる。
    - 動作指標は保存済み `frame.intent`から `gestureFlickerCount`、`semanticFallbackFrameCount`、`intentCooldownSuppressionCount`、`intentInvalidFrameCount`を計算する。無効意図は `intentInvalidFrameCount`だけに数え、他の段階9指標では有効意図サンプルが無い場合 `not_available`にする。
    - 保存契約は `avatarMotionProfileTypes.ts`、保存検証は `avatarMotionProfileSchema.ts`、共有複製と最小プロファイルへの変換は `avatarMotionProfileClone.ts`が担う。保存検証はVRM計測を読み込まず、既存の版・厳密なキー検証・数値範囲・エラー分類を維持する。
    - `avatarMotionProfileMeasurement.ts`がVRMのボーン・寸法・初期回転を計測し、通常データと警告を返す。`avatarMotionProfile.ts`は計測結果から既定値・対応能力・リスク値を組み立てる。`SincroPoseRetargeter.attachVrm()`で計測、組み立て、IK初期化の順に実行する。
    - 完成版 `AvatarMotionProfile`は `VRMScene.getAvatarMotionProfile()` / `VRMCharacterManager.getAvatarMotionProfile()`からデバッグ用複製として公開する。診断Consoleと段階6スナップショットの `avatarMotionProfile`は `MinimalAvatarMotionProfile`のまま維持する。

## 本番組み込み段階

取り組み計画で検証した動作処理工程は、現在設計では次の順に本番組み込みへ進める。各段階の開始・完了条件、必須成果物、必須指標の状態、必須の手動確認、切り戻し条件は [motion.md](motion.md) を正本にし、Hand / Face ROI、機能低下、カメラ品質が検査に与える条件は [tracking.md](tracking.md) を正本にする。

```text
ロードマップ / 調査
  -> 観測専用の処理工程
  -> 本番の姿勢合成
  -> 意味に基づく動作 / 指の適用
  -> setNormalizedPose(finalPose) による全面適用
```

旧腕適用処理と体幹 / 肩移行の段階別の切り戻しパスは後始末済みであり、現行本番実行時では全面 `setNormalizedPose(finalPose)`適用が唯一の上半身の最終姿勢を書き込む処理である。指標が合格でも、複数VRMの手動確認、機能低下 / ROI / カメラ品質の説明成果物、意味に基づく動作 / 指の入力検証と抑制理由は継続して記録する。

## 会話モードの責務境界

| 観点     | `chat`                             | `sincro`                                                  |
| -------- | ---------------------------------- | --------------------------------------------------------- |
| 目的     | 対話相手を見る                     | ユーザーの顔・姿勢をまねる                                |
| 主入力   | `CharacterGaze`                    | `faceMotion`, 任意 `poseMotion`                           |
| 口形     | `telop_ch`のモーラ / 母音          | AI発話中はモーラ / 母音、それ以外はユーザー口形動作の変換 |
| 動作     | 待機、聞き姿勢、AI発話ジェスチャー | 動作の変換優先、ジェスチャーは抑制                        |
| 代替処理 | 顔未検出時は中立 / カメラ方向      | 信頼度低下時は中立 / 顔のみ                               |

通常ページでは[背景パッケージ](../scene-packages.md)の登録を選択欄・背景・人物の照明に反映する。組み込みのシーンは [conversationScenes.ts](../../../../sincromisor-frontend/src/character/scene/conversationScenes.ts) に識別子・表示名・背景・照明・接地影・上半身への落ち影・顔材質の調整係数を登録する。同じ背景や照明は複数の定義で共有できる。`resolveConversationScene` が選択を描画設定へ解決し、共通画面が DOM 背景を、`VRMScene` が表示中の光源・影とモデルの材質を更新する。

通常ページは左上の窓を想定し、暖色の指向性ライトと淡い環境光で顔を照らす。室内の背景も左上を明るくし、座標グリッドは隠す。標準室内の主光源は強度1.70、環境光は1.10。環境光を弱める室内では環境光を0.65にする。半球光の室内では環境光0.15に、上が淡い昼光、下が暖色の半球光0.50を加える。配信用の透過表示では標準室内の照明で人物を合成できる。VRM360とLooking Glassはそれぞれの照明と床を使う。

通常ページの室内表示では足元に薄い楕円の影を置く。位置と広さは、モデルを採用したときの全身の高さと足首・つま先の位置から求める。モデルを隠したときや背景を透過したときは影も消える。

「室内・上半身に落ち影」は環境光を弱めた室内と照明を共有し、主光源から手や頭が落とす影を袖や胸元に描く。足元の楕円の接地影とは別に、モデルの胸を中心とするシャドウマップを使う。受影は胴体・上着の材質として判別できるメッシュに限り、顔・眼鏡・複数の用途が混在する面は受影させない。モデル交換後は新しい寸法と材質で判定し、シーンを離れると元の投影・受影設定に戻す。

「窓辺」は同じ部屋の原画の窓を透過させ、奥に1〜12月それぞれの枝葉と空を重ねる。月ごとに冬芽、開花、新緑、紅葉、落葉を描き分け、選択中の月の画像を読み込む。[月別の窓外の見本](../../../images/window-months.webp)で同じ構図を比較できる。縦長の画面でも左の窓が残るように切り抜く。北緯35度の南向きの窓を想定し、各月15日の太陽の高さと方位を、選択した時刻（12時に南中）から求める。窓外の明るさは太陽の高さに従い、直射光は太陽が地平線より上で窓の正面側にあるときだけ入る。

高い日差しは窓台の近く、低い日差しは部屋の奥まで届く。午前と午後は、壁に沿って差す向きも変わる。見た目重視では高さの異なる3枚の室内画から隣り合う最大2枚を重ねる。中間の高さには[午後の原画](../../../../sincromisor-frontend/public/images/scenes/afternoon-window.webp)を使う。曇りや雪では直射光を弱め、雨や夜は[拡散光の室内画](../../../../sincromisor-frontend/public/images/scenes/window-room.webp)を使う。軽さ重視と静止では、光の状態に最も近い軽量素材を1枚だけ表示する。[同じ人物と部屋で比べた4場面](../../../images/window-solar.webp)で、夏冬の正午と春の午前・午後の違いを確認できる。

雨筋は斜めに速く落とし、雪片は横に揺れながらゆっくり落とす。小さな透過画像を窓の領域で繰り返し、CSSで移動する。見た目重視では遠近2層の粒の大きさ・速さを変え、軽さ重視では室内画像の横幅を850pxに抑えて降水を1層にする。静止表示では雨で青みを帯びたガラスや窓の下端の積雪で天候を示す。

[窓辺の環境設定](../../../../sincromisor-frontend/src/character/scene/windowEnvironment.ts)が表示する月、時刻に応じた太陽の方向、天候による直射光と環境光の強さを決める。VRMの主光源には背景と同じ太陽の方向を使い、曇天や夜は室内光で顔を照らす。人物への落ち影と接地影は使わず、MToonの顔の肌だけ作者設定を基準に明暗の境界を柔らかくする。景色と照明の設定値は、設定変更とリアルタイム表示の5分境界・タブ復帰で更新する。

標準の窓辺は日の出前後に淡い桃色の室内画と朝の雲、日没前後に琥珀色の室内画と夕焼け雲を重ねる。[3月の朝・昼・夕・夜の比較](../../../images/window-day-cycle.webp)で同一の部屋とVRMを確認できる。

窓辺の画像の役割、縦横比、切り抜き位置は[同梱パッケージの定義](../../../../sincromisor-frontend/public/images/scenes/scene.json)で指定する。配布・個人追加の窓辺も同じ描画と太陽の計算を使う。

## 変更時の確認

- 動作方針を変える場合は `motion.md`を確認する。
- MediaPipe / 追跡処理を変える場合は `tracking.md`を確認する。
- テロップ / モーラ契約を変える場合は `contracts/frontend-rtc.md`を確認する。
- VRM個体差により欠損するボーン / 表情は例外停止ではなく代替処理する。

## 参照

- `documents/design/frontend/character/motion.md`
- `documents/design/frontend/character/tracking.md`
- `documents/design/contracts/frontend-rtc.md`
- `documents/design/archive/legacy-flat/frontend_character.md`

## 翻訳モード

`translate` は受信した翻訳音声で口形を駆動し、カメラ有効時は `sincro` と同様の顔・姿勢追従を行う。口形は wLipSync による母音推定を優先し、無音や解析停止時は閉口する。解析と再生は48 kHzの音声コンテキストで分岐し、再生側を約60 ms遅延させる。
