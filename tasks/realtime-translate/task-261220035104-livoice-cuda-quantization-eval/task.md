# LIVoice-Simul-4B（CUDA）のweight-only量子化によるVRAM削減・速度・品質を比較評価し採用方針を決める

## 背景 / 目的

[translate モード結合検証](../task-261219230441-translate-e2e-verification/task.md) の実機計測により、現行の `bfloat16` 構成では `speech-translator` 単体で VRAM を約 14.8〜14.9 GiB（16 GB 級 GPU で全体約 15.9〜16.0 GiB）占有することが判明した。内訳は本体 safetensors が 11.77 GiB（うち 2D `Linear` 重みが 9.38 GiB、`thinker_model` 単体で 6.65 GiB）、`speech_decoder`（`flow.pt` / `hift.pt`）が約 1.38 GiB、静的キャッシュ・CUDA Graph 等が約 1.7 GiB である。

16 GB 級 GPU での安定余裕確保（同一端末でのブラウザー描画併用を含む）および 12 GB 級 GPU での単独運用可能性を見極めるため、公式推論コードの CUDA Graph（`Qwen3_5StaticRunner` / `TalkerDecodeGraph`）と両立する weight-only 量子化方式を実モデルで比較評価し、本番組み込みの採否・対象モジュール・ビット幅・既定値方針を決定する。

## 完了条件（受け入れ条件）

- [x] **対照群と候補方式の同一条件での実測比較**:
    - 固定リビジョン `a132ea1882f9787da1471b8dc01e9df801d59fed`（`volumes/translator-models`）と同一 GPU・同一入力音声を用い、最低限次の 3 条件を同一手順で実測比較する。
        1. `bf16`（現行ベースライン）
        2. `thinker_model` のみの weight-only 8bit（例: `torchao` INT8 または FP8）
        3. `thinker_model` のみの weight-only 4bit（例: `torchao` INT4）
    - 上記 2・3 で CUDA Graph が成立し品質破綻がない場合、全 2D `Linear`（`thinker_model`＋`audio_encoder`＋`talker`、計 9.38 GiB）への適用も同一条件で比較し、部分量子化との損益を確認する。
- [x] **判断に必要な観測軸の採取と記録**:
    - 各候補について以下を実測し、要約表を本 `task.md` に記録する（録音原本・環境固有情報は公開領域へ含めない）。
        - VRAM 使用量（起動前ベースライン比のロード直後増分、推論中ピーク、システム全体 VRAM 比率およびチャット構成約 9.2 GiB との合計見込み）
        - CUDA Graph 録画・再生の成否（eager フォールバックの有無）
        - リアルタイム追従性（日英 4 方向の初回音声到達時間、連続 1.0x 入力約 17 秒での `late` 通知回数と `finish` 後排出時間）
        - 翻訳・音声品質（日英 4 方向 `ja2en` / `en2ja` / `ja2ja` / `en2en` の訳文妥当性と 24 kHz 音声の破綻有無、声色 3 系統 `self` / `male`・`female` プリセット / `custom` の F0 中央値および `campplus.onnx` 話者類似度）
        - 起動・量子化変換の追加所要時間と追加依存パッケージの規模・保守性
- [x] **採否と後続方針の確定**:
    - 実測結果に基づき、「採用（対象モジュール・ビット幅・ライブラリ・既定値かオプトインかの明確化）」または「不採用（理由と代替運用方針）」の結論を本 `task.md` に明記する。
    - 次の妥協は禁止する:
        - CUDA Graph を無効化して実時間追従を失った候補（連続 1.0x 入力での `late` 頻発や `finish` 15 秒グレース超過）を「VRAM 削減成功」として採用しない。
        - 短発話 1 方向だけ、または `fake` エンジンの確認だけで品質・追従性を確認済みとしない。
        - 16 GB GPU でのチャット構成同時常駐可否を実測なしの外挿で断定しない。

## 設計判断

