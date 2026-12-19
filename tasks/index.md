# タスク索引

全カテゴリを横断する進行中タスクとカテゴリ別件数を示す。運用手順は [タスク管理](README.md) を参照する。

<!-- AUTOGEN:tasks START — scripts/tasks/genIndex.mjs が再生成します。手で編集しないでください -->

## 進行中タスク（open 8 件 / blocked 3 件）

### open（未完） — 8 件

| カテゴリ                                            | タスク                                                                                                                                           | タイトル                                                                   | 依存状況                                                  |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- | --------------------------------------------------------- |
| [backend](./backend/index.md)                       | [task-261214021435-analyzer-real-dialogue-quality](./backend/task-261214021435-analyzer-real-dialogue-quality/task.md)                           | 実会話分布と標準前処理対照を含む品質・聴取比較をやり直す                   | 解決済み（着手可）                                        |
| [backend](./backend/index.md)                       | [task-261214021440-analyzer-adoption-reassessment](./backend/task-261214021440-analyzer-adoption-reassessment/task.md)                           | システム全体の品質とコストに基づき日本語解析とMecariの採用方針を再判断する | `task-261214021435-analyzer-real-dialogue-quality` (open) |
| [backend](./backend/index.md)                       | [task-261220051117-recognizer-nemo-partial-mode-and-cpu-assist](./backend/task-261220051117-recognizer-nemo-partial-mode-and-cpu-assist/task.md) | GPU音声認識の暫定処理モードを柔軟化し発話中のGPU負荷を抑える               | 解決済み（着手可）                                        |
| [backend](./backend/index.md)                       | [task-261220051201-recognizer-nemo-idle-cpu-offload](./backend/task-261220051201-recognizer-nemo-idle-cpu-offload/task.md)                       | GPU音声認識のアイドル時CPU退避で待機中VRAM消費を抑える                     | 解決済み（着手可）                                        |
| [backend](./backend/index.md)                       | [task-261220055522-recognizer-parakeet-torchao-quantization](./backend/task-261220055522-recognizer-parakeet-torchao-quantization/task.md)       | Parakeetのtorchao重み量子化を比較評価し省VRAM精度オプションを組み込む      | 解決済み（着手可）                                        |
| [infrastructure](./infrastructure/index.md)         | [task-261220051137-llama-server-idle-vram-sleep](./infrastructure/task-261220051137-llama-server-idle-vram-sleep/task.md)                        | llama-serverのアイドル時VRAM解放の挙動を確認し設定を導入する               | 解決済み（着手可）                                        |
| [infrastructure](./infrastructure/index.md)         | [task-261220055543-gemma-chat-shared-llama-server](./infrastructure/task-261220055543-gemma-chat-shared-llama-server/task.md)                    | gemma-chatとchatのllama-server共有構成を導入しGemma二重常駐を解消する      | 解決済み（着手可）                                        |
| [realtime-translate](./realtime-translate/index.md) | [task-261220055500-speech-translator-idle-cpu-offload](./realtime-translate/task-261220055500-speech-translator-idle-cpu-offload/task.md)        | speech-translatorのアイドル時CPU退避で待機中VRAM消費を抑える               | なし（着手可）                                            |

### blocked（停止中） — 3 件

| カテゴリ                                                      | タスク                                                                                                                                                                 | タイトル                                              | 停止理由・依存                                               |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------ |
| [character-sincro-motion](./character-sincro-motion/index.md) | [task-260712171317-capture-m1-macbook-air-motion-validation-suite](./character-sincro-motion/task-260712171317-capture-m1-macbook-air-motion-validation-suite/task.md) | M1 MacBook Airでジェスチャーの基準値を取得            | M1 MacBook Air実機の内蔵カメラによる120秒収録環境待ち        |
| [performance](./performance/index.md)                         | [task-261101110037-dialogue-endpoint-evaluation](./performance/task-261101110037-dialogue-endpoint-evaluation/task.md)                                                 | MediaPipeの入力窓と対話の発話終端の評価基準を確定する | サンプル位置を事前注釈した利用許可済み日本語実音声の準備待ち |
| [performance](./performance/index.md)                         | [task-261107202017-smart-turn-quality](./performance/task-261107202017-smart-turn-quality/task.md)                                                                     | 発話終端の実音声比較と採用基準を整備する              | 利用許可済みの日本語実音声録音と事前注釈の準備待ち           |

## カテゴリ別集計（全 26 カテゴリ / 全 902 件）

| カテゴリ                                                                    | 未完 | 停止中 | 完了 | 合計 |
| --------------------------------------------------------------------------- | ---- | ------ | ---- | ---- |
| [backend](./backend/index.md)                                               | 5    | 0      | 58   | 63   |
| [bug](./bug/index.md)                                                       | 0    | 0      | 7    | 7    |
| [character-sincro-motion](./character-sincro-motion/index.md)               | 0    | 1      | 140  | 142  |
| [dependency-security](./dependency-security/index.md)                       | 0    | 0      | 12   | 12   |
| [design-documents](./design-documents/index.md)                             | 0    | 0      | 10   | 10   |
| [docs](./docs/index.md)                                                     | 0    | 0      | 10   | 10   |
| [documentation](./documentation/index.md)                                   | 0    | 0      | 47   | 47   |
| [failure-diagnostics](./failure-diagnostics/index.md)                       | 0    | 0      | 32   | 32   |
| [frontend](./frontend/index.md)                                             | 0    | 0      | 126  | 127  |
| [frontend-coding-standards](./frontend-coding-standards/index.md)           | 0    | 0      | 13   | 13   |
| [frontend-directory-restructure](./frontend-directory-restructure/index.md) | 0    | 0      | 26   | 26   |
| [frontend-maintenance](./frontend-maintenance/index.md)                     | 0    | 0      | 70   | 70   |
| [frontend-tooling](./frontend-tooling/index.md)                             | 0    | 0      | 6    | 6    |
| [frontend-ui-guidance](./frontend-ui-guidance/index.md)                     | 0    | 0      | 62   | 62   |
| [infrastructure](./infrastructure/index.md)                                 | 2    | 0      | 59   | 61   |
| [media-device-selection](./media-device-selection/index.md)                 | 0    | 0      | 8    | 8    |
| [multimodal-asr](./multimodal-asr/index.md)                                 | 0    | 0      | 26   | 34   |
| [performance](./performance/index.md)                                       | 0    | 2      | 11   | 13   |
| [proper-noun-biasing](./proper-noun-biasing/index.md)                       | 0    | 0      | 10   | 10   |
| [python-tooling](./python-tooling/index.md)                                 | 0    | 0      | 2    | 2    |
| [realtime-translate](./realtime-translate/index.md)                         | 1    | 0      | 11   | 12   |
| [rtc](./rtc/index.md)                                                       | 0    | 0      | 2    | 2    |
| [rtc-maintenance](./rtc-maintenance/index.md)                               | 0    | 0      | 9    | 9    |
| [server](./server/index.md)                                                 | 0    | 0      | 2    | 2    |
| [sincro-rtc](./sincro-rtc/index.md)                                         | 0    | 0      | 70   | 76   |
| [task-management](./task-management/index.md)                               | 0    | 0      | 46   | 46   |

<!-- AUTOGEN:tasks END -->
