# 評価: task-261227045735-voice-pipeline-critical-path-analysis

## 判定

PASS

## 根拠

- 受け入れ条件 1（横断集計スクリプトと単体テスト）:
    - [analyze_turn_timeline.py](artifacts/analyze_turn_timeline.py) は Python 標準ライブラリのみで動作し、`session_id`・`speech_id`（および二巡目の `sequence_id` 解決）で 1 ターンを横断集計する。P50 / P95 は各ターンの E2E 標本から線形補間で算出しており、サービス単体 P95 の合算を行わない契約が [test_analyze_turn_timeline.py](artifacts/test_analyze_turn_timeline.py) の `test_anticorrelation` を含む 6 件の試験で検証されている。
- 受け入れ条件 2（同時録音計測手順・突合スクリプト・原本分離）:
    - [measure_audio_latency.py](artifacts/measure_audio_latency.py)（単体テスト 3 件）および [measurement-procedure.md](artifacts/measurement-procedure.md) に、48kHz 16-bit ステレオ WAV のサンプル差から ms 換算する手順とログ突合手順が再現可能に整備されている。
    - 非公開原本（WAV・未加工 JSONL・対応表・`SHA256SUMS`）は `.gitignore` 除外下の `work/private-artifacts/task-261227045735-voice-pipeline-critical-path-analysis/` へ分離され、ディレクトリ権限 `700`・原本権限 `600`・`sha256sum -c SHA256SUMS` 全 13 件一致を確認した。
    - 原本 JSONL / WAV / メタ JSON に対して集計スクリプトおよび同時録音スクリプトを再実行し、[benchmark-summary.json](artifacts/benchmark-summary.json) と [task.md](task.md) の全 6 条件（A1・A2・B1・B2・B3・B4）の数値が一致すること（段階別 P50 / P95 の不一致 0 件）をスポット検証した。なお、ジッターバッファ遅延の P95 は標本順位 `floor(0.95 * (n - 1))`、A2 同時録音の 12 入力結合は休止結合幅 1400ms 以上の条件で一致する。
- 受け入れ条件 3（2 構成以上の実測と条件分離）:
    - 標準 GPU 構成（A1 `chat` 12 ターン、A2 `sincro` 12 入力 / 13 確定、B4 アイドル復帰対照 2 ターン）と GPU 資源制約構成（B1 `int8` + `partial_mode=cpu` 定常 12 ターン、B2 同時 2 セッション競合 8 ターン、B3 アイドル復帰 3 ターン）で、短文 4・中文 4・休止含む発話 4 の実測を行い、定常・アイドル復帰・キュー待ち競合およびキャッシュ命中（`redis`）と新規合成（`generated`）、さらに A1 初回ターンの `llama-server` スリープ復帰や初回起動コールドスタートを混同せず切り分けて記録している（`workflow-reference.md` の交絡回避・標本健全性の基準を満たす）。
- 受け入れ条件 4（優先順位・目標条件・既存決定の再調整判断）:
    - 後続 4 タスクの優先順位（P1 終端待機最適化 → P2 発話単位キャンセル → P3 確定時 STT テール削減 → P4 投機的 LLM 生成）と数値目標、および既存決定 4 項目（Go 300ms 初期バッファ維持、VOICEVOX 0.43 秒先頭区間維持、投機的 TTS 見送り、句分割規則維持）の判断は、いずれも単一接続 42 ターンの `buffer_ready_ms` 最大 4.2 ms、B2 の CPU 版 VOICEVOX 競合（P50 411 ms → 983 ms、最大 2,493 ms）などの実測値と整合している。
- 受け入れ条件 5（未計測事項の明記と環境一般分類）:
    - `cpu-chat` 単独運用、実人間の自然発話、広域網高ジッター・パケットロス、固有名詞辞書補強・N-best 再デコード有効時、大型 LLM 同居時の 5 項目を未計測・限界として明示し、「問題なし」とみなしていない。ハードウェア・モデル・設定値は一般分類と公開設定値で記載している。
- 公開境界チェック（`tasks/publication-boundary.md`）:
    - `task.md`・`meta.yaml`・`artifacts/` 配下の全ファイル（最大 26.8 KiB、5 MiB 未満）を点検し、特定開発環境のホスト名・IP・トークン・実 `session_id`・会話本文・実音声・個人情報・運用履歴の混入がないことを確認した。Docker イメージ ID と容量記録は `documents/rules/docker-compose.md` の追跡・後片付け要件に沿う記述であり、非公開環境情報を含まない。`npm run tasks:check` および `npm run tasks:fixlinks -- --check` 通過。
- テスト・静的検査・Markdown・コメント品質:
    - `PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s tasks/performance/task-261227045735-voice-pipeline-critical-path-analysis/artifacts -p "test_*.py" -v`: 9 件すべて通過。
    - `UV_CACHE_DIR=/tmp/sincromisor-task-uv-cache UV_NO_SYNC=1 uv run --project sincromisor-server --group dev ruff check` / `ruff format --check`: 通過。
    - `node_modules/.bin/prettier --check`（`task.md`、`artifacts/measurement-procedure.md`）: 通過。常体・見出し階層・相対リンク・言語規則（`documents/rules/coding-md.md`）に違反なし。
    - スクリプトの docstring・インラインコメントおよび `# ruff: noqa: PT009  # reason: ...` は `documents/rules/source-comments.md` および `documents/rules/coding-py.md` の基準を満たしており、役割・単位・推定照合の制約・旧ログ互換が単体で読み取れる（コメント点検: PASS）。
- 推奨された追加作業（`partial_mode=cpu` の単一推論スレッド競合分離）の妥当性所見:
    - 実コードを確認したところ、`RecognizerExecution`（[recognizer_execution.py](../../../sincromisor-server/sincro-recognizer/src/sincro_recognizer/recognizer_execution.py)）が `ThreadPoolExecutor(max_workers=1, thread_name_prefix="asr")` で全認識要求を直列化しており、`PartialRecognitionSession._recognize_cpu_partial`（[partial_session.py](../../../sincromisor-server/speech-recognizer-nemo/src/speech_recognizer_nemo/partial_session.py)）の Kodama CPU 暫定推論も同じ単一スレッド上で実行される構造になっている。B2 原本でも 1 ターンあたり 7〜15 回の暫定 CPU 実行（累計 2.4〜7.2 秒）が別接続の確定 GPU 認識を最大 `queue_wait_ms=1,073.6 ms`・`pending_ms=1,215.0 ms` ブロックしていたことが裏付けられた。
    - したがって、CPU 暫定実行の別スレッド化または確定要求の優先スケジューリングを別タスクとして起票する提案は妥当である。設計時は、発話切替・確定・切断時の `_cpu_session` 解放や `prewarm` 予約の順序整合を維持しつつ、CPU スレッド増加で Smart Turn や CPU 版 VOICEVOX を圧迫しないよう同時上限を設ける点に留意する必要がある。

## 残課題

- なし
