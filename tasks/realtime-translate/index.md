# realtime-translate タスク一覧

<!-- AUTOGEN:tasks START — scripts/tasks/genIndex.mjs が再生成します。手で編集しないでください -->

## タスク一覧（自動生成 / 全 13 件）

### open（未完） — 1 件

| タスク                                                                                                                     | タイトル                                                                  | 判定 | 依存 |
| -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ---- | ---- |
| [task-261220182338-refactor-speech-translator-structure](./task-261220182338-refactor-speech-translator-structure/task.md) | speech-translatorのエンジン・ワーカー・ストリーム処理の責務分割と重複解消 | —    | —    |

### done（完了） — 12 件

| タスク                                                                                                                 | タイトル                                                                                          | 判定    | 依存                                                                                                |
| ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ------- | --------------------------------------------------------------------------------------------------- |
| [task-261219230349-translate-contracts-and-design](./task-261219230349-translate-contracts-and-design/task.md)         | リアルタイム音声翻訳（translate）の通信契約とサービス構成を確定する                               | ✅ PASS | —                                                                                                   |
| [task-261219230358-translator-service-skeleton](./task-261219230358-translator-service-skeleton/task.md)               | speech-translator サービスの骨格・WebSocket契約・疑似エンジンを実装する                           | ✅ PASS | `task-261219230349-translate-contracts-and-design`                                                  |
| [task-261219230403-translator-livoice-cuda-engine](./task-261219230403-translator-livoice-cuda-engine/task.md)         | speech-translator に LIVoice-Simul-4B（CUDA）エンジンと声色参照機能を実装する                     | ✅ PASS | `task-261219230358-translator-service-skeleton`                                                     |
| [task-261219230408-sincro-rtc-translate-bridge](./task-261219230408-sincro-rtc-translate-bridge/task.md)               | sincro-rtc に translate モードのセッション経路と音声・テロップ同期出力を実装する                  | ✅ PASS | `task-261219230358-translator-service-skeleton`                                                     |
| [task-261219230414-frontend-audio-lipsync](./task-261219230414-frontend-audio-lipsync/task.md)                         | 受信音声トラック駆動のリアルタイム口形同期（wLipSync）をキャラクター層へ追加する                  | ✅ PASS | `task-261219230349-translate-contracts-and-design`                                                  |
| [task-261219230419-frontend-translate-voice-and-rtc](./task-261219230419-frontend-translate-voice-and-rtc/task.md)     | フロントエンドに声色見本生成・プリセット音声と translate RTC契約を実装する                        | ✅ PASS | `task-261219230349-translate-contracts-and-design`                                                  |
| [task-261219230428-frontend-translate-ui-and-telop](./task-261219230428-frontend-translate-ui-and-telop/task.md)       | トップページ・設定UI・翻訳テロップ表示に translate 体験を追加する                                 | ✅ PASS | `task-261219230414-frontend-audio-lipsync`, `task-261219230419-frontend-translate-voice-and-rtc`    |
| [task-261219230434-compose-translate-profile](./task-261219230434-compose-translate-profile/task.md)                   | speech-translator の Dockerfile・Compose translate プロファイルとモデル配置手順を整備する         | ✅ PASS | `task-261219230403-translator-livoice-cuda-engine`, `task-261219230408-sincro-rtc-translate-bridge` |
| [task-261219230441-translate-e2e-verification](./task-261219230441-translate-e2e-verification/task.md)                 | translate モードの結合検証（疑似エンジンおよび実モデルによる翻訳・声色・テロップ・口形確認）      | ✅ PASS | `task-261219230428-frontend-translate-ui-and-telop`, `task-261219230434-compose-translate-profile`  |
| [task-261220035104-livoice-cuda-quantization-eval](./task-261220035104-livoice-cuda-quantization-eval/task.md)         | LIVoice-Simul-4B（CUDA）のweight-only量子化によるVRAM削減・速度・品質を比較評価し採用方針を決める | ✅ PASS | `task-261219230441-translate-e2e-verification`                                                      |
| [task-261220035111-livoice-cuda-quantization-impl](./task-261220035111-livoice-cuda-quantization-impl/task.md)         | LIVoice-Simul-4B（CUDA）へ採用した量子化オプションを組み込み設定・Docker・設計を同期する          | ✅ PASS | `task-261220035104-livoice-cuda-quantization-eval`                                                  |
| [task-261220055500-speech-translator-idle-cpu-offload](./task-261220055500-speech-translator-idle-cpu-offload/task.md) | speech-translatorのアイドル時CPU退避で待機中VRAM消費を抑える                                      | ✅ PASS | —                                                                                                   |

<!-- AUTOGEN:tasks END -->
