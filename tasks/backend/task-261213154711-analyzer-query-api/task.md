# 日本語解析サービスでVOICEVOX標準クエリを返す

## 目的

日本語解析の手順を利用側に持ち込まず、一度の要求で合成に使えるクエリを返す。VOICEVOX標準解析を独立サービス経由でも呼べるようにし、後続でサービス追加分の負担を測れるようにする。

## 変更範囲

`sincromisor-server/japanese-analyzer/` に独立したHTTPサービスを作る。初期実装は標準解析のみとし、[VoiceVox.py](../../../sincromisor-server/voice-synthesizer/src/voice_synthesizer/VoiceSynthesizer/VoiceVox.py) と同じ話者指定でVOICEVOXの `/audio_query` を利用する。単体起動時の待受先とVOICEVOX接続先は起動設定で受け取り、後続でConsul解決へ差し替えられる境界とする。

ルート `pyproject.toml` にワークスペースメンバーと独立グループ `japanese-analyzer`（`full` や他サービス依存へ混入させない）を追加して `uv.lock` を更新し、既存の全PythonサービスDockerfile（`uv sync --locked` を使う6サービス）へメンバー宣言の配置を同期して既存ビルドを壊さない。共通ログには `SincromisorLoggerConfig` を使い、[probe_logging.py](../../../sincromisor-server/sincro-config/src/sincro_config/probe_logging.py) に `JapaneseAnalyzer` を追加して死活確認ログの要約・識別を揃える。Mecariの組込み、配備、利用側の変更は別タスクで行う。

## 完了条件と確認

- [x] `POST /api/v1/JapaneseAnalyzer/voicevox/audio_query` にJSONで `text` と `style_id` を渡すと、[VoiceVoxQuery](../../../sincromisor-server/sincro-models/src/sincro_models/VoiceVoxQuery.py) として読めるJSONが返る。実エンジンへの直接要求と同一条件で読み・モーラ・話者指定を確認し、追加の解析処理なしで合成できる。
- [x] `GET /api/v1/JapaneseAnalyzer/statuses` は選択した解析方式の準備完了後にHTTP 200と現在の解析方式・キャッシュ参照用の版識別子をJSONで返し、準備未完了時はHTTP 503を返す。`POST /api/v1/JapaneseAnalyzer/voicevox/audio_query` ではクエリ本体のJSON形式を変えず、要求ごとの実際の解析方式・版識別子・代替有無をHTTP応答ヘッダーで識別できるようにする。
- [x] 入力不正（空文字や型・範囲不正の4xx）、解析サービスの未準備・利用不能（503）、VOICEVOX側の失敗（502/504等）をHTTPステータスで区別する。待機に上限を設け、VOICEVOXの失敗を自動再試行しない。失敗応答と運用ログに本文や要求URLを含めないことを試験する。
- [x] 内部APIの要求例、応答・ヘッダー契約、版と代替の識別方法、失敗時の扱い、単体起動・疎通手順を `documents/design/backend/services/japanese-analyzer.md` に記し、[設計索引](../../../documents/design/index.md) から辿れるようにする。

## 確認結果

- 静的検査・型検査・単体およびHTTP統合試験
    - `uv run --no-config --offline --group dev ruff check` / `ruff format --check`: 通過
    - `uv run --no-config --offline --group dev --group japanese-analyzer ty check`: 通過
    - `uv run --no-config --offline --group dev --group japanese-analyzer pytest sincromisor-server/japanese-analyzer/tests sincromisor-server/sincro-config/tests/test_json_logging.py`: 44件通過（入力不正・単独サロゲート・末尾スラッシュ404、未準備/利用不能503、VOICEVOX 503/非200/非有限数値/不正JSONの502、ヘッダー前後・分割送信タイムアウトの504、再試行なし、上限付きSessionプール解放、本文・カナ・URL秘匿、`JapaneseAnalyzer` 死活確認ログ要約）
    - `uv lock --no-config --check --offline` および既存6サービス＋`japanese-analyzer` 各グループの `uv sync --no-config --locked --offline --dry-run`: 通過（既存6サービスのDockerfileへメンバー宣言配置を同期）
    - Prettier・`npm run tasks:fixlinks -- --check`: 通過
- 実VOICEVOXエンジン比較・合成確認
    - ローカルの `ghcr.io/sincromisor/voicevox:latest` を一時コンテナで起動し、単体起動の `JapaneseAnalyzerProcess.py` と直接要求を比較。「東京へ行きますか？」（`style_id=2`）および「14:30に集合です。」（`style_id=0`）で `VoiceVoxQuery` 全項目の一致、応答ヘッダー（`X-Analyzer-Mode: voicevox`、`X-Analyzer-Version: voicevox-v1`、`X-Analyzer-Fallback: false`）、返却JSONの無加工 `/synthesis` によるWAV生成（24kHz、38,656 / 65,536フレーム）、および運用JSONLログに本文・URLが出ないことを確認（検証後に一時コンテナを停止・削除）。
- コードレビュー（Codex `gpt-6.3-astra`）
    - 個人uv設定の `uv.lock` 混入、非有限数値の受理、ヘッダー後本文タイムアウトの誤分類、分割送信の全体期限超過、スレッド終了時のSession蓄積、単独サロゲートによる500、末尾スラッシュ補正でのURL反映、テストのログ設定復元、設計文書表記差の9件を検出し、すべて修正して再検証済み。
- 未実行事項
    - 既存6サービスのDockerイメージ全体の再ビルドは未実施（`uv.lock` 整合と6サービスの `uv sync --locked --dry-run` およびDockerfile宣言同期で代替確認）。

全体の目的と分担は[総合評価タスク](../task-261213154441-japanese-analyzer-mecari/task.md)を参照する。
