# 会話画面でシーンを選択し既存の透過設定を引き継ぐ

## 目的

通常の会話ページの「画面・保存」で、利用者が起動前にも会話中にもシーンを選べるようにする。[共通のシーン定義](../task-261206204039-scene-definition-runtime/task.md)に登録された標準室内とOBS透過で、選択・保存・復元を通して確認する。[シーン切替の全体仕様と分担](../task-261206202451-conversation-scene-selection/task.md)。

## 実装範囲

[設定画面](../../../sincromisor-frontend/src/features/settings/react/pages/purposeSettingsPages.tsx)の透過スイッチを、登録済みシーンの一覧から作る単一選択欄に置き換える。[設定の保存文書](../../../sincromisor-frontend/src/app/settings/sincroAppSettingsDocument.ts)と[開始後の設定反映](../../../sincromisor-frontend/src/app/bootstrap/sincroVrmInitializer.ts)は同じ識別子を使う。定義の追加がUIや保存処理での個別分岐を必要としない構成にする。

## 完了条件と確認

- [x] 有効なシーン識別子があれば優先し、旧設定だけの場合は `transparentBackground: true` をOBS透過、`false` を標準室内として復元する。未設定・未知の識別子は標準室内に戻す。他の設定を保持することも[保存・復元テスト](../../../sincromisor-frontend/src/app/settings/__tests__/sincroAppSettingsPersistence.test.ts)で確認する。
- [x] 起動前の選択で表示が始まり、会話中の変更が背景と人物に反映される。ページ再読込、RTC再接続、VRM再読込を伴わず、カメラの向きと会話・追跡が継続する。再訪時は最後の選択で起動する。
- [x] 通常ページで室内と透過を往復して確認し、[設定の設計](../../../documents/design/frontend/setting-and-debug-ui/settings-design.md)に操作場所、既定値、旧設定の扱いを反映する。

## 確認結果

設定と初期化の対象テスト37件、型検査が通った。Chromeの起動前設定で透過を選び、再読込後の初回描画でも床影が無効だった。テスト用の対向ブラウザーとRTC接続し、マイク・カメラ使用中に室内と透過を往復した。モデルとカメラ行列を保持し、Offerは初回の1件、通信路は接続済みだった。
