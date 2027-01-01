# OBS Studioで利用する

## 目的と前提

OBS Studio のブラウザーソースで Sincromisor のキャラクター画面を取り込む手順である。最新版の OBS Studio を対象とする（対応ブラウザー水準は [対象ブラウザーと CSS](../design/frontend/pages.md#対象ブラウザーとcss) を参照）。

## 1. カメラ・マイク利用を許可して OBS を起動する

ブラウザーソースでマイク・カメラを使うため、Windows では次のオプションを付けて OBS を起動する。

```bat
cd "C:\Program Files\obs-studio\bin\64bit"
obs64.exe --enable-media-stream ^
          --use-fake-ui-for-media-stream ^
          --auto-accept-camera-and-microphone-capture ^
          --autoplay-policy=no-user-gesture-required
```

## 2. キャラクター制御に使うカメラ・マイクを選ぶ

Google Chrome の機器設定を変更すると、OBS の Chromium Embedded Framework にも反映される。キャラクター制御には、OBS の映像入力とは別のカメラを選択する。

- カメラ設定: `chrome://settings/content/camera`
- マイク設定: `chrome://settings/content/microphone`

## 3. Passkey 認証を併用する場合の注意

Passkey 認証（`SINCRO_AUTH_MODE=passkey`）有効時は、未認証の OBS ブラウザーソースから会話へ接続できない。認証済みセッションを用意するか、配信専用環境を `SINCRO_AUTH_MODE=disabled` で運用する（詳細は [Passkey認証の復旧と運用](passkey-recovery.md#3-分散配置と-obs-studio-での注意点)）。
