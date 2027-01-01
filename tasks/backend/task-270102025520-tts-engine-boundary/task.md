# 逐次音声合成の共通処理をVOICEVOXから分離する

## 背景と目的

[逐次配信](../../../sincromisor-server/voice-synthesizer/src/voice_synthesizer/voice_stream.py)は `VoiceVoxQuery` からモーラを生成し、合成完了や診断にもクエリを要求する。別方式でも同じ転送処理を使えるようにする。

## 完了条件

- [x] 音声合成の内部境界を、合成要求と取消を受け、48kHzモノラル符号付き16ビットのPCMと任意のモーラ列を返す形にする。既存のVOICEVOX用クエリ取得・解析版照合・口形計算を専用実装へ閉じ込める。
- [x] 共通側が区間化、先頭本文、空配列を含むモーラ列、通番と標本位置、正常・取消終端と計測を扱う。中断時は生成元を閉じ、失敗を正常終端にしない。VOICEVOXの完全音声経路と既存キャッシュを維持する。

## 変更範囲

[合成ワーカー](../../../sincromisor-server/voice-synthesizer/src/voice_synthesizer/VoiceSynthesizer/)、[転送処理](../../../sincromisor-server/voice-synthesizer/src/voice_synthesizer/stream_delivery.py)、[合成設計](../../../documents/design/backend/services/voice-synthesizer.md)。[区間契約](../../../documents/design/contracts/audio-pipeline-websocket.md)の形式は変えない。エンジン追加、方式選択、新しいキャッシュ形式は別件。

## 確認方法

モーラなしの固定PCMを実際の転送処理に通し、先頭・後続・終端と途中取消を確認する。既存VOICEVOXの生成・命中テストでモーラと音声長を照合する。

## 確認結果

モーラを持たないPCMの区間化と取消時の生成元の終了を追加確認した。音声合成テスト247件成功、1件スキップ。Ruff、型検査、構造検査に成功した。
