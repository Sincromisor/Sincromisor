# chibi-ttsとchibi-yomiで日本語音声を合成する

## 背景と目的

[chibi-tts](https://github.com/simulacra-inc/chibi-tts) と [chibi-runtime](https://github.com/simulacra-inc/chibi-runtime)（2027-01-02参照）の読み推定と合成をサーバー側で実行する。

## 完了条件

- [x] `SINCRO_CHIBI_PRECISION=int4|int8` と `SINCRO_CHIBI_VOICE=mio|yamato` を受け取る。初期値は `int8` と `mio`。常駐するNode.js子プロセスで選択精度の読み推定・合成モデルだけを初期化し、共通の要求と終了処理に接続する。
- [x] 24kHzの出力を48kHzモノラル符号付き16ビットPCMに変換し、先頭本文と空のモーラ列を共通区間へ渡す。文の順序と音声長を保ち、キャッシュ識別に話者・精度・読みと合成の資材版を渡せる。

## 変更範囲

[合成パッケージ](../../../sincromisor-server/voice-synthesizer/src/voice_synthesizer/)の接続処理、Node.jsの合成処理と同梱、[合成設計](../../../documents/design/backend/services/voice-synthesizer.md)。ブラウザー内合成、追加学習、音素時間からの口形生成は含めない。設定例とコンテナ配線は [選択した合成エンジンだけをComposeで起動する](../../infrastructure/task-270102025521-tts-compose-selection/task.md) で公開する。

## 確認方法

実資材で異なる精度と話者の代表例を合成し、変換前後の再生時間、連続要求と取消後の次要求を確認する。不正な話者で暗黙に別音声を返さない。

## 確認結果

INT8のmioとINT4のyamatoで、先頭区間・取消後の次発話・終端を確認した。短文ではそれぞれ66,048標本と55,296標本で、24kHzの原音を2倍の標本数で再生する。設定テスト、不正話者の拒否、静的検査を通過した。
