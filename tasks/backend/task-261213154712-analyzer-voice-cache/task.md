# 日本語解析の方式と版ごとに合成音声キャッシュを分ける

## 目的

同じ本文・話者でも解析条件で発音が変わる。[クエリAPIの版と代替情報](../task-261213154711-analyzer-query-api/task.md)を使い、古い音声や障害時の代替音声が通常の解析結果として再生されることを防ぐ。

## 変更範囲

[VoiceCacheManager.py](../../../sincromisor-server/voice-synthesizer/src/voice_synthesizer/VoiceSynthesizer/VoiceCacheManager.py)、[voice_stream.py](../../../sincromisor-server/voice-synthesizer/src/voice_synthesizer/voice_stream.py)、[cache_writer.py](../../../sincromisor-server/voice-synthesizer/src/voice_synthesizer/cache_writer.py) の読取・保存・昇格を対象とする。[VoiceSynthesizerRequest.py](../../../sincromisor-server/sincro-models/src/sincro_models/VoiceSynthesizerRequest.py) のMessagePack契約は変えず、解析条件と実際の取得結果をテストから渡せるようにする。Consul・HTTPへの接続は[利用側の統合](../task-261213154712-analyzer-voice-client/task.md)へ委ねる。

## 完了条件と確認

- [x] 逐次（`stream_voice`）・完全音声（`get_voice`）の両方で、直接接続の既存キーと無音条件を維持し、サービス経由では解析方式とモデル・辞書・調整規則の版を安全なキー形式（特殊文字や長さでRedis/S3キーを壊さない正規化またはハッシュ）で区別する。Goとの要求形式や保存済みデータの削除を伴わない。
- [x] Redis・S3の対象試験で、逐次・完全音声の両経路とも同条件の命中時にクエリ生成を呼ばず、条件が異なれば誤って命中しない。S3からRedisへの昇格と、`cache_writer.py` の `model_copy(deep=True)` を含む非同期保存でも要求時の解析条件付きキーを維持する。
- [x] サービス内での代替発生時、利用側での直接接続への障害代替時、参照時と返却時の版が異なる場合、または版を識別できない結果では、サービス経由の通常キーに保存しない（保存を省略する）ことを試験する。方針を[音声合成の設計](../../../documents/design/backend/services/voice-synthesizer.md)に記す。

全体の目的と分担は[総合評価タスク](../task-261213154441-japanese-analyzer-mecari/task.md)を参照する。

## 確認結果

- 直接接続の完全音声では既存キーを、逐次では既存の前後無音付きキーを維持した。サービス経由では両方で無音条件と方式・版の組を分けた。参照時の条件とクエリ取得後の結果を要求単位で渡す。HTTP接続は利用側のタスクに残る。
- [追加試験](../../../sincromisor-server/voice-synthesizer/tests/test_analysis_cache.py)20件で、インメモリーのRedis・S3代替と実際の合成制御・保存スレッドを接続した。両経路で深いコピー後の保存、S3命中からRedis昇格と再命中、クエリ呼出し回数、方式・モデル・辞書・規則・無音の分離、長い特殊文字列、代替・版違い・情報欠落時の保存省略を確認した。
- 音声合成のpytestは144件通過、中央ログ結合試験専用の1件をスキップ。ty、変更対象のRuff整形、Prettier、リンク検査は通過。Ruffの変更対象の指摘は既存の `VoiceCacheManager.py` のファイル名（N999）だけで、変更前から同じ指摘が出ることを確認した。
