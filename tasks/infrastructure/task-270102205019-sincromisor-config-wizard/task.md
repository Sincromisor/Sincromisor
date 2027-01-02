# sincromisor-configの対話設定と環境自動検出・既存設定移行を実装する

## 背景 / 目的

[task-270102205004-sincromisor-config-core](../task-270102205004-sincromisor-config-core/task.md) で整備したマニフェスト・生成・検証基盤のうえに、利用者が最小限の質問だけで初回構築と機能別の設定変更を行える対話 CUI（`init`・`edit`）、ホスト環境の自動検出、および既存の `.env` / `env/*.env` からの移行（`import`）を実装する。

## 完了条件（受け入れ条件）

- [x] `internal/detect/` がホストの NIC IPv4 アドレス候補、GPU 情報（`nvidia-smi` による名称・VRAM・Compute Capability からの BF16 可否判定）、Docker / Docker Compose バージョン、ディスク空き容量・メモリ容量を検出できる（ツール不在・非 GPU 環境でも異常終了せずフォールバックする）。
- [x] `init` コマンドが基本モードで最小項目（構成タイプ、アクセス範囲、会話 AI、`nvidia-smi` 検出に基づく GPU 推奨、親ノード時は管理 IP・ノード名・担当機能）だけを質問し、`sincromisor.yaml` と `.env` / `env/*.env`（秘密情報は `env/secrets.env` `0600`）を生成する。
- [x] `init` コマンドは `--preset standard|chat-lite|sincro-lite|primary` による簡潔な初期化と、`--advanced` による第 2 層・第 3 層オプションの追加設定に対応する。
- [x] `edit [section]` コマンドが機能単位（`llm` / `speech` / `synthesizer` / `access` / `auth` / `storage` / `logging` / `capabilities` / `advanced`）で既存 `sincromisor.yaml` を対話変更し、変更差分と構成切替時の後始末コマンド（不要コンテナ停止・再作成対象等）を表示したうえで再生成できる。
- [x] `import` コマンドが既存の `.env` および `env/*.env` から `sincromisor.yaml` を生成でき、既知項目は構造化フィールドへ、未対応・独自項目は `overrides` へ無損失で取り込める（秘密情報の値は `sincromisor.yaml` へ書き出さず `env/secrets.env` を参照する）。
- [x] 自動検出のパーサー、`init` / `edit` の非対話・模擬入力フロー、既存サンプル（`examples/compose.env`・`chat-lite.env`・`sincro-lite.env`）からの `import` 往復テストが通過する。

## 設計判断

- 基本フローは「単一ホスト・ローカル・GPU ありで 2〜3 問、`chat-lite` で 4 問程度」に抑え、音声合成・辞書・翻訳・Passkey・保存・詳細チューニングは第 2 層・第 3 層へ逃がすことで初回構築の認知負荷を下げる。
- GPU 検出で 12GB 級や BF16 非対応世代を検知した場合は、`SINCRO_RECOGNIZER_PRECISION`（`int8` / `fp32`）などの推奨値を初期選択として提示する。
- 既存の稼働環境を止めずに移行できるよう、`import` は既存の `.env` / `env/*.env` を上書きせず `sincromisor.yaml` を生成する既定動作とする。

## スコープ境界

- **本タスクで扱う範囲**:
    - `sincromisor-config/internal/detect/`、`internal/wizard/`、`internal/importer/`
    - `cmd/sincromisor-config/` への `init` / `edit` / `import` 追加
    - 単体テスト・模擬入力テスト・`import` 往復テスト
- **今回は行わないこと**:
    - 分散子ノード向けの `join-info` / `join` / `sync` フロー（後続タスクで実施）
    - 稼働状況診断 `doctor`（別タスクで並列実施）

## テスト

`sincromisor-config/` で以下を実行する。

```sh
cd sincromisor-config && go test ./... && go vet ./...
```

リポジトリルートで以下を実行する。

```sh
npm run check:structure
```

## ドキュメント同期の要否

不要（全体設計・利用者向けドキュメントはリリース統合タスクでまとめて同期する）。

## 確認結果

Go テスト・vet・構造検査が通過した。機器情報の解析、対話・非対話の初期化と編集、標準と軽量2種の移行、従来の分散親の機能維持を確認した。独立評価で見つかった推論切替・軽量既定値・分散設定の移行を修正し再評価に合格した。表現できない追加の分散設定は既存ファイルを残して移行を拒否する。
