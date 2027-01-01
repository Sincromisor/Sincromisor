# 非HTTPSアクセス時にマイク利用不可の理由を画面へ案内する

## 背景 / 目的

LAN 内の別端末などから HTTP（`localhost` 以外の非 Secure Context）で Sincromisor の会話ページを開いた場合、ブラウザーの仕様で `navigator.mediaDevices.getUserMedia` が利用不可となる。現状の [sincroAppSettingsPolicy.ts](../../../sincromisor-frontend/src/app/settings/sincroAppSettingsPolicy.ts) では「このブラウザーではマイク入力を取得できません。」とだけ表示されるため、利用者がマイク機器やブラウザーの故障と誤認し、HTTPS 終端が必要であることに気づきにくい。

非 Secure Context が原因である場合は、その旨（`localhost` または HTTPS での接続が必要であること）を明確に案内するように改善する。

## 完了条件（受け入れ条件）

- [x] `navigator.mediaDevices?.getUserMedia` が利用不可のとき、非 Secure Context（`window.isSecureContext === false`）とブラウザー非対応を区別し、非 Secure Context 時は「マイクの利用には HTTPS または localhost での接続が必要です。」相当の具体的な案内をダイアログへ表示する。
- [x] `window.isSecureContext === true` かつ `getUserMedia` 非対応の場合は従来のブラウザー非対応メッセージを維持する。
- [x] 既存のフロントエンド単体テストと新規追加テスト（非 Secure Context / Secure Context 非対応の分岐）が通過し、`npm run tasks:check:structure` に違反しない。

## 設計判断

- 既存の `DialogMediaDeviceUiContext` / `updateUserMediaAvailabilityStatus` 境界を最小限に拡張し、非 Secure Context かどうか（または利用不可理由の種別）を UI ポリシーへ渡す。通信契約や保存設定は変更しない。

## スコープ境界

- **対象**: `sincromisor-frontend/src/app/`・`sincromisor-frontend/src/features/dialog/`・`sincromisor-frontend/src/features/media/` のうちマイク利用可否の判定・表示に関わる最小範囲と、対応する Vitest テスト。
- **対象外**: Compose の公開範囲変更、サーバー実装、ドキュメントの全面改訂。

## 実装方針

1. `SincroVRMInitializer`（または `UserMediaManager`）で `getUserMedia` 不可時に `window.isSecureContext` を確認し、理由（非 Secure Context かブラウザー非対応か）を `SincroAppSettingsModel` / `SincroAppSettingsPolicy` へ伝える。
2. `buildStartButtonState` と `buildAudioInputDeviceHint` の表示文言を理由に応じて出し分ける。
3. Vitest の単体テストで両分岐の表示内容と開始ボタン無効化を確認する。

## テスト

- 対象 Vitest（`dialogSettingsAccess.test.ts`、`vrmInitialization.test.ts`、`sincroAppSettingsPersistence.test.ts`）: 3 ファイル 28 テスト通過。
- `npm run tasks:check:structure`: `strict=6, warnings=0, failures=0` で通過。
- Biome 検査（変更した 8 ファイル）: 通過。
- `npm run typecheck`: 変更ファイルはエラー 0 件（既存の `src/features/auth/*` で未導入パッケージ `@simplewebauthn/browser` による既存エラー 4 件のみ）。
- コメント点検: PASS（変更した型・メソッド・分岐コメントを日本語で更新済み）。

## ドキュメント同期の要否

不要。UI の案内文言改善のみであり、外部契約・設定・操作手順に変更はない。
