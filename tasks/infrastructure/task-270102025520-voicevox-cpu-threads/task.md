# VOICEVOXのCPUスレッド数を設定可能にする

## 背景と目的

[起動スクリプト](../../../Docker/voicevox/start-voicevox.sh)が `--cpu_num_threads 4` を固定している。少ないCPUを認識と共用できるようにする。

## 完了条件

- [x] `SINCRO_VOICEVOX_CPU_THREADS` で正の整数を指定でき、未指定時は4とする。明示した不正値をエンジン起動前に拒否する。
- [x] 1スレッドを選択しても既存の逐次合成とConsul登録・終了処理が変わらない。

## 変更範囲

`examples/env/advanced.env`、`compose/voice-synthesizer.yml`、VOICEVOXの起動スクリプトと[合成設計](../../../documents/design/backend/services/voice-synthesizer.md)を同期する。他のエンジンやモデル選択は対象外。

## 確認方法

配布設定と起動引数を既定・1・不正値で確認し、1スレッドの短文合成で先頭PCMと完了を確認する。速度の固定基準は設けない。

## 確認結果

配布設定で既定4と明示1、0の引き渡しを確認し、空欄・0・負数・小数・文字列の起動を拒否した。隔離したConsulとVOICEVOXで1スレッドの短文合成を実行し、先頭9,600バイト、完了まで55,340バイトのWAVと登録解除を確認した。
