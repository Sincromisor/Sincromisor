# VoiceSynthesizerでクエリ取得先を切り替え障害時に直接接続へ戻す

## 目的

[VoiceSynthesizer](../../../sincromisor-server/voice-synthesizer/src/voice_synthesizer/VoiceSynthesizer/VoiceSynthesizer.py) から[任意起動の日本語解析サービス](../task-261213154712-analyzer-compose/task.md)を利用できるようにする。日本語処理はサービス側に閉じ、利用側は取得先の選択と障害時の切り替えを担当する。

## 変更範囲

[VoiceSynthesizerProcess.py](../../../sincromisor-server/voice-synthesizer/VoiceSynthesizerProcess.py)、[VoiceSynthesizerWorker.py](../../../sincromisor-server/voice-synthesizer/src/voice_synthesizer/VoiceSynthesizer/VoiceSynthesizerWorker.py)、[VoiceCacheManager.py](../../../sincromisor-server/voice-synthesizer/src/voice_synthesizer/VoiceSynthesizer/VoiceCacheManager.py)、[VoiceSynthesizer.py](../../../sincromisor-server/voice-synthesizer/src/voice_synthesizer/VoiceSynthesizer/VoiceSynthesizer.py)、[stream_logging.py](../../../sincromisor-server/voice-synthesizer/src/voice_synthesizer/stream_logging.py)、[VoiceSynthesizerProcessArgument.py](../../../sincromisor-server/voice-synthesizer/src/voice_synthesizer/models/VoiceSynthesizerProcessArgument.py)、[キャッシュとの接続](../task-261213154712-analyzer-voice-cache/task.md)、`Docker/voice-synthesizer/Dockerfile`、`examples/compose.env`、`compose/voice-synthesizer.yml` を扱う。直接接続を既定とし、サービス選択時だけConsulで正常な `JapaneseAnalyzer` の接続先と `GET /api/v1/JapaneseAnalyzer/statuses` から版を解決する。Goの調停、WebSocket・MessagePack、VOICEVOX本体は変更しない。

## 完了条件と確認

- [x] 逐次・完全音声の両方で、キャッシュにないときに原文と話者を一度送ってクエリを得る。サービス内の方式変更に利用側の変更を要さず、命中時は解析を呼ばない。前後無音、休止長、出力形式、口形と表示用原文は従来どおりVoiceSynthesizer側で扱う。
- [x] サービス未登録・接続不能・`statuses` 取得失敗時はWebSocket接続を落とさず直接接続へ戻す。会話中の解析サービス障害（接続不能・タイムアウト・503）も直接接続へ戻す一方、サービス内で代替済みの応答、入力不正（4xx）、VOICEVOX側の障害（502/504等）では重複要求をしない。クエリ取得後・代替開始前・合成開始前の各境界で取消を確認し、取消後は代替を始めない。追加したHTTP Sessionを接続の `ExitStack` へ組み込み、待機上限と終了処理（初期化途中失敗時の解放を含む）を維持する。失敗・取消を再現し、要求回数と代替音声がサービス経由の通常キーへ保存されないことを確認する。
- [x] 運用ログでクエリ取得元、代替発生、障害時の接続先（`japanese_analyzer` と `voicevox` の区別）を本文・URLなしで記録し、`SINCRO_LOG_SYNTHESIS_ENABLED=false` で本文・カナ・URLが出ないことを既存試験と合わせて確認する。
- [x] 実サービスとVOICEVOXで逐次合成と完全音声の生成を確認し、逐次WAVのサンプル数と口形時刻を照合する。サービス停止時も確認し、直接接続に設定を戻せば追加サービスを外せることを示す。
- [x] [音声合成の設計](../../../documents/design/backend/services/voice-synthesizer.md) に設定・運用ログ・失敗時の挙動を反映し、[総合評価](../task-261213154441-japanese-analyzer-mecari/task.md)へ障害時の結果、切り離しに要した手順と制約を渡す。

全体の目的と分担は[総合評価タスク](../task-261213154441-japanese-analyzer-mecari/task.md)を参照する。

## 確認結果と再現

- 既定は `direct`。任意設定時だけ最初の同期読取りで正常な候補と版を解決する。障害後は同じ接続の残りを直接合成し、解析版キーへの保存を止める。復帰は次の接続で行う。版の切替直後に旧版の命中を避ける場合も再接続する。
- [対象試験](../../../sincromisor-server/voice-synthesizer/tests/test_analyzer_client.py)では逐次・完全とも通常時は原文と話者の送信1回、次の命中時は追加通信0回。接続不能・時間切れ・503は解析1回、直接1回。探索・状態取得失敗は直接1回。サービス内代替、422、502、504、不正応答は直接0回。代替・版違い・情報不足で保存0件、取消後の代替・合成0回を確認した。接続資源の解放、本文ログ無効時の本文・カナ・URLの非出力、未登録時の実WebSocketでの正常終端も確認した。
- [実合成試験](artifacts/smoke.py)ではConsulの探索結果とキャッシュを固定し、実際の解析・合成を通した。四国めたんのスタイル0で「明日、14:30に会えますか？」を逐次・完全の順に生成した。Mecari（規則あり、辞書なし）の逐次PCMは139,776サンプル、解析プロセス停止後の同じ接続と直接設定の新規接続は各134,144サンプル。全件で口形列の累積秒数を48kHzへ換算した値と一致した。完全WAVは24kHzで順に69,888、67,072、67,072フレーム。停止後の両経路で保存予約はなかった。
- [品質比較](../task-261213154713-analyzer-quality/task.md#使用版と再現手順)と同じエンジン・ワーカー・モデルを用意し、解析用18081番を空ける。ルートで `SINCRO_LOG_SYNTHESIS_ENABLED=false uv run --group japanese-analyzer --group voice-synthesizer python tasks/backend/task-261213154712-analyzer-voice-client/artifacts/smoke.py 50021` を実行する。末尾は合成エンジンのループバックポート。実登録の確認は[Composeの先行試験](../task-261213154712-analyzer-compose/task.md#確認結果)を参照する。
- 配布例のCompose構文とサービス一覧で通常構成に解析が増えず、併用できることを確認した。[切り離し](../../../documents/design/infrastructure/compose.md#日本語解析サービス)は取得先を戻して合成側へ反映し、解析を停止してプロファイルを外す。既存キャッシュの削除とモデルの移動は不要。時間切れ時には先方の処理と代替が重なり得る。
- 音声合成のpytestは186件通過、中央ログ結合専用1件をスキップ。ty・Ruff整形・Prettierを確認。Ruffの変更対象の指摘は変更前からのモジュール名4件（N999）のみ。設定、接続寿命、取消と保存条件の説明を点検し、設計索引からの導線を確認した。
