# 認識保存と合成キャッシュを使わない構成の起動依存を外す

## 背景と目的

アプリで保存を無効にしても、[認識器](../../../compose/speech-recognizer-cpu.yml)と[合成サービス](../../../compose/voice-synthesizer.yml)はS3初期化や認証ラッパーに依存する。保存先なしの起動を可能にする。

## 完了条件

- [x] 合成キャッシュが `off` なら合成のRedis・S3への起動依存、認証用の読込み・マウントを省ける。認識の `off` / `local` では認識器のS3依存も省ける。ローカル保存は書込み可能な保存先を明示する。
- [x] 合成キャッシュか認識保存がS3を必要とする場合は、その利用側の初期化・認証・死活確認を維持する。両方不要ならSeaweedFS・初期化・登録を、キャッシュ不要ならRedisを起動・監視対象から外せる。既存ボリュームは変更・削除しない。

## 変更範囲

[Compose入口](../../../compose.yml)と対象サービス定義、`Docker/service-initializer/`、[bandog](../../../Docker/consul/bandog.sh)、`examples/compose.env` と機能別設定例、[Compose](../../../documents/design/infrastructure/compose.md)と[保存設計](../../../documents/design/infrastructure/storage.md)。起動対象の選択はルートで展開できるようにし、サービス設定と矛盾させない。軽量構成の他のサービス選択は別件。

## 確認方法

標準、両方不要、認識だけS3利用の代表例でComposeの依存・監視・マウントを確認する。保存先なしで認証ラッパー待ちにならず、実際の認識と合成の接続を受け付けることを確認する。

## 確認結果

Compose の構成試験23件とシェル構文検査が成功。両方の保存を無効にして初期化・登録を確認し、Consul から CPU 認識器と合成サービスに接続して短文の合成終端を受信した。
