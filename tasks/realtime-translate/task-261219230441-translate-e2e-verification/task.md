# translate モードの結合検証（疑似エンジンおよび実モデルによる翻訳・声色・テロップ・口形確認）

## 背景 / 目的

[フロントエンド UI・テロップ統合](../task-261219230428-frontend-translate-ui-and-telop/task.md) と [Compose translate プロファイル整備](../task-261219230434-compose-translate-profile/task.md) が揃った段階で、ブラウザー〜`sincro-rtc`〜`speech-translator` を一気通貫で結合検証する。疑似エンジンでの決定的な自動確認と、CUDA 実モデル（`LIVoice-Simul-4B`）による実動作の観測結果を記録し、不具合や設計上の残課題を切り分ける。

## 完了条件（受け入れ条件）

- [x] **疑似エンジン（`fake`）での一気通貫結合確認**:
    - `speech-translator`（`SINCRO_TRANSLATOR_ENGINE=fake`）＋`sincro-rtc`＋ビルド済みフロントエンドを起動し、ブラウザー（Playwright）から `translate` モードで接続できることを確認する。
    - 翻訳方向の切替、声色選択（自分の声・同梱プリセット・用意した音声ファイル）、翻訳音声トラックの受信、音声同期テロップと履歴の更新、音声ベース口形（`wLipSync`）の動作、および終了操作（`finish` → `done`）を確認する。
    - `translate` 無効配置（`SpeechTranslator` 未起動/無効）では `config.json` に `"translate"` が含まれず、Offer が HTTP 422 で拒否され、既存の `chat` / `sincro` / `echo` / `playback` に回帰がないことを確認する。
- [ ] **CUDA 実モデル（`LIVoice-Simul-4B`）での実機疎通・観測**:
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

### 未実行の確認（`blocked` 理由と再開条件）

- **CUDA 実モデル（`tencent/LIVoice-Simul-4B`、固定リビジョン `a132ea1882f9787da1471b8dc01e9df801d59fed`）での実機疎通・観測**:
    - 利用規約同意を伴う gated モデルが `volumes/translator-models/` に未配置のため未実行。欠測のまま完了扱いせず本タスクを `blocked` とする。
    - 再開条件: 利用者が配布元条件へ同意のうえ固定リビジョンを `volumes/translator-models/` へ配置し、`speech-translator-cuda` での `-m model` スモークテストおよび日英4方向・声色3系統・初回音声到達時間・`late` 通知・GPU メモリ使用量の観測を追記したうえで完了処理を行う。

## ドキュメント同期の要否

要（結合確認が通った機能範囲に合わせて [README.md](../../../README.md) の利用案内を同期する。設計文書に実測からの補正が必要なら併せて更新する）。

## 関連

- 先行タスク:
    - [トップページ・設定UI・翻訳テロップ表示に translate 体験を追加する](../task-261219230428-frontend-translate-ui-and-telop/task.md)
    - [speech-translator の Dockerfile・Compose translate プロファイルとモデル配置手順を整備する](../task-261219230434-compose-translate-profile/task.md)
