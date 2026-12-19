# translate モードの結合検証（疑似エンジンおよび実モデルによる翻訳・声色・テロップ・口形確認）

## 背景 / 目的

[フロントエンド UI・テロップ統合](../task-261219230428-frontend-translate-ui-and-telop/task.md) と [Compose translate プロファイル整備](../task-261219230434-compose-translate-profile/task.md) が揃った段階で、ブラウザー〜`sincro-rtc`〜`speech-translator` を一気通貫で結合検証する。疑似エンジンでの決定的な自動確認と、CUDA 実モデル（`LIVoice-Simul-4B`）による実動作の観測結果を記録し、不具合や設計上の残課題を切り分ける。

## 完了条件（受け入れ条件）

- [x] **疑似エンジン（`fake`）での一気通貫結合確認**:
    - `speech-translator`（`SINCRO_TRANSLATOR_ENGINE=fake`）＋`sincro-rtc`＋ビルド済みフロントエンドを起動し、ブラウザー（Playwright）から `translate` モードで接続できることを確認する。
    - 翻訳方向の切替、声色選択（自分の声・同梱プリセット・用意した音声ファイル）、翻訳音声トラックの受信、音声同期テロップと履歴の更新、音声ベース口形（`wLipSync`）の動作、および終了操作（`finish` → `done`）を確認する。
    - `translate` 無効配置（`SpeechTranslator` 未起動/無効）では `config.json` に `"translate"` が含まれず、Offer が HTTP 422 で拒否され、既存の `chat` / `sincro` / `echo` / `playback` に回帰がないことを確認する。
- [x] **CUDA 実モデル（`LIVoice-Simul-4B`）での実機疎通・観測**:
    - 固定リビジョンの実モデルを配置した GPU 環境で、日英4方向（`ja2en`, `en2ja`, `ja2ja`, `en2en`）のリアルタイム翻訳と、声色3系統（自分の声・プリセット・任意音声見本）の切り替わりを確認する。
    - 翻訳後テロップが訳音声に大きく先行せず追従すること、および連続入力時の初回音声到達時間・遅延通知（`late`）・おおよその GPU メモリ使用量を観測し、結果の要約を本 `task.md` に記録する（個人環境固有の構成・音声原本・実写素材は公開リポジトリへ含めない）。
- [x] **利用者向け案内と残課題の整理**:
    - 必要に応じルート [README.md](../../../README.md) に `translate` モードの利用概要と必要環境（モデル取得・プロファイル指定）を簡潔に追記する。
    - 実機検証で見つかった不具合や後続改善（対応言語の拡大、既存 `sincro` との役割整理など）があれば、原因と対応案を整理する。

## 設計判断

- **検証の2段構成**: 実モデルに依存する品質・遅延確認と、再現性の高い通信・UI・契約確認（`fake` エンジン）を分離し、モデル未配置の環境でも自動回帰確認が回る状態を維持する。
- **公開範囲の遵守**: [成果物の公開範囲](../../publication-boundary.md) に従い、検証結果の記録は公開可能な集計・挙動要約に限定し、録音原本や環境固有の運用情報は含めない。

## スコープ境界

- 対象
    - 結合検証用スクリプト・Playwright テスト（必要な場合）
    - 本 `task.md` への検証結果記録
    - 結合時に判明した軽微な不整合修正（大きな設計変更が必要な場合は別タスク化）
    - [README.md](../../../README.md)（利用者向け導線の最小限の追記）
- 今回行わないこと
    - 既存 `sincro`（`PokeText`＋VOICEVOX）の廃止・削除
    - 4方向以外の多言語品質評価や大規模聴取ベンチマーク

## 実装方針

