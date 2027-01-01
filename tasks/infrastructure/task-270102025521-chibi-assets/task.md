# chibi-ttsの実行環境と量子化モデルを配布用に準備する

## 背景と目的

[chibi-runtime](https://github.com/simulacra-inc/chibi-runtime) のNode.js向けWebAssembly実行環境を用意する。2027-01-02参照。対象は0.6.0のTTS・読み推定とカタログの版・ハッシュ照合。

## 完了条件

- [x] [VoiceSynthesizer用イメージ](../../../Docker/voice-synthesizer/)にchibi向けビルドを設け、対応するNode.js、ランタイム、chibi-ttsとchibi-yomiのINT4・INT8、英単語辞書を準備できる。取得元・版・整合性・利用条件を明記する。
- [x] ローカル資材から選択した精度で読みと合成を初期化し、欠損や不一致を検出する。実行時の外部取得やPyTorchの導入を必要としない。標準イメージやGitに重みを追加しない。

## 変更範囲

専用ビルドと資材準備・配置を[保存設計](../../../documents/design/infrastructure/storage.md)と[合成設計](../../../documents/design/backend/services/voice-synthesizer.md)に同期する。ワーカー実装は [chibi-ttsとchibi-yomiで日本語音声を合成する](../../backend/task-270102025521-chibi-worker/task.md)、Composeは [選択した合成エンジンだけをComposeで起動する](../../infrastructure/task-270102025521-tts-compose-selection/task.md)。

## 確認方法

配布用の実行環境でネットワークを使わず両精度を順にロードし、日本語の短文から24kHzの非空音声を取得する。欠損時のエラーを確認する。

## 確認結果

専用イメージでネットワークを切り、INT4とINT8を別々に初期化した。短文で24kHzの音声をそれぞれ27,648標本、27,392標本取得し、空の英単語辞書を拒否することも確認した。