- **比較優先順位**: `audio_encoder`（1.84 GiB）と `talker`（0.86 GiB）は音響特徴・音声トークン生成の品質劣化リスクが相対的に高く、最大容量は `thinker_model`（6.65 GiB）であるため、まず `thinker_model` の部分量子化を主候補として評価する。
- **方式選定の基準**: `Qwen3_5StaticRunner`（[qwen3_5_static.py](../../../sincromisor-server/speech-translator/vendor/livoice/model/qwen3_5_static.py)）および `TalkerDecodeGraph`（[model_si.py](../../../sincromisor-server/speech-translator/vendor/livoice/model/model_si.py)）の CUDA Graph 録画と両立し、batch=1 でレイテンシ悪化が許容範囲内であることを必須条件とする。
- **評価と実装の分離**: 採用方式と既定値方針は実測結果で変わるため、本タスクは評価・採否確定に徹し、本番組み込み・設定追加・Docker/Compose/文書同期は後続の [量子化オプション組み込み](../task-261220035111-livoice-cuda-quantization-impl/task.md) で行う。
- **層単位の GPU 転送＋量子化**: `load_model()` 後の CPU モデルから対象層を 1 層ずつ GPU へ移して `quantize_()` を適用することで、起動時の VRAM ピークを BF16 全展開（約 11.9 GiB）より大幅に抑え、12 GB 級 GPU でも起動時 OOM を避けられる構造を評価対象とした。なお `thinker_model.lm_head` は `embed_tokens` と重み共有（`tie_word_embeddings=true`）されているため量子化対象から除外し、`thinker_model.model.layers`（248 層）を単位とした。

## スコープ境界

- 対象
    - 一時検証環境（`work.agents/`）での量子化プロトタイプと実測比較
    - 本 `task.md` への比較結果と採否結論の記録
- 今回行わないこと
    - `pyproject.toml` / `uv.lock`、本番コード、Docker Compose、設計文書への組み込み（後続タスクで実施）
    - 事前量子化済み重みの配布・独自チェックポイント形式の策定
    - `speech_decoder`（CosyVoice Flow/HiFT）や ONNX モデルの量子化

## 実装方針

