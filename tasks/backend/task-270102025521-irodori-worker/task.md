# Irodoriの省メモリ合成を常駐ワーカーへ接続する

## 背景と目的

[irodori-cpuのworker仕様](https://github.com/nyosegawa/irodori-cpu/blob/main/docs/worker.md)（2027-01-02参照）を利用し、省メモリ設定で日本語を合成する。

## 完了条件

- [x] `SINCRO_IRODORI_MODEL`、`SINCRO_IRODORI_THREADS`、`SINCRO_IRODORI_LOW_MEMORY`、`SINCRO_IRODORI_CODEC_DECODER` を起動引数へ変換する。軽量構成の初期値は `irodori-tts-v5-mf`、INT8、2スレッド、省メモリ有効、`fast-24k`。標準デコーダーも選べる。参照音声なしで動作する。
- [x] 共通の子プロセス管理で `ready` と応答ID・連番・終端を検証し、`worker` が返す48kHzモノラルPCMを二重に変換せず共通区間へ渡す。モーラは空配列。再現可能な合成条件を識別し、特定できない場合はキャッシュ対象外とする。

## 変更範囲

[合成パッケージ](../../../sincromisor-server/voice-synthesizer/src/voice_synthesizer/)内のIrodori接続と設定、[合成設計](../../../documents/design/backend/services/voice-synthesizer.md)。利用者の声の登録・学習、モーラの推定は含めない。設定例とコンテナ配線は [選択した合成エンジンだけをComposeで起動する](../../infrastructure/task-270102025521-tts-compose-selection/task.md) で公開する。

## 確認方法

実ワーカーで短文と続く別発話を合成し、PCM長・先頭・終端を確認する。異常応答と途中取消後の隔離を固定例で確認する。

## 確認結果

両デコーダーをオフラインで起動し、最初の発話53,760標本と、途中取消後の次の発話96,000標本を確認した。設定・異常応答・取消の9テスト、Ruff、型と構造の検査に成功した。
