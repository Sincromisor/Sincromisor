# speech-translator に LIVoice-Simul-4B（CUDA）エンジンと声色参照機能を実装する

## 背景 / 目的

[speech-translator サービスの骨格](../task-261219230358-translator-service-skeleton/task.md) に対して、本番用の同時通訳エンジン `livoice` を組み込む。Sincromisor の GPU 実行基盤（Linux + NVIDIA CUDA）に合わせ、公式の [Tencent/LIVoice-Simul](https://github.com/Tencent/LIVoice-Simul)（モデル [tencent/LIVoice-Simul-4B](https://huggingface.co/tencent/LIVoice-Simul-4B)）を PyTorch/CUDA ベースで統合し、自分の声および指定した見本音声による声色選択を実現する。

## 完了条件（受け入れ条件）

- [x] **公式推論コードの隔離配置とライセンス保持**:
    - `Tencent/LIVoice-Simul` の固定コミット（`3744e42bc8dee275a18905ac76632b5a3c290d4e`）から推論に必要な最小範囲を隔離配置し、公式の `LICENSE`、`THIRD_PARTY_LICENSES.md`（CosyVoice / Matcha-TTS を含む）を保持する。
    - 外部コード配置ディレクトリは Ruff / ty の検査対象から適切に除外し、Sincromisor 側ラッパーのみを厳格検査対象とする。
- [x] **CUDA 実エンジン（`livoice`）の実装**:
    - `SINCRO_TRANSLATOR_ENGINE=livoice` 指定時に `LiveSession`（PyTorch / CUDA、`dual=True`, `dual_thinker=True`, `pin_talker_sos=True`, `flush_write_tail=True`, `SileroFrameVad` 再利用）を初期化・暖機し、`speech-translator` のエンジン境界を満たす実装を提供する。
    - 対応方向（`ja2en`, `en2ja`, `ja2ja`, `en2en`）とそれぞれの書き出ししきい値を設定し、モデル重みを読み込み直さずにセッション単位で方向を切り替えられるようにする。
    - 起動時のモデル検証を実装し、`config.json` 欠如（`model_not_found`）、設定不正（`invalid_config`）、話者・プロンプト用 ONNX 欠如（`invalid_model`）を明確な例外として送出して起動失敗させる（疑似エンジンへ黙ってフォールバックしない）。
    - 同梱依存（CosyVoice 等）によるルートロガーの DEBUG 汚染を防ぎ、訳文・音声・見本をログへ出さない。
- [x] **声色参照（自分の声 / 固定見本）の実装**:
    - 見本未指定（`None`）時は公式の `RollingSourceReference` により話者の直近音声から声色を追従する。
    - 見本指定（16kHz モノラル s16le、1〜10秒）時は `FixedReference` により見本全体から話者特徴を抽出し、20ms 刻みで二乗和最大となる最大2秒区間からプロンプトを生成してセッション終了まで固定する（2秒未満は見本全体を使用）。
- [x] **単体テストと実モデルスモークテスト**:
    - モデル重みなしで実行できる単体テスト（`FixedReference` の最大音量窓選択、2秒未満見本、モデル検証失敗コード、方向しきい値）を実装する。
    - 実モデル配置時に手動実行できる `-m model` マーカー付きテストを用意し、CUDA 環境での初期化・`ja2en`/`en2ja` 変換・声色指定の疎通を確認する（モデル未配置環境では未実行条件を明確に記録する）。

## 設計判断

- **CUDA 標準化**: 本プロジェクトの GPU サーバーは Linux + NVIDIA CUDA 13 系（[Compose設計](../../../documents/design/infrastructure/compose.md#nemoのgpu基盤)）を標準とするため、MLX 移植コードは持ち込まず公式の PyTorch/CUDA 実装を用いる。
- **セッション開始時の見本生成**: 固定見本の特徴抽出はストリーム生成時に一度だけ行い、見本不正の失敗を会話開始前に検知し、発話開始時の遅延も抑える。

## スコープ境界

- 対象
    - `sincromisor-server/speech-translator/` 配下のエンジン実装・外部推論コード配置・テスト
    - `sincromisor-server/speech-translator/pyproject.toml`（必要なら推論用オプション依存グループを分離し、軽量テスト依存と衝突させない）、ルート `pyproject.toml` / `uv.lock`
    - `documents/design/backend/services/speech-translator.md`（モデル構成・ライセンス・検証条件の同期）
- 今回行わないこと
    - Apple Silicon（MLX）専用バックエンドの移植
    - Dockerfile / Docker Compose への組み込み（別タスク）
    - フロントエンドや `sincro-rtc` の変更

## 実装方針

- 既存の GPU 依存分離（[speech-recognizer-nemo](../../../sincromisor-server/speech-recognizer-nemo/) 等）に合わせ、`speech-translator` の推論依存を独立グループで管理し、他サービスや軽量ユニットテストの環境構築を重くしない。
- モデル重み本体は Git に含めず、検証時は設定したモデルディレクトリ（例: `SINCRO_TRANSLATOR_MODEL_DIR`）から読み込む。

## テスト

- モデル不要の自動確認（必須・すべて通過）:
    - `uv run --offline --locked --group dev ruff check sincromisor-server/speech-translator`（通過）
    - `uv run --offline --locked --group dev ruff format --check sincromisor-server/speech-translator`（通過）
    - `uv run --offline --locked --group dev --group speech-translator ty check sincromisor-server/speech-translator`（通過）
    - `uv run --offline --locked --group dev --group speech-translator pytest sincromisor-server/speech-translator/tests -m "not model" -v`（44 件通過、1 件 `-m model` 除外）
    - `node_modules/.bin/prettier --check documents/design/backend/services/speech-translator.md`（通過）
- CUDA 実機・モデル配置時の確認（`-m model`）:
    - `SINCRO_TRANSLATOR_MODEL_DIR=<モデル配置先> uv run --group dev --group speech-translator-cuda pytest sincromisor-server/speech-translator/tests -m model`
    - 未実行条件: 本環境には利用規約同意を伴う gated モデル `tencent/LIVoice-Simul-4B`（リビジョン `a132ea1882f9787da1471b8dc01e9df801d59fed`）が未配置のため未実行。配置後に再実行可能。
- コメント点検: PASS

## ドキュメント同期の要否

要（`documents/design/backend/services/speech-translator.md` に採用した `Tencent/LIVoice-Simul` コミット、モデル固定リビジョン、ライセンス・EU 域内利用注意、CUDA 実行要件を同期する）。

## 関連

- 先行タスク: [speech-translator サービスの骨格・WebSocket契約・疑似エンジンを実装する](../task-261219230358-translator-service-skeleton/task.md)
- 後続タスク: [speech-translator の Dockerfile・Compose translate プロファイルとモデル配置手順を整備する](../task-261219230434-compose-translate-profile/task.md)
