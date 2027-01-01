# IrodoriのCPU実行環境とモデルの準備手順を用意する

## 背景と目的

GPUのない環境で[公式irodori-cpu](https://github.com/nyosegawa/irodori-cpu)のLinux x64版と日本語モデルを再現可能な形で準備する。2027-01-02参照。対象はv0.2.1の `worker`、v5-Small-MFのQ8_0とFast Decoder。

## 完了条件

- [x] [VoiceSynthesizer用イメージ](../../../Docker/voice-synthesizer/)のIrodori向けビルドとモデル準備方法を用意する。実行物と資材の版・取得元・整合性検証・利用条件を明記し、再配布できない資材は利用者が事前配置できるようにする。
- [x] 準備済み資材で `irodori-cpu worker` がオフラインで `ready` を返す。資材不足を自動ダウンロードで隠さない。標準イメージやGitにモデルを追加しない。

## 変更範囲

専用ビルドとモデル保存先を[保存設計](../../../documents/design/infrastructure/storage.md)と[合成設計](../../../documents/design/backend/services/voice-synthesizer.md)に同期する。実際の要求処理は [Irodoriの省メモリ合成を常駐ワーカーへ接続する](../../backend/task-270102025521-irodori-worker/task.md)、イメージ選択は [選択した合成エンジンだけをComposeで起動する](../../infrastructure/task-270102025521-tts-compose-selection/task.md)。

## 確認方法

準備した実行環境で外部通信なしに `--low-memory --codec-decoder fast-24k` を指定して起動し、短文を `voice=none` で合成する。欠損の検出を確認する。

## 確認結果

専用イメージをビルドし、通信を無効にして欠損時の起動拒否を確認した。読み取り専用の準備済み資材で省メモリ・2スレッド・Fast Decoderを使い、起動完了から短文の53,760標本と正常終端まで確認した。
