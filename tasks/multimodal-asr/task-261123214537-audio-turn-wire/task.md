# 音声発話を分割転送し確定字幕前の句を合成できる契約を追加する

## 背景と目的

従来の `TextProcessorResult` は元の要求文・履歴を持ち、Go が照合した元バイト列を VoiceSynthesizer に転送する。直接入力では最初の句を合成する時点で利用者の文がまだ決まっていない。

## 変更範囲

直接入力専用の試作経路を加える。Go の `internal/pipeline/{protocol,client}`、Python の `sincro-models`、TextProcessor と VoiceSynthesizer の通信境界を同一変更で更新し、MessagePack の破壊的変更として契約文書に記す。既存の確定文チャットと `sincro` は従来の要求と照合を使う。本タスクの範囲は実際に送受信できる通信部と合成への受渡しまで。会話全体の進行は後続で接続する。

## 完了条件

- [ ] セッション・処理世代・発話 ID と順序を用い、音声区間・終端、別着する確定字幕、途中句、確定済みの一組、拒否・取消・失敗（操作結果の通知を含む）を区別できる。途中句には空の利用者文、偽の履歴・スコアを要求しない。
- [ ] 16 kHz・モノラル・s16le の一発話を符号化後の各 MessagePack が現行の2 MiB以内になるよう分割する。Python の再構成用バッファは最初の区間からバイト数と保持期限を制限し、不完全な発話を解放する。全区間の順序と完結を検査し、不足・重複・旧世代で別の生成を開始しない。
- [ ] 直接入力の中間句を、元の要求文なしで Go が照合し、VoiceSynthesizer が1句として合成できる。会話の確定と合成区間の完了は区別し、既存の音声・モーラ契約は保持する。

## 確認方法

本番の Go クライアントと Python の復号・応答・合成入口を結ぶ。70秒分（2,240,000バイト）の PCM を合計で2 MiBを超える一発話の複数の Extractor 差分として送り、接続維持と復元バイト一致を確認する。欠けた区間、最終字幕に先行する句と従来形式の句を対象にする。ここではモデル推論は不要。

[音声の受け渡し](../../../documents/migration/multimodal-asr/turn-and-memory.md)・[同期するパイプライン契約](../../../documents/design/contracts/audio-pipeline-websocket.md)・[現行の送信処理](../../../sincromisor-server/sincro-rtc/internal/pipeline/client/transfer.go)
