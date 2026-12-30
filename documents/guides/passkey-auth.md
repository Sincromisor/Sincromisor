# ユーザー管理とPasskey認証を使う

## 目的と前提

家族や複数の利用者で Sincromisor を共有するときに、WebAuthn Passkey によるサインインとロール管理（`admin` / `member` / `guest`）、管理者コンソール（`/admin/`）からのメンバー招待・家族記憶メンテナンスを有効にするためのガイドである。

この機能は既定構成（`SINCRO_AUTH_MODE=disabled`）では無効である。単一ホストのローカル利用では、認証を有効にしなくても従来どおり会話できる。

利用形態ごとの前提は次のとおりである。

| 利用形態             | URL / Origin 例                                 | `SINCRO_AUTH_RP_ID` | 条件                                                                                           |
| -------------------- | ----------------------------------------------- | ------------------- | ---------------------------------------------------------------------------------------------- |
| ローカル試用         | `http://localhost:8086`                         | `localhost`         | 同じ PC のブラウザーから利用する場合のみ HTTP で動作する                                       |
| 家庭内 LAN（別端末） | `https://sincro.home.arpa`                      | `sincro.home.arpa`  | 名前解決できるホスト名と信頼済み HTTPS 終端が必須（[別端末からの利用](network-deployment.md)） |
| IP アドレス直接指定  | `http://127.0.0.1:8086` / `https://192.168.x.x` | 使用不可            | WebAuthn 仕様上 IP リテラルは不可であり、起動時に拒否される                                    |

WebAuthn の Relying Party ID（`SINCRO_AUTH_RP_ID`）は 1 つしか指定できないため、LAN 用の HTTPS ホスト名とサーバー自身の `http://localhost:8086` を同時には許可できない。LAN 運用では、サーバー自身のブラウザーからも同じ HTTPS ホスト名でアクセスする。

### ロール別の権限

| 機能                                                | `admin`（管理者）  | `member`（メンバー） | `guest`（ゲスト）  |
| --------------------------------------------------- | ------------------ | -------------------- | ------------------ |
| 通常会話（`chat` / `sincro` / `translate`）         | 可                 | 可                   | 可                 |
| 音声診断（`echo` / `playback`）                     | 可                 | 不可                 | 不可               |
| 家族記憶の参照・更新（`family` 利用時）             | 共有＋自分・更新可 | 共有＋自分・更新可   | 共有のみ・更新不可 |
| 自分の表示名変更・Passkey 管理（`/auth/`）          | 可                 | 可                   | 可                 |
| メンバー招待・ロール変更・家族記憶管理（`/admin/`） | 可                 | 不可                 | 不可               |

設定キーの一覧は [認証・ログ設定例](../../examples/env/auth-logging.env)、内部契約は [Passkey認証とユーザー・ロール管理の統合設計](../design/architecture/passkey-auth-and-roles.md) を参照する。以下のコマンドはすべてサーバーのリポジトリルートで実行する。

## 1. env/auth-logging.env を設定して再作成する

`env/auth-logging.env` の Passkey 認証項目を設定する（該当行の `#` を外して値を書き換える）。ローカル PC で試用する最小例は次のとおりである。

```dotenv
SINCRO_AUTH_MODE=passkey
SINCRO_AUTH_RP_ID=localhost
SINCRO_AUTH_RP_NAME=Sincromisor
SINCRO_AUTH_ORIGINS=http://localhost:8086
```

