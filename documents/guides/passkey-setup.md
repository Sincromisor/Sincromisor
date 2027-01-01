# Passkey認証の導入とメンバー招待

## 目的と前提

家族や複数の利用者で Sincromisor を共有するときに、WebAuthn Passkey サインインとロール管理（`admin` / `member` / `guest`）、管理者コンソール（`/admin/`）からの招待を有効にする手順である。既定構成（`SINCRO_AUTH_MODE=disabled`）では無効である。

端末紛失時の復旧・バックアップ・分散配置/OBS の注意点は [Passkey認証の復旧と運用](passkey-recovery.md)、設定キー定義は [認証・ログ設定例](../../examples/env/auth-logging.env) を参照する。

| 利用形態             | URL / Origin 例                                 | `SINCRO_AUTH_RP_ID` | 条件                                                                                      |
| -------------------- | ----------------------------------------------- | ------------------- | ----------------------------------------------------------------------------------------- |
| ローカル試用         | `http://localhost:8086`                         | `localhost`         | 同一 PC のブラウザーからのみ HTTP で動作する                                              |
| 家庭内 LAN（別端末） | `https://sincro.home.arpa`                      | `sincro.home.arpa`  | 名前解決できるホスト名と信頼済み HTTPS 終端が必須（[別端末からの利用](remote-access.md)） |
| IP アドレス直接指定  | `http://127.0.0.1:8086` / `https://192.168.x.x` | 使用不可            | WebAuthn 仕様上 IP リテラルは不可であり起動時に拒否される                                 |

`SINCRO_AUTH_RP_ID` は 1 つしか指定できないため、LAN 運用ではサーバー自身のブラウザーからも同じ HTTPS ホスト名でアクセスする。

### ロール別の権限

| 機能                                                | `admin`            | `member`           | `guest`            |
| --------------------------------------------------- | ------------------ | ------------------ | ------------------ |
| 通常会話（`chat` / `sincro` / `translate`）         | 可                 | 可                 | 可                 |
| 音声診断（`echo` / `playback`）                     | 可                 | 不可               | 不可               |
| 家族記憶の参照・更新（`family` 利用時）             | 共有＋自分・更新可 | 共有＋自分・更新可 | 共有のみ・更新不可 |
| 自分の表示名変更・Passkey 管理（`/auth/`）          | 可                 | 可                 | 可                 |
| メンバー招待・ロール変更・家族記憶管理（`/admin/`） | 可                 | 不可               | 不可               |

## 1. `env/auth-logging.env` を設定して再作成する

リポジトリルートで `env/auth-logging.env` の `#` を外して設定する。

ローカル試用の例:

```dotenv
SINCRO_AUTH_MODE=passkey
SINCRO_AUTH_RP_ID=localhost
SINCRO_AUTH_RP_NAME=Sincromisor
SINCRO_AUTH_ORIGINS=http://localhost:8086
```

LAN 運用では事前に [サーバー1台を別端末・WSL2から使う](remote-access.md) の HTTPS 終端とメディア IPv4 を準備し、ホスト名と HTTPS オリジン（末尾スラッシュなし、複数はカンマ区切り）を揃える。家族長期記憶を使う場合は `env/chat.env` で `SINCRO_CHAT_BACKEND=family` も設定する。

設定を反映するため対象サービスを再作成する（`restart` は不可）。

```sh
docker compose config --quiet
docker compose up -d --no-deps sincro-rtc
# SINCRO_CHAT_BACKEND も変更した場合のみ追加実行
docker compose up -d --no-deps text-processor bandog
docker compose ps sincro-rtc
```

## 2. 初回管理者を登録する

管理者が 0 人の初期状態で、15 分間有効なブートストラップリンクを発行する。

```sh
docker compose exec sincro-rtc sincro-rtc auth create-bootstrap
```

表示された `url=<先頭Origin>/auth/#bootstrap=...` を管理者のブラウザーで開き、表示名と Passkey を登録すると初回管理者が作成される。

## 3. メンバーを招待する

1. 管理者で `/admin/` を開き、「家族招待リンクの発行」でロールと任意の表示名候補を指定して発行する。
2. 一度だけ表示される招待 URL（`/auth/#invite=...`、24 時間有効）を利用者へ共有する。
3. 利用者が URL を開いて Passkey を登録するとアカウントが作成される。共有端末で別アカウントがログイン中の場合は画面上部の案内からログアウトして進む。

## うまくいかないとき

| 症状                                   | 確認すること                                                                                                                 |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `sincro-rtc` が起動に失敗する          | `docker compose logs sincro-rtc` で `flag` と `detail_code` を確認する。IP 指定・Origin 末尾 `/`・RP ID 不一致は拒否される。 |
| Passkey 登録・ログインでエラーになる   | 開いている URL のオリジンが `SINCRO_AUTH_ORIGINS` と完全一致しているか、LAN 証明書が端末へ信頼導入されているか確認する。     |
| ブートストラップ・招待リンクが使えない | 有効期限切れ（15 分 / 24 時間）または使用済みのため、CLI または `/admin/` から再発行する。                                   |