- 検証スクリプト・一時仮想環境・生成音声は `work.agents/` に配置し、完了前に削除する。既存の `.venv` と本番コードは汚染しない。
- 比較入力には既存のテスト音声（`sincromisor-server/sincro-rtc/internal/rtcintegration/testdata/rtc-integration-input.wav` および `ja2en` ベースライン出力から得た英語入力）と同梱声色見本（`male.wav` / `female.wav`）を用い、全候補で入力条件を揃える。
- 評価の完了判断は [評価タスクの完了判断](../../workflow-reference.md#調査比較評価タスクの完了判断) に従う。

## 実測比較結果

### 測定条件

- **モデル**: `LIVoice-Simul-4B` 固定リビジョン `a132ea1882f9787da1471b8dc01e9df801d59fed`（`volumes/translator-models`）
- **実行環境**: 16 GB VRAM（16,311 MiB）CUDA 13 / SM 12.0 GPU、Python 3.14.7、PyTorch 2.14.1+cu130、`transformers 5.23.0`、`torchao 0.18.0`（`work.agents/` の一時ディレクトリに隔離導入）
- **入力音声**: 日本語 `rtc-integration-input.wav`（4.71 秒＋末尾無音 1 秒）、英語（`bf16` の `ja2en` 出力を 16 kHz 化した 2.48 秒＋末尾無音 1 秒）、声色見本（`self` / `male.wav` / `female.wav` / `female.wav` 先頭 3 秒を +3 半音シフトした `custom`）、連続 1.0x 入力（3 発話＋1.5 秒無音×2＝計 17.14 秒）
- **対照条件**: 各候補を独立プロセスで起動し、`gc.collect()`・`torch.cuda.empty_cache()` と Triton キャッシュ温め済み条件を揃えたうえで、`TranslatorWorker`＋`InputBuffer`（本番同一の `late` 閾値 5 秒進入 / 2 秒解除）で 1.0x 実時間投入を実行した。INT4 は PyTorch 標準の `_weight_int4pack_mm` カーネルを使う `Int4PackingFormat.TILE_PACKED_TO_4D`（`group_size=128`）を使用（既定の `PLAIN` は別途 `mslk >= 1.0.0` を要求するため対象外）。全 2D `Linear` 量子化時は `out_features % 16 != 0` の `talker.llm_decoder`（6565×1024、0.013 GiB）1 層のみ自動除外し、678/679 層を量子化した。

### 候補方式の総合比較（VRAM・CUDA Graph・追従性・起動時間）

- CUDA Graph は全 10 候補で Thinker 2 レーン（長さ `1 / 25 / 26`）および Talker 2 レーンの録画・再生が成立し、連続 17.14 秒入力で全候補とも `thinker_graph_replays=38`（初回 prefill 等の通常 eager 4 回のみ）・`talker_graph_replays=199〜254`・`late=0` を確認した。
- 「チャット合計見込み」は推論ピーク増分にチャット構成（Parakeet＋Gemma 4）の約 9.2 GiB を足した参考値であり、同一 16 GB GPU での同時常駐は `int4` 全体適用でも約 17.3 GiB となり成立しない。

| 候補                      | 対象層数 | ロード直後増分 | 推論ピーク増分 (`torch` 予約) | 16 GB 全体比率 | チャット合計見込み | ロード時ピーク | 4 方向初回音声 (`ja2en`/`en2ja`/`ja2ja`/`en2en`) | 連続 17.14 秒 (初回 / `finish` 排出 / `late`) | 量子化＋転送 / 起動合計 |
| ------------------------- | -------: | -------------: | ----------------------------: | -------------: | -----------------: | -------------: | ------------------------------------------------ | --------------------------------------------- | ----------------------: |
| `bf16`（現行）            |        0 |     +13.55 GiB |        +14.77 GiB (14.63 GiB) |          98.1% |        約 24.0 GiB |      11.87 GiB | 5.42 / 4.04 / 5.74 / 4.57 秒                     | 5.84 秒 / 1.71 秒 / 0 回                      |        3.2 秒 / 36.5 秒 |
| `thinker_int8wo`          |      248 |     +10.01 GiB |        +12.08 GiB (11.66 GiB) |          83.3% |        約 21.3 GiB |       8.47 GiB | 5.83 / 3.04 / 6.01 / 3.77 秒                     | 5.85 秒 / 1.85 秒 / 0 回                      |       16.3 秒 / 37.3 秒 |
| `thinker_fp8wo`           |      248 |      +9.99 GiB |        +14.04 GiB (13.91 GiB) |          95.9% |        約 23.2 GiB |       8.48 GiB | 7.34 / 4.04 / 7.82 / 5.08 秒                     | 7.29 秒 / 3.54 秒 / 0 回                      |        9.0 秒 / 41.7 秒 |
| `thinker_fp8da`（参考）   |      248 |      +9.99 GiB |        +11.40 GiB (11.26 GiB) |          79.4% |        約 20.6 GiB |       8.47 GiB | 5.36 / 3.00 / 5.68 / 3.70 秒                     | 5.37 秒 / 1.58 秒 / 0 回                      |        8.8 秒 / 40.6 秒 |
| `thinker_int4wo_g128_tg`  |      248 |      +8.71 GiB |         +10.07 GiB (9.77 GiB) |          71.8% |        約 19.3 GiB |       7.17 GiB | 5.65 / 3.00 / 5.59 / 2.77 秒                     | 5.23 秒 / 1.24 秒 / 0 回                      |       16.6 秒 / 37.6 秒 |
| `thinker_int4wo_g128_hqq` |      248 |      +8.67 GiB |          +9.87 GiB (9.74 GiB) |          69.8% |        約 19.1 GiB |       7.17 GiB | 5.58 / 3.07 / 5.53 / 3.07 秒                     | 5.36 秒 / 1.39 秒 / 0 回                      |       35.4 秒 / 54.7 秒 |
| `all_int8wo`              |      679 |      +8.55 GiB |        +10.44 GiB (10.30 GiB) |          73.3% |        約 19.6 GiB |       7.14 GiB | 6.05 / 3.54 / 6.43 / 3.85 秒                     | 6.21 秒 / 2.03 秒 / 0 回                      |       16.0 秒 / 37.0 秒 |
| `all_fp8da`（参考）       |      679 |      +8.57 GiB |          +9.99 GiB (9.83 GiB) |          70.6% |        約 19.2 GiB |       7.15 GiB | 5.75 / 4.04 / 6.36 / 3.94 秒                     | 5.70 秒 / 2.06 秒 / 0 回                      |        9.4 秒 / 43.4 秒 |
| `all_int4wo_g128_tg`      |      678 |      +6.79 GiB |          +8.05 GiB (7.78 GiB) |          59.0% |        約 17.3 GiB |       5.43 GiB | 5.35 / 3.20 / 5.45 / 2.78 秒                     | 5.19 秒 / 1.27 秒 / 0 回                      |       16.2 秒 / 38.2 秒 |
| `all_int4wo_g128_hqq`     |      678 |      +6.79 GiB |          +7.91 GiB (7.77 GiB) |          57.5% |        約 17.1 GiB |       5.42 GiB | 5.35 / 2.87 / 5.36 / 2.80 秒                     | 5.18 秒 / 1.24 秒 / 0 回                      |       43.2 秒 / 61.4 秒 |

### 翻訳・音声品質および声色 3 系統の確認（主要 4 候補）

- **4 方向訳文**: 主要 4 候補（`bf16` / `thinker_int8wo` / `thinker_int4wo_g128_tg` / `all_int4wo_g128_tg`）すべてで `ja2en`（`"Good morning. It’s nice weather again today."`）、`en2ja`（`"おはようございます。今日はまたいい天気ですね。"`）、`ja2ja`（`"おはようございます。今日はまたいい天気ですね。"` または `"今日もいい天気ですね。"`）、`en2en`（`"Good morning. It's nice weather, again today."` または `"Good morning. The weather is nice again today."`）の妥当な訳文を確認した。
- **24 kHz 音声品質**: 全候補で有限値・クリッピング率 0.0%・適正 RMS（0.04〜0.27）を確認し、さらに主要 4 候補の `ja2en`・`en2ja` および `all_int4wo_g128_tg` の `male` / `female` / 連続 17.14 秒出力を直接試聴して、ノイズ・歪み・反復崩れがないことを確認した。
- **声色 3 系統（F0 中央値 / `campplus.onnx` 対象見本コサイン類似度）**: 全候補で 4 系統とも対象見本への類似度が他見本を上回り、明確な声色切替を維持した。

| 候補                     | `self` (F0 / 類似度) | `male` (F0 / 類似度) | `female` (F0 / 類似度) | `custom` (F0 / 類似度) |
| ------------------------ | -------------------- | -------------------- | ---------------------- | ---------------------- |
| `bf16`                   | 268.7 Hz / 0.659     | 121.0 Hz / 0.601     | 225.0 Hz / 0.604       | 267.5 Hz / 0.394       |
| `thinker_int8wo`         | 325.6 Hz / 0.717     | 130.7 Hz / 0.637     | 252.8 Hz / 0.606       | 293.1 Hz / 0.419       |
| `thinker_int4wo_g128_tg` | 326.2 Hz / 0.729     | 133.7 Hz / 0.635     | 262.7 Hz / 0.585       | 328.1 Hz / 0.350       |
| `all_int4wo_g128_tg`     | 289.2 Hz / 0.705     | 121.9 Hz / 0.667     | 244.4 Hz / 0.618       | 267.9 Hz / 0.379       |

### 追加依存パッケージの規模・保守性

- **`torchao 0.18.0`**: PyTorch 公式エコシステム製、wheel 約 3.2 MiB（展開約 21 MiB）、Python 3.14 対応、PyTorch 以外の追加実行時依存ゼロ。`speech-translator-cuda` 依存グループのみへ閉じて追加でき、他サービスへ波及しない。
- 一方 `bitsandbytes` は追加のネイティブ依存群が大きく、`torchao` で CUDA Graph 両立と実時間以上の高速化が成立したため採用不要とした。

## 採否結論と後続方針

**結論: `torchao` weight-only 量子化を採用する（既定値は `bf16` のまま維持し、オプトイン設定として提供する）。**

### 採用する設定仕様（後続タスクの正本）

- 設定キー: 環境変数 `SINCRO_TRANSLATOR_QUANTIZATION` / CLI 引数 `--quantization`
- 許容値と既定値:
    - `bf16`（**既定値**）: 量子化なし（現行ベースライン。24 GB 級以上 GPU や上流準拠の品質基準向け）
    - `thinker-int8`: `thinker_model.model.layers`（248 層）へ `Int8WeightOnlyConfig()` を適用（`audio_encoder` / `talker` は `bf16` 維持。`torch` 予約約 11.7 GiB、約 3.0 GiB 削減、品質劣化リスク最小の省 VRAM 選択肢）
    - `thinker-int4`: `thinker_model.model.layers`（248 層）へ `Int4WeightOnlyConfig(group_size=128, int4_packing_format=TILE_PACKED_TO_4D, int4_choose_qparams_algorithm=TINYGEMM)` を適用（`torch` 予約約 9.8 GiB、約 4.9 GiB 削減、推論速度は `bf16` 同等以上、16 GB GPU でのブラウザー WebGL 併用推奨）
    - `int4`: 全 2D `Linear`（`thinker_model.model.layers`＋`audio_encoder`＋`audio_proj`＋`talker`、形状制約のある `talker.llm_decoder` 1 層は除外、計 678 層）へ同 INT4 設定を適用（`torch` 予約約 7.8 GiB・ロード時ピーク約 5.4 GiB・推論ピーク増分約 8.1 GiB、約 6.8 GiB 削減、12 GB 級 GPU 単独運用および 16 GB GPU での最大余裕確保向け）

### 不採用とした方式と理由

- `Float8WeightOnlyConfig`（`thinker_fp8wo`）: CUDA Graph 録画時に BF16 逆量子化バッファを大量確保し予約 VRAM が約 13.9 GiB に膨らむうえ、処理も約 2 倍遅いため不採用。
- `Float8DynamicActivationFloat8WeightConfig`（`fp8da`）: SM89 以上（Ada/Hopper/Blackwell）限定で Ampere（SM80/86）と互換性がなく、weight-only INT4 より削減幅・速度とも劣るため不採用。
- INT4 `HQQ` アルゴリズム: `TINYGEMM` と比較して起動時量子化時間が +19〜27 秒長い一方、VRAM・速度・品質の明確な優位が確認できなかったため不採用。
- `all_int8wo`: `thinker-int4` より VRAM 削減が少なく推論も遅いため不採用。

### 既定値を `bf16` に据え置く理由と残る制約

- 今回の比較は公開テスト音声（短発話 4 方向・連続 17.14 秒・声色 4 系統）に基づくため、広範な自然会話での長文精度差や Ampere（SM80/86）実機での `_weight_int4pack_mm` 挙動は未実測である。よって既定値は安全側の `bf16` を維持し、16 GB ブラウザー併用や 12 GB GPU 向けに `thinker-int4` / `int4` を明示選択させる方針とする。
- `int4` でもチャット構成（約 9.2 GiB）との合計見込みは約 17.3 GiB であり、16 GB 級 GPU でのチャット＋翻訳同時常駐は引き続き対象外とする。

## テスト

- 対象確認: 固定リビジョン実モデル上で全 10 候補の VRAM・CUDA Graph・4 方向翻訳・声色 4 系統（F0・`campplus.onnx` 類似度）・連続 17.14 秒 1.0x 追従・起動時間を実測し、主要 4 候補の 24 kHz 出力音声を直接試聴確認した。一時検証ファイル（`work.agents/quant-eval/`）は完了前に削除済み。
- 独立評価確認: Codex による比較設計・計測データ・採否方針の独立レビューを実施し、指摘された BF16 キャッシュ解放条件の統一・起動時/推論時ピーク VRAM の分離・温め済みキャッシュ下での再計測を反映した。
- 文書確認: Prettier 検査および `npm run tasks:fixlinks -- --check`、`npm run tasks:done`（`tasks:check` / `tasks:index:check`）を実行して確認する。

## ドキュメント同期の要否

不要（本タスクは比較評価と採否判断の記録のみとし、公開仕様・設定・README の同期は採用後の後続タスクで行う）。

## 関連

- 先行タスク: [translate モードの結合検証（疑似エンジンおよび実モデルによる翻訳・声色・テロップ・口形確認）](../task-261219230441-translate-e2e-verification/task.md)
- 後続タスク: [LIVoice-Simul-4B（CUDA）へ採用した量子化オプションを組み込み設定・Docker・設計を同期する](../task-261220035111-livoice-cuda-quantization-impl/task.md)