LAN 内の別端末から使う場合は、事前に [別端末からの利用と分散配置](network-deployment.md#サーバー1台を別端末から使う) に従って HTTPS 終端とメディア IPv4 を準備し、ホスト名と HTTPS オリジンを揃える。複数オリジンを許可する場合はカンマ区切りで指定する（末尾スラッシュは付けない）。

```dotenv
SINCRO_AUTH_MODE=passkey
SINCRO_AUTH_RP_ID=sincro.home.arpa
SINCRO_AUTH_RP_NAME=Sincromisor
SINCRO_AUTH_ORIGINS=https://sincro.home.arpa
```

家族長期記憶と併用する場合は、`env/chat.env` で `SINCRO_CHAT_BACKEND=family` も指定する。設定を反映するため、`restart` ではなく対象サービスを再作成する。

```sh
docker compose config --quiet
docker compose up -d --no-deps sincro-rtc
docker compose ps sincro-rtc
```

`SINCRO_CHAT_BACKEND` を変更した場合は `text-processor` と `bandog` も再作成する。

## 2. 初回管理者を登録する

アクティブな管理者が 0 人の初期状態では、サーバー側の CLI で 15 分間有効なブートストラップトークンを発行する。

```sh
docker compose exec sincro-rtc sincro-rtc auth create-bootstrap
```

標準出力に `token=`、`path=/auth/#bootstrap=...`、`url=<先頭Origin>/auth/#bootstrap=...`、`expires_at=` が表示される。生トークンは構造化ログへ記録されないため、出力された `url=` を管理者のブラウザーで開く。

表示名と任意の Passkey ラベルを入力して Passkey 登録を完了すると、初回管理者が作成され、ブートストラップ機能は自動で無効になる。以降はトップページ（`/`）ヘッダーや `/auth/` から Passkey でサインインできる。

## 3. 家族・利用者を招待して管理する

1. 管理者で `/admin/`（管理者コンソール）を開く。
2. 「家族招待リンクの発行」でロール（`member` / `guest` / `admin`）と任意の表示名候補を入力し、「招待リンクを発行」を押す。
3. 一度だけ表示される招待 URL（`/auth/#invite=...`）をコピーし、家族や利用者の端末へ共有する。
4. 受け取った利用者がその URL を開き、表示名を確認して Passkey を登録するとアカウントが作成される。すでに別アカウントでサインイン中の共有端末で開いた場合は、画面上部の案内からログアウトして登録へ進める。

各利用者は `/auth/` で自分の表示名変更、予備端末の Passkey 追加・削除、すべての端末からのログアウトを行える。管理者は `/admin/` でアカウント表示名やロールの変更、無効化、全セッション強制失効、および `family` バックエンド利用時の呼び方・続柄・家族記憶のメンテナンスを行える。

## 4. 端末紛失時の復旧とセッション遮断

### 一般メンバーの端末を紛失した場合

1. 管理者が `/admin/` の「登録メンバー一覧」で対象ユーザーの「全セッションを強制失効」を実行し、紛失端末のログインを直ちに切る。
2. 「端末復旧リンク発行」で 15 分有効の復旧 URL（`/auth/#recovery=...`）を発行して利用者へ共有する。
3. 利用者が新しい端末で Passkey を追加登録した後、管理者が紛失端末の古い Passkey を失効させる（失効時も対象ユーザーの全セッションが遮断される）。不変の `user_id` が維持されるため、家族記憶との紐付けは失われない。

### 唯一の管理者が端末を紛失した場合

管理画面へ入れないため、ホスト側の CLI で自分の `user_id` を確認し、セッション失効と復旧リンク発行を行う。

```sh
docker compose exec sincro-rtc sincro-rtc auth list-users
docker compose exec sincro-rtc sincro-rtc auth revoke-sessions --user-id <user_id>
docker compose exec sincro-rtc sincro-rtc auth create-recovery --user-id <user_id>
```

出力された `url=` を新しい端末で開いて Passkey を追加登録し、ログイン後に `/admin/` から紛失端末の古い Passkey を失効させる。

## 5. バックアップと復元

認証データ（`auth.db`）は名前付きボリューム `sincro-auth-data`（`sincro-rtc` コンテナ内 `/var/lib/sincromisor/auth`）に SQLite WAL モードで保存される。`family` バックエンド利用時は、`agent-data` ボリュームの `mastra.db`（`family_members`・記憶テーブル）と不変の `user_id` で紐付いている。

バックアップ・復元時は整合性を保つため、`sincro-rtc` と `agent-server` を停止した状態で `sincro-auth-data` と `agent-data` の両方を対で保全し、`auth.db` / `mastra.db` に加えて `-wal`・`-shm` ファイルも揃えて扱う。保存領域の詳細は [保存領域設計](../design/infrastructure/storage.md#認証データベースsincro-auth-data) を参照する。

## 6. 分散配置と OBS Studio での注意点

- **分散配置（`COMPOSE_PROFILES=rtc` と `backend,chat,logs` の分離）**:
    - RTC 専用ホスト単体でも、Passkey サインイン・会話認可・`/admin/` のメンバー管理および招待はそのまま動作する。
    - 一方、下流ホストの `agent-server`（4111 番）は管理用ループバック限定（`127.0.0.1:4111`）で公開しない設計のため、既定の `SINCRO_AUTH_AGENT_SERVER_URL=http://agent-server:4111` では RTC 専用ホストから接続できない。分散構成で `/admin/` の家族記憶メンテナンスや呼び方・続柄編集も使う場合は、管理経路の閉域トンネル等で `agent-server` への到達経路を用意したうえで、下流ホストと RTC ホストの両方の `env/secrets.env` に同じ `SINCRO_AGENT_ADMIN_TOKEN` を設定し、RTC ホストの `env/distributed.env` で `SINCRO_AUTH_AGENT_SERVER_URL` を接続先へ合わせる。
- **OBS Studio のブラウザーソース**:
    - Passkey 認証有効時は未認証の OBS ブラウザーソースから会話へ接続できず、画面右上へ認証が必要である旨の軽量案内を表示する。OBS での配信利用では、認証済みセッションを用意するか、配信専用環境を `SINCRO_AUTH_MODE=disabled` で運用する。

## うまくいかないとき

| 症状                                     | 確認すること                                                                                                                                                                                                         |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sincro-rtc` が起動に失敗する            | `docker compose logs sincro-rtc` の `flag` と `detail_code` を確認する。IP リテラル、`localhost` 以外の `http://`、Origin 末尾の `/`、RP ID とホスト名の不一致は起動拒否される                                       |
| Passkey 登録・ログイン時にエラーになる   | ブラウザーで開いている URL のオリジンが `SINCRO_AUTH_ORIGINS` と完全一致しているか、LAN 利用時にプライベート CA の証明書が端末へ信頼導入されているかを確認する                                                       |
| ブートストラップや招待トークンが使えない | 有効期限切れ（ブートストラップ・復旧は 15 分、招待は 24 時間）または使用済みの可能性がある。CLI や `/admin/` から新しいリンクを再発行する                                                                            |
| `/admin/` で家族記憶だけ接続エラーになる | `chat` プロファイルと `agent-server` の起動状態、分散配置時の `SINCRO_AUTH_AGENT_SERVER_URL`（`env/distributed.env`）・`SINCRO_AGENT_ADMIN_TOKEN`（`env/secrets.env`）を確認する（メンバー管理自体は継続利用できる） |
