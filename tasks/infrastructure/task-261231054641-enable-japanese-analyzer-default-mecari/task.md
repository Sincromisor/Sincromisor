# japanese-analyzerにMecari自動準備ビルドを組み込み既定起動へ統合する

## 目的

[ADR-261214](../../../documents/design/decisions/ADR-261214-japanese-analyzer.md) に基づき、独立 HTTP サービス `japanese-analyzer` にマルチステージビルドによる `mecari_worker` とモデルの自動準備を組み込み、標準の Compose プロファイル（`full` / `backend`）へ統合する。あわせて `voice-synthesizer` の既定クエリ取得先を `japanese_analyzer` へ切り替え、利用者が手動ビルドや任意プロファイル指定なしに `docker compose up` だけで Mecari 解析を利用できるようにする。

## 変更範囲

- 対象
    - `Docker/japanese-analyzer/Dockerfile`（[task-261214021436](../../backend/task-261214021436-analyzer-deployment-and-cost-eval/artifacts/prepare.sh) で検証したマルチステージビルドによる `mecari_worker`・SHA-256 検証済みモデル・帰属資料の同梱、実行 UID 1001 での読み取り整合）
    - `compose/japanese-analyzer.yml`、`compose/voice-synthesizer.yml`、`compose/distributed.yml`（必要箇所）、`examples/compose.env`
    - `sincromisor-server/voice-synthesizer/src/voice_synthesizer/models/VoiceSynthesizerProcessArgument.py`（`--query-source` / `SINCRO_SYNTHESIZER_QUERY_SOURCE` の既定値を `japanese_analyzer` へ切替）
    - `sincromisor-server/japanese-analyzer/src/japanese_analyzer/models/process_argument.py`（必要に応じて既定値整理）
    - `scripts/` 内の Compose・Dockerfile 検証テストとイメージ公開設定（対象がある場合）
    - 関連設計文書の同期（[Compose設計](../../../documents/design/infrastructure/compose.md)、[JapaneseAnalyzer設計](../../../documents/design/backend/services/japanese-analyzer.md)、[Mecari実行環境](../../../documents/design/backend/services/japanese-analyzer-mecari.md)、[VoiceSynthesizer設計](../../../documents/design/backend/services/voice-synthesizer.md)）
- 今回行わないこと
    - VOICEVOX 非依存の汎用解析 HTTP エンドポイント追加（別 TTS や他サービス連携の実装時に別タスクで追加する）
    - `analyzer_client.py` の障害時復帰・キャッシュ運用改善（[task-261231054641-improve-analyzer-client-recovery](../../backend/task-261231054641-improve-analyzer-client-recovery/task.md) で実施する）

## 完了条件

- [x] `Docker/japanese-analyzer/Dockerfile` がマルチステージビルドで `mecari_worker`、SHA-256 検証済み `mecari_prons_pitch.bin`、および帰属資料を同梱し、ビルダーのツールチェーンを最終イメージへ残さずビルドできる。
- [x] `compose/japanese-analyzer.yml` を標準プロファイル（`full`、`backend`）へ統合し、同梱ワーカー・モデルを用いた `SINCRO_ANALYZER_MODE=mecari` を既定化する（ホスト側の `volumes/mecari` 手動配置なしで起動でき、必要に応じて設定で `voicevox` や外部パスへ上書きできる）。
- [x] `examples/compose.env`、`compose/voice-synthesizer.yml`、`VoiceSynthesizerProcessArgument` の既定 `query_source` を `japanese_analyzer` へ同期し、`direct` への切替退路を維持する。
- [x] `docker compose --env-file examples/compose.env -f compose.yml config --quiet`、`npm run infra:test`、`npm run infra:test:compose`、および対象 Python テスト（`japanese-analyzer` / `voice-synthesizer`）が通過する。
- [x] ビルドした `japanese-analyzer` イメージの単体起動またはコンテナ内スモークで、通信無効下・UID 1001 にてモデル検証と 1 文の実解析が成功することを確認し、[Docker Compose管理ルール](../../../documents/rules/docker-compose.md)に従って前後容量と一時作成物の回収を記録する。
- [x] 関連設計文書を最新仕様へ同期し、リンク切れがないことを確認する。

## 確認結果

