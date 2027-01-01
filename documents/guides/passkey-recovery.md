# Passkey認証の復旧と運用

## 目的と前提

Passkey 認証を有効化している環境で、端末紛失時のセッション遮断・復旧、認証データのバックアップ・復元、および分散配置・OBS Studio 併用時の注意点をまとめた手順である。導入と招待は [Passkey認証の導入とメンバー招待](passkey-setup.md) を参照する。

## 1. 端末紛失時の復旧とセッション遮断

### 一般メンバーの端末を紛失した場合

1. 管理者が `/admin/` の「登録メンバー一覧」で対象ユーザーの「全セッションを強制失効」を実行する。
2. 「端末復旧リンク発行」で 15 分有効の復旧 URL（`/auth/#recovery=...`）を発行し、利用者へ共有する。
3. 利用者が新しい端末で Passkey を追加登録した後、管理者が紛失端末の古い Passkey を失効させる（失効時も全セッションが遮断される）。不変の `user_id` が維持されるため家族記憶との紐付けは失われない。

### 唯一の管理者が端末を紛失した場合

ホスト側のリポジトリルートで CLI を実行し、`user_id` 確認・セッション失効・復旧リンク発行を行う。

```sh
docker compose exec sincro-rtc sincro-rtc auth list-users
docker compose exec sincro-rtc sincro-rtc auth revoke-sessions --user-id <user_id>
docker compose exec sincro-rtc sincro-rtc auth create-recovery --user-id <user_id>
```

出力された `url=` を新しい端末で開いて Passkey を登録し、ログイン後に `/admin/` から紛失端末の古い Passkey を失効させる。

## 2. バックアップと復元

認証データ（`auth.db`）は名前付きボリューム `sincro-auth-data`（`/var/lib/sincromisor/auth`）に SQLite WAL モードで保存される。`family` バックエンド併用時は、`agent-data` ボリュームの `mastra.db` と `user_id` で紐付いている。

整合性を保つため、`sincro-rtc` と `agent-server` を停止した状態で `sincro-auth-data` と `agent-data` の両方を対で保全し、`auth.db` / `mastra.db` に加えて `-wal`・`-shm` ファイルも揃えて扱う。詳細は [保存領域設計](../design/infrastructure/storage.md#認証データベースsincro-auth-data) を参照する。

## 3. 分散配置と OBS Studio での注意点

- **分散配置（`rtc` と `backend,chat,logs` の分離）**: RTC 単体でもサインイン・会話認可・`/admin/` のメンバー管理は動作する。`/admin/` から下流ホストの家族記憶メンテナンスも使う場合は、管理経路の閉域トンネル等で `agent-server`（`127.0.0.1:4111`）への到達経路を用意し、両ホストの `env/secrets.env` に同じ `SINCRO_AGENT_ADMIN_TOKEN`、RTC ホストの `env/distributed.env` に `SINCRO_AUTH_AGENT_SERVER_URL` を設定する。
- **OBS Studio**: Passkey 有効時は未認証のブラウザーソースから会話接続できない。認証済みセッションを用意するか、配信専用環境を `SINCRO_AUTH_MODE=disabled` で運用する。
