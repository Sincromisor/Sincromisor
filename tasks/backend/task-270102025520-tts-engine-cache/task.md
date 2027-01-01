# 合成方式と話者ごとに音声キャッシュを分離する

## 背景と目的

[既存のキャッシュ](../../../sincromisor-server/voice-synthesizer/src/voice_synthesizer/analysis_cache.py)と保存結果はVOICEVOXのクエリを前提とする。他のエンジンの話者やモデルを変更しても異なる音声が再利用されないようにする。

## 完了条件

- [x] 新しい逐次合成ではエンジン、モデル・版、話者、量子化・デコーダー・速度など出力を決める条件と本文を識別する。両保存先で同じ区別を使い、条件を特定できない場合は参照・保存しない。既存VOICEVOXのキー・保存形式と衝突させない。
- [x] VOICEVOXのクエリなしで音声・モーラを保存、復元できる。`off` と `short` の除外、正常完了後だけの保存、既存の保存枠とS3命中時の昇格を守る。

## 変更範囲

[音声キャッシュ](../../../sincromisor-server/voice-synthesizer/src/voice_synthesizer/VoiceSynthesizer/VoiceCacheManager.py)、[保存担当](../../../sincromisor-server/voice-synthesizer/src/voice_synthesizer/cache_writer.py)、[保存設計](../../../documents/design/infrastructure/storage.md)。内部保存形式だけを扱い、既存データの移行・削除やエンジン実装は含めない。

## 確認方法

固定PCMを使い同一条件の復元と、モデル・話者を変えた不一致を確認する。対象外の長文と取消で保存されず、既存VOICEVOXのデータを読めることを確認する。

## 確認結果

音声合成251テスト成功、1件スキップ。既存保存形式の検査8件、方式・話者・精度・デコーダーのキー分離、取消、キャッシュ再生と昇格を確認した。Ruff、型・構造検査を通過した。
