# 選択した合成エンジンだけをComposeで起動する

## 背景と目的

合成方式の指定から配布イメージと起動サービスを一意に選ぶ。RTCが通知する口形方式と実際の音声を揃える。

## 完了条件

- [x] ルートの `SINCRO_SYNTHESIZER_ENGINE` をComposeの選択とRTC・合成プロセスへ共通に渡す。既定のVOICEVOXを維持し、`irodori` / `chibi` は該当ビルド・資材だけを使う。VOICEVOX・日本語解析サービスへの不要な起動依存や監視を外す。
- [x] [Irodoriの省メモリ合成を常駐ワーカーへ接続する](../../backend/task-270102025521-irodori-worker/task.md) と [chibi-ttsとchibi-yomiで日本語音声を合成する](../../backend/task-270102025521-chibi-worker/task.md) の設定例・初期値、資材準備、マウント、切替時の再作成を案内する。配布イメージの識別とソースからのビルドを揃え、非選択モデルの準備を要求しない。
- [x] 合成サービスの登録名・接続先を維持し、選択方式の準備後に正常を返す。構成の検査やイメージ棚卸しが異なる方式のタグを混同しない。

## 変更範囲

`examples/compose.env`、`examples/env/*.env`、[Compose入口](../../../compose.yml)、`compose/voice-synthesizer.yml`、`compose/japanese-analyzer.yml`、監視・イメージ管理と[Compose](../../../documents/design/infrastructure/compose.md)・[イメージ公開設計](../../../documents/design/infrastructure/image-publishing.md)が対象。軽量プロファイルや新しい推論処理は含めない。

## 確認方法

配布設定で3方式の対象サービスと変数を照合する。追加方式ではコンテナ内から `curl -f http://localhost:8005/api/v1/VoiceSynthesizer/statuses` の成功とConsul経由の合成を確認する。

## 確認結果

合成方式ごとの構成試験と棚卸し・公開処理の模擬試験、配布先とビルド対象の照合が成功。両方式の実コンテナで死活確認と Consul 経由の合成を確認。Irodori のモデルと uv のキャッシュ先を分離した。