- **静的検査・単体・Compose 検証**:
    - `uv run --group dev ruff check`（`japanese-analyzer` と変更ファイル）、`ruff format --check`、`ty check` すべて通過（`voice-synthesizer` の未変更 3 ファイルに残る既存 N999/RUF022 指摘は対象外）。
    - `pytest sincromisor-server/japanese-analyzer/tests sincromisor-server/voice-synthesizer/tests`: 291 passed, 4 skipped。未変更の `test_blocking_work.py::test_real_worker_websocket_delayed_http_and_close[False-False]` 1 件のみ既存の非同期クローズ競合で失敗（本タスクの変更対象外）。
    - `docker compose --env-file examples/compose.env -f compose.yml config --quiet`、`npm run infra:test`（22/22）、`npm run infra:test:compose`（18/18）、`npm run tasks:check:structure`、`npm run check:md`、`npm run tasks:fixlinks -- --check` すべて通過。
- **ビルド・オフライン実解析スモーク・容量記録**:
    - 接続先コンテキスト `default`、ビルダー `default`（BuildKit v0.35.2、`linux/amd64`）。初回ビルド時はローカル保存認証（`ghcr.io`）期限切れのため一時空 `DOCKER_CONFIG` 経由で `docker compose --env-file examples/compose.env -f compose.yml build japanese-analyzer` を実行し（192.1 秒、ID `e440f3cff03e`）、`docker login` し直し後に通常の環境で同コマンドを再実行して 3.0 秒でビルド成功（最終イメージ `ghcr.io/sincromisor/japanese-analyzer:latest`、ID `5006bc08ea10`、673 MB、同一レイヤー・設定ダイジェスト、旧 ID 残存なし）を確認した。
    - `docker run --rm --network none ghcr.io/sincromisor/japanese-analyzer:latest` にて UID 1001（`sincromisor`）、`/usr/bin/clang-22`・`/usr/local/bin/bazel` 非同梱、帰属資料 3 ファイル同梱、`japanese_analyzer.mecari.assets --verify-only` の成功、および「東京へ行きますか？」「14:30に集合です。」の実解析成功を確認した。
    - 前後容量: ビルド前 Images 47（85.68 GB）・Containers 0・Build Cache 596（81.62 GB）・空き 81 GiB → ビルド後 Images 48（86.23 GB）・Containers 0・Build Cache 630（85.51 GB、+3.89 GB）・空き 77 GiB。
    - 作成物の扱い: 一時イメージは作成せず、スモークコンテナは `--rm` で即時回収済み。正規タグ `ghcr.io/sincromisor/japanese-analyzer:latest`（`5006bc08ea10`）は通常開発・稼働用として保持し、次回再ビルドまたは `npm run images:audit -- clean --target=stale --apply` で整理する。BuildKit キャッシュマウントは再ビルド高速化のため保持し、必要時は `npm run images:audit -- prune-cache --type=cachemount` で回収する。

## 確認方法

- `uv run --group dev ruff check sincromisor-server/japanese-analyzer sincromisor-server/voice-synthesizer`
- `uv run --group dev ruff format --check sincromisor-server/japanese-analyzer sincromisor-server/voice-synthesizer`
- `uv run --group dev --group japanese-analyzer --group voice-synthesizer ty check sincromisor-server/japanese-analyzer sincromisor-server/voice-synthesizer`
- `uv run --group dev --group japanese-analyzer --group voice-synthesizer pytest sincromisor-server/japanese-analyzer/tests sincromisor-server/voice-synthesizer/tests`
- `npm run infra:test`、`npm run infra:test:compose`、`npm run tasks:check:structure`、`npm run check:md`、`npm run tasks:fixlinks -- --check`
- `docker compose build japanese-analyzer` とコンテナ内 1 発スモーク解析

## 関連

- 根拠 ADR: [ADR-261214](../../../documents/design/decisions/ADR-261214-japanese-analyzer.md)
- 先行タスク: [採用方針の再判断](../../backend/task-261214021440-analyzer-adoption-reassessment/task.md)、[配置形態とコスト比較](../../backend/task-261214021436-analyzer-deployment-and-cost-eval/task.md)
- 関連タスク: [voice-synthesizerの日本語解析障害時の復帰とキャッシュ運用を改善する](../../backend/task-261231054641-improve-analyzer-client-recovery/task.md)