- ブラウザー確認は [Playwright CLI利用ルール](../../../documents/rules/playwright-cli.md) と `playwright-cli` スキルに従う。
- Docker Compose の起動・停止・後片付けは [Docker Compose管理ルール](../../../documents/rules/docker-compose.md) に従う。
- 実モデルが検証環境に未配置の場合は、欠測を完了扱いせず [評価タスクの完了判断](../../workflow-reference.md#調査比較評価タスクの完了判断) に従って `blocked` または未実行事項を明記する。

## テスト

### 実施済み確認（疑似エンジン結合・不具合修正・3点ゲート）

- **実ブラウザー一気通貫結合確認（Google Chrome + Playwright、`speech-translator --engine fake` + `sincro-rtc` + ビルド済みフロントエンド）**:
    - トップページ `/` から「リアルタイム翻訳」選択 → `/simple-vrm/?talkMode=translate` 遷移を確認。
    - シナリオ A（`self` + `ja2en`）: Offer に `voice_sample` なし、`ready`・`translate_text`（25 件、`" translated"`）・画面テロップ表示・受信音声トラック非無音（peak 15）・`wLipSync` `profile.bin` 取得（HTTP 200）・`translate_finish` → `done` 終了・ページエラー 0 件を確認。
    - シナリオ B（`female` プリセット + `en2ja`）: Offer に 10 秒見本 Base64（426,668 文字）、`translate_text`（29 件、`" 翻訳"`）・受信音声非無音（peak 14）・`finish` → `done` を確認。
    - シナリオ C（`custom` WAV アップロード + `ja2ja`）: ブラウザー内 PCM 変換・IndexedDB 保存後、Offer に 2 秒見本 Base64（85,336 文字）、`translate_text`（26 件、`" 翻訳"`）・受信音声非無音（peak 14）・`finish` → `done` を確認。
    - シナリオ D（`--translate-mode off` 無効配置）: `config.json` に `"translate"` が含まれないこと、Offer が HTTP `422` で拒否されること、フロントエンドで開始が抑止（「開始できません」）され `chat` へ選び直すと開始可能に戻ることを確認。
- **結合確認で検出・修正した不具合**:
    - 実 Chrome 環境ではリモート WebRTC 音声トラックを消音 `<audio>` 要素へ接続しない場合、`MediaStreamAudioSourceNode` が無音（peak 0）しか出力しない既知挙動を確認した。`AudioLipSyncController` に専用の消音 `<audio>` シンク駆動と `dispose()` 時の解放処理および単体テストを追加し、実 Chrome で非無音出力（peak 14〜15）を回復した。
- **利用者向け案内**: ルート [README.md](../../../README.md) に `translate` モードの概要・モデル事前配置・`translate` プロファイル起動案内を追記した。
- **全体確認**: `npm run gate`（フロントエンド Biome / 全体 Markdown / 型検査・ビルド / Vitest）、`npm run tasks:check:frontend-structure` を通過した。
- コメント点検: PASS

### CUDA 実モデル（`LIVoice-Simul-4B`）での実機疎通・観測結果

固定リビジョン `a132ea1882f9787da1471b8dc01e9df801d59fed` を `volumes/translator-models/` へ配置し、16 GB VRAM の CUDA 13 対応 GPU 環境で `speech-translator-cuda` による実機検証を実施した。

- **実機疎通で検出・修正した不具合**:
    - `transformers 5.23.0` では `Qwen3Model.forward` および `Qwen3NextAttention.forward` がキャッシュ引数名として `past_key_values` を受け取る一方、上流推論コード（`vendor/livoice/model/model_si.py` および `qwen3_5_compat.py`）が `transformers >= 5` で一律 `cache=` を渡していたため、ウォームアップ時に StaticCache が無視されて `RuntimeError`（attention mask 形状不一致）が発生した。
    - 初期化時に `inspect.signature` で `cache` / `past_key_values` のどちらを受け取るか 1 回だけ判定して渡すよう修正し、`speech-translator.md` へ同期した。
- **実モデルスモークテスト（`-m model`）**:
    - `SINCRO_TRANSLATOR_MODEL_DIR=volumes/translator-models` で `pytest sincromisor-server/speech-translator/tests -m model -v` を実行し、`ja2en` / `en2ja` × 自分の声 / 固定見本の全 4 セッション通過（53.17 秒）を確認した。
- **日英 4 方向（`ja2en`, `en2ja`, `ja2ja`, `en2en`）のリアルタイム翻訳観測（1.0x リアルタイム投入）**:
    - `ja2en`（日本語テスト音声 4.71 秒＋末尾無音 1 秒）: 英語訳文と 24 kHz 翻訳音声（2.48 秒）を生成。
    - `en2ja`（`ja2en` 出力を 16 kHz 化した 2.48 秒＋無音 1 秒）: 日本語訳文（2 チャンク分割）と音声（3.20 秒）、初回テキスト到達 3.50 秒・初回音声到達 3.51 秒。
    - `ja2ja`（日本語入力）: 日本語テキストと音声（3.68 秒）、初回音声到達 6.12 秒。
    - `en2en`（英語入力）: 英語テキスト（2 チャンク分割）と音声（2.80 秒）、初回音声到達 3.46 秒。
    - サーバー JSONL ログへ訳文・音声・見本データが漏洩していないことを確認した。
- **声色 3 系統（自分の声・プリセット・任意音声見本）の切り替わり観測（同一 `ja2en` 入力）**:
    - 初期化時間: `self` 約 10〜13 ms（初回のみ 46 ms）、固定見本（`male` / `female` / `custom`）約 156〜245 ms。
    - 出力 F0 中央値と `campplus.onnx` 話者埋め込みコサイン類似度（出力 vs 各参照見本）で明確な切り替わりを確認:
        - `self`: F0 258.7 Hz、`ref_self` 類似度 **0.6538**（他見本 -0.03〜0.19）
        - `male` プリセット（見本 F0 118 Hz）: F0 **116.6 Hz**、`ref_male` 類似度 **0.6071**（他見本 -0.03〜0.33）
        - `female` プリセット（見本 F0 215 Hz）: F0 **226.5 Hz**、`ref_female` 類似度 **0.6106**（他見本 0.03〜0.35）
        - `custom`（3 秒見本）: F0 244.2 Hz、`ref_custom` 類似度 **0.4957**（他見本 0.04〜0.14）
- **連続入力・遅延通知（`late`）・GPU メモリ使用量**:
    - 連続入力（3 発話・計 17.14 秒を 1.0x リアルタイム投入）: 初回テキスト到達 6.09 秒・初回音声到達 6.09 秒、合計出力音声 7.76 秒、完了 20.57 秒（`finish` 後 3.37 秒）、`late` 通知 **0 回**。
    - バースト投入（同 17.14 秒を無待機投入）: 遅延 5 秒超過直後（0.13 秒）に `late: true`、2 秒未満回復時（12.30 秒）に `late: false` が設計どおり発火。
    - GPU メモリ使用量（16,311 MiB 搭載 GPU、起動前ベースライン 1,123 MiB）: モデルロード・ウォームアップ直後 15,928 MiB（増分約 14.8 GiB）、推論ピーク 15,976〜16,030 MiB（増分約 14.9 GiB）、セッション終了後 16,022 MiB。
- **実モデル＋`sincro-rtc`＋実 Chrome ブラウザー結合確認（テロップ追従・口形同期・終了）**:
    - クライアント描画をサーバー GPU と分離した条件（SwiftShader）で `self` / `female` プリセット / `custom` WAV アップロードの 3 系統を検証し、全系統で `wLipSync` `profile.bin` HTTP 200・ページエラー 0 件・非無音翻訳音声（peak 46〜115、非無音 4.20〜4.84 秒）・テロップと履歴の逐次更新・`話し終えて終了` → `done` を確認した。
    - 各句の `translate_text` 受信からリモート WebRTC 音声トラックの非無音到達までの先行時間は **93〜162 ms** に収まり、先行句の音声送出が完了してから次句のテロップが配送される（大きく先行しない）ことを確認した。
    - 一方、サーバー起動後の初回セッションではボコーダー等の初回実行遅延により一時的に `late: true` → `late: false` が発生したほか、同一 16 GB GPU 上でブラウザーの WebGL/MediaPipe と同時実行した場合は VRAM 競合で推論が遅延し `finish` 後 15 秒グレース期間を超過（`session_timeout`）する現象を観測した。
- **実機観測で整理した残課題・今後の改善案**:
    1. **16 GB GPU での同時常駐制約**: `speech-translator` 単体で約 14.8〜14.9 GiB を消費するため、16 GB GPU でチャット構成（Parakeet＋Gemma 4）と同時常駐は不可。今回の設計文書（`storage.md`）と `README.md` に単独運用または 24 GB 級以上 GPU / 分散配置を明記した。
    2. **初回セッションのウォームアップ拡大**: 現状の `warmup()` は Thinker/Talker のみで CosyVoice Flow/HiFT を通さないため初回セッションに数秒の追加遅延が出る。必要に応じ起動時ウォームアップへ 1 回分の音声デコードを含める改善が有効。
    3. **多言語拡張・`sincro` との役割整理**: 4 方向以外の言語追加や既存 `sincro` モード（VOICEVOX 読み上げ）との棲み分けは別タスクで扱う。
- **追加確認**: Python 静的検査・モデル不要ユニットテスト（`ruff check` / `ruff format --check` / `ty check` / `pytest -m "not model"`）、`npm run gate`、`npm run tasks:check:frontend-structure` を通過した。
- コメント点検: PASS

## ドキュメント同期の要否

要（結合確認が通った機能範囲に合わせて [README.md](../../../README.md) の利用案内を同期する。設計文書に実測からの補正が必要なら併せて更新する）。

## 関連

- 先行タスク:
    - [トップページ・設定UI・翻訳テロップ表示に translate 体験を追加する](../task-261219230428-frontend-translate-ui-and-telop/task.md)
    - [speech-translator の Dockerfile・Compose translate プロファイルとモデル配置手順を整備する](../task-261219230434-compose-translate-profile/task.md)
