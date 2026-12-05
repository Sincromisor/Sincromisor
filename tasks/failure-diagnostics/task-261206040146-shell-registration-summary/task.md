# シェルのConsul登録ログに重大度を付けて正常な再登録をまとめる

## 背景と変更範囲

[共通の登録スクリプト](../../../Docker/common/service-register.sh)は定期更新ごとに開始・成功ログを出力し、失敗行にも `level` が付いていない。また、同スクリプトは[Redis起動スクリプト](../../../Docker/redis/start-redis.sh)（共通ループ利用）と[VOICEVOX起動スクリプト](../../../Docker/voicevox/start-voicevox.sh)（独自ループから登録関数を直接呼び出し）の双方から利用されている。さらに[フロントエンドの起動スクリプト](../../../Docker/sincro-frontend/start-caddy.sh)にも同じ `service_registration` の単発出力がある。共通スクリプトとその利用元、およびフロントエンドの単発出力を対象とする。

## 完了条件

- [x] 共通スクリプトおよびその利用元（Redis・VOICEVOX）の定期再登録では、初回登録、アドレス変更、登録失敗、登録解除を即時に記録し、安定時の定期更新は対象期間と成功件数をまとめた定期要約ログにする。再登録を継続できる経路では失敗後の最初の成功（復旧）も即時に記録する。各周期のConsul登録の呼び出しと、失敗時の終了コード契約（`set -e` 下での異常終了や停止シグナル応答性を含む）を維持する。
- [x] 共通スクリプト側・フロントエンド側双方で `event=service_registration`、`stage`（`register` / `deregister` 等）、`outcome`、`level` を揃え、失敗は `level=error`、正常な完了は `level=info` で検索できる。Consulの応答本文や接続先はログに出さない。フロントエンドは単発登録のまま扱う。

## 確認方法

モックの `consul` コマンドと待機処理で再登録ループを動かし、連続成功、失敗、復旧（継続可能な構成）のログ出力と実際の呼び出し回数・終了コードを確認する。[フロントエンド登録テスト](../../../scripts/tests/frontend-consul-registration.test.mjs)で単発登録の終了コードと出力項目を確認する。[ログ基盤設計](../../../documents/design/infrastructure/logging.md)には共通項目と定期要約ログの読み方を記す。

## 確認結果

モックConsulと待機処理で、6回の登録、安定3件の要約、失敗コード7と復旧、IP変更時の旧ID解除を確認した。フロントエンドの単発登録失敗とCaddy終了コードの試験も通過した。
