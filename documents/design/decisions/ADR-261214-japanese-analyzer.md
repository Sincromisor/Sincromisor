# ADR-261214 日本語解析の配置形態とMecariの既定採用

## 状態

採用（2026-12-31 改訂）。`voice-synthesizer` 同居の Mecari（ビルド時自動準備付き）を既定とし、独立 HTTP サービス `japanese-analyzer` と任意プロファイル `analyzer` を撤去する。実装・撤去は後続の 2 タスクで完了させる。

## 背景

時刻・時刻範囲・ISO 日付・分数・負号・固有名詞の誤読は会話の意味を損なう。初版（`r1` 評価）では、VOICEVOX 標準＋前処理の対照群が欠落し、独立 HTTP サービス化のコストと Mecari 本体のコストが混同されたまま「直接接続を既定、独立 HTTP サービスを任意プロファイルで残す」提案に留まっていた。

その後、[実会話品質比較](../../../tasks/backend/task-261214021435-analyzer-real-dialogue-quality/task.md)（64 評価文×5 条件×2 スタイル）と[配置形態・コスト比較](../../../tasks/backend/task-261214021436-analyzer-deployment-and-cost-eval/task.md)（1/4/8 並列実測・全体 RSS 比・自動準備ビルド検証・障害試験）を実施し、4 つの選択肢を対等に再評価した。

## 決定した方針

- **同居 Mecari の既定化**: `voice-synthesizer` プロセス内で `japanese_analyzer` ライブラリーと読取専用 mmap の `mecari_worker` 子プロセスを直接呼び出し、既定のクエリ取得経路とする。ASR と同じ固有名詞辞書 CSV および共通の前処理規則（`r3`）を既定で適用する。
- **ビルド時自動準備**: `Docker/voice-synthesizer/Dockerfile` にマルチステージビルドで `mecari_worker` と SHA-256 検証済みモデル・帰属資料を組み込み、利用者が手動ビルドや任意プロファイル指定なしに `docker compose up` だけで利用できる状態を保つ。
- **障害隔離とキャッシュ契約**: C++ 推論は子プロセスで隔離し、異常終了時は当該 1 要求のみ無調整の標準 `/audio_query` で代替してキャッシュ保存を抑止し、次要求で子ワーカーを自動再起動して復帰する。設定切替により `VoiceVoxStandardAnalyzer`（標準＋前処理）または直接接続へ戻せる退路を維持する。
- **独立 HTTP サービスの撤去**: `compose/japanese-analyzer.yml`、`Docker/japanese-analyzer/Dockerfile`、独立 FastAPI サーバー、Consul での `JapaneseAnalyzer` サービス発見、および `voice-synthesizer` 側の HTTP 探索クライアント経路を撤去し、二重構成の保守負債を解消する。

## 比較と判断理由

| 選択肢                                         | 実会話 A 区分一致（21 文） | 常駐メモリ増（全体 6,991 MiB 比） | 運用・保守と判断                                                                                          |
| ---------------------------------------------- | -------------------------: | --------------------------------: | --------------------------------------------------------------------------------------------------------- |
| 1. 直接接続のみ維持                            |                     6 / 21 |                     0 MiB (0.00%) | 最も軽いが、時刻・日付・分数・負号・固有名詞の致命的誤読がそのまま残る                                    |
| 2. 標準＋前処理（同居）を既定化                |                    15 / 21 |              +1 MiB (0.01〜0.02%) | 分数・負号・辞書は直るが、`14:30`・`10:00〜11:30`・`2026-12-14` 等が数字列挙のまま残る                    |
| 3. 同居 Mecari（自動準備付き）を既定化（採用） |                    20 / 21 |         +40〜45 MiB (0.58〜0.65%) | 時刻・日付まで解消し、独立化コスト（約 75 MiB・HTTP 障害・任意プロファイル）と手動ビルドを同時に解消      |
| 4. 独立 HTTP＋Mecari（任意／既定）             |                    20 / 21 |       +115〜118 MiB (1.64〜1.69%) | HTTP 読取期限切れで 30 秒停止・接続終了までキャッシュ全停止。手動手順と二重経路の保守負担が最大のため撤去 |

- `standard-adjusted` → `mecari-adjusted` の純差分では、致命的誤読（A 区分）が 5 件改善した一方、悪化は文脈のない単独短文「端が見える。」1 件のみで、文脈付きの「テーブルの端が見える。」は正常に読まれた。
- 同居 Mecari の追加イメージ層は約 45.2 MB、追加常駐メモリは `full,chat` 全体の約 0.6% であり、実会話品質の改善と `docker compose up` の単一構成化に見合う。

## 実施タスクと見直し条件

- 実装・撤去タスク:
    - [voice-synthesizer同居のMecari解析と自動準備ビルドを既定化する](../../../tasks/backend/task-261231053121-colocate-mecari-in-voice-synthesizer/task.md)
    - [独立japanese-analyzerサービスと任意プロファイルを撤去する](../../../tasks/infrastructure/task-261231053126-remove-standalone-japanese-analyzer/task.md)
- 見直し条件:
    - 上流 `google/mecari` や Clang/Bazel ビルドの保守負担が過大になった場合、または VOICEVOX 標準解析が時刻・ISO 日付を同等に読めるようになった場合は、同居構成のまま `VoiceVoxStandardAnalyzer`（標準＋前処理）または直接接続へ切り替える。
    - 聴感や韻律の微調整が必要になった場合は、[task-261214021435](../../../tasks/backend/task-261214021435-analyzer-real-dialogue-quality/task.md) で整備した再現スクリプトと試聴パッケージから該当文を確認する。
