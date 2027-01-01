# シンクロ専用配置で利用可能なモードを初期選択する

## 背景と目的

[初期値](../../../sincromisor-frontend/src/app/settings/sincroAppSettingsDefaults.ts)が `chat` のため、通常会話が `sincro` のみの配置では初回接続に失敗し得る。

## 完了条件

- [x] `conversationModes: ["sincro"]` を受け取った初回表示で、利用者が選択していない場合はシンクロで開始できる。利用可能な保存値や操作中の選択を上書きしない。
- [x] 以前の明示選択が利用不可なら理由と利用可能な選択肢を表示し、意図しないモードで接続しない。取得中・取得失敗を専用配置と誤認しない。

## 変更範囲

[設定画面](../../../sincromisor-frontend/src/features/dialog/react/useConfigurationDialogSettingsState.ts)、設定復元、[開始処理](../../../sincromisor-frontend/src/app/bootstrap/sincroVrmInitializer.ts)と[設定UI設計](../../../documents/design/frontend/setting-and-debug-ui/README.md)の該当箇所。サーバー変更やモデル選択画面は含めない。

## 確認方法

設定応答の固定例で未選択・保存済み・取得失敗と、両モードを提供する場合の従来の初期値をフロントの対象テストで確認する。

## 確認結果

初回、保存値、URL、取得中の操作、両モードの5例を追加し、型検査・フロント全テスト・構造検査を通過した。既存のコントローラーには行数の例外警告がある。
