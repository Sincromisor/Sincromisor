# タスク索引

全カテゴリを横断する進行中タスクとカテゴリ別件数を示す。運用手順は [タスク管理](README.md) を参照する。

<!-- AUTOGEN:tasks START — scripts/tasks/genIndex.mjs が再生成します。手で編集しないでください -->

## 進行中タスク（open 19 件 / blocked 0 件）

### open（未完） — 19 件

| カテゴリ                                    | タスク                                                                                                          | タイトル                                               | 依存状況                                                                                                                                                                                                                        |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [backend](./backend/index.md)               | [task-270102025519-tts-cache-policy](./backend/task-270102025519-tts-cache-policy/task.md)                      | 合成音声キャッシュの無効化と短文限定に対応する         | なし（着手可）                                                                                                                                                                                                                  |
| [backend](./backend/index.md)               | [task-270102025520-recognition-storage-policy](./backend/task-270102025520-recognition-storage-policy/task.md)  | 音声認識結果と録音の保存先を選択可能にする             | なし（着手可）                                                                                                                                                                                                                  |
| [backend](./backend/index.md)               | [task-270102025520-sincro-punctuation](./backend/task-270102025520-sincro-punctuation/task.md)                  | シンクロの読み上げを辞書不要の句読点単位で分ける       | なし（着手可）                                                                                                                                                                                                                  |
| [backend](./backend/index.md)               | [task-270102025520-tts-engine-boundary](./backend/task-270102025520-tts-engine-boundary/task.md)                | 逐次音声合成の共通処理をVOICEVOXから分離する           | `task-270102025519-tts-cache-policy` (open)                                                                                                                                                                                     |
| [backend](./backend/index.md)               | [task-270102025520-tts-engine-cache](./backend/task-270102025520-tts-engine-cache/task.md)                      | 合成方式と話者ごとに音声キャッシュを分離する           | `task-270102025520-tts-engine-boundary` (open)                                                                                                                                                                                  |
| [backend](./backend/index.md)               | [task-270102025520-tts-worker-lifecycle](./backend/task-270102025520-tts-worker-lifecycle/task.md)              | ローカル音声合成ワーカーの要求と終了処理を共通化する   | なし（着手可）                                                                                                                                                                                                                  |
| [backend](./backend/index.md)               | [task-270102025521-chibi-worker](./backend/task-270102025521-chibi-worker/task.md)                              | chibi-ttsとchibi-yomiで日本語音声を合成する            | `task-270102025520-tts-worker-lifecycle` (open), `task-270102025520-tts-engine-boundary` (open), `task-270102025521-chibi-assets` (open)                                                                                        |
| [backend](./backend/index.md)               | [task-270102025521-irodori-worker](./backend/task-270102025521-irodori-worker/task.md)                          | Irodoriの省メモリ合成を常駐ワーカーへ接続する          | `task-270102025520-tts-worker-lifecycle` (open), `task-270102025520-tts-engine-boundary` (open), `task-270102025521-irodori-assets` (open)                                                                                      |
| [backend](./backend/index.md)               | [task-270102025521-tts-engine-selection](./backend/task-270102025521-tts-engine-selection/task.md)              | 配備時に合成エンジンを選び音声合成サービスへ接続する   | `task-270102025521-irodori-worker` (open), `task-270102025521-chibi-worker` (open), `task-270102025520-tts-engine-cache` (open), `task-270102025519-tts-lipsync-selection` (open), `task-270102025519-tts-segment-telop` (open) |
| [infrastructure](./infrastructure/index.md) | [task-270102025520-cpu-sincro-compose](./infrastructure/task-270102025520-cpu-sincro-compose/task.md)           | CPU認識器だけを起動するシンクロ専用配置を追加する      | 解決済み（着手可）                                                                                                                                                                                                              |
| [infrastructure](./infrastructure/index.md) | [task-270102025520-voicevox-cpu-threads](./infrastructure/task-270102025520-voicevox-cpu-threads/task.md)       | VOICEVOXのCPUスレッド数を設定可能にする                | なし（着手可）                                                                                                                                                                                                                  |
| [infrastructure](./infrastructure/index.md) | [task-270102025521-chibi-assets](./infrastructure/task-270102025521-chibi-assets/task.md)                       | chibi-ttsの実行環境と量子化モデルを配布用に準備する    | なし（着手可）                                                                                                                                                                                                                  |
| [infrastructure](./infrastructure/index.md) | [task-270102025521-irodori-assets](./infrastructure/task-270102025521-irodori-assets/task.md)                   | IrodoriのCPU実行環境とモデルの準備手順を用意する       | なし（着手可）                                                                                                                                                                                                                  |
| [infrastructure](./infrastructure/index.md) | [task-270102025521-optional-speech-storage](./infrastructure/task-270102025521-optional-speech-storage/task.md) | 認識保存と合成キャッシュを使わない構成の起動依存を外す | `task-270102025519-tts-cache-policy` (open), `task-270102025520-recognition-storage-policy` (open)                                                                                                                              |
| [infrastructure](./infrastructure/index.md) | [task-270102025521-tts-compose-selection](./infrastructure/task-270102025521-tts-compose-selection/task.md)     | 選択した合成エンジンだけをComposeで起動する            | `task-270102025521-tts-engine-selection` (open)                                                                                                                                                                                 |
| [infrastructure](./infrastructure/index.md) | [task-270102025522-sincro-lite-profile](./infrastructure/task-270102025522-sincro-lite-profile/task.md)         | 単一ホスト向けの軽量シンクロ構成を提供する             | `task-270102025520-cpu-sincro-compose` (open), `task-270102025521-optional-speech-storage` (open), `task-270102025521-tts-compose-selection` (open), `task-270102025520-sincro-punctuation` (open)                              |
| [performance](./performance/index.md)       | [task-270102025522-sincro-lite-validation](./performance/task-270102025522-sincro-lite-validation/task.md)      | 2vCPU・2GB相当でシンクロの音声往復と資源消費を確認する | `task-270102025522-sincro-lite-profile` (open)                                                                                                                                                                                  |
| [sincro-rtc](./sincro-rtc/index.md)         | [task-270102025519-tts-lipsync-selection](./sincro-rtc/task-270102025519-tts-lipsync-selection/task.md)         | 音声合成方式に応じて受信音声による口形同期を選ぶ       | なし（着手可）                                                                                                                                                                                                                  |
| [sincro-rtc](./sincro-rtc/index.md)         | [task-270102025519-tts-segment-telop](./sincro-rtc/task-270102025519-tts-segment-telop/task.md)                 | モーラのない合成音声に区間単位のテロップを同期する     | なし（着手可）                                                                                                                                                                                                                  |

## カテゴリ別集計（全 26 カテゴリ / 全 1034 件）

| カテゴリ                                                                    | 未完 | 停止中 | 完了 | 合計 |
| --------------------------------------------------------------------------- | ---- | ------ | ---- | ---- |
| [backend](./backend/index.md)                                               | 9    | 0      | 89   | 100  |
| [bug](./bug/index.md)                                                       | 0    | 0      | 7    | 7    |
| [character-sincro-motion](./character-sincro-motion/index.md)               | 0    | 0      | 140  | 142  |
| [dependency-security](./dependency-security/index.md)                       | 0    | 0      | 13   | 13   |
| [design-documents](./design-documents/index.md)                             | 0    | 0      | 10   | 10   |
| [docs](./docs/index.md)                                                     | 0    | 0      | 10   | 10   |
| [documentation](./documentation/index.md)                                   | 0    | 0      | 54   | 54   |
| [failure-diagnostics](./failure-diagnostics/index.md)                       | 0    | 0      | 32   | 32   |
| [frontend](./frontend/index.md)                                             | 0    | 0      | 157  | 158  |
| [frontend-coding-standards](./frontend-coding-standards/index.md)           | 0    | 0      | 13   | 13   |
| [frontend-directory-restructure](./frontend-directory-restructure/index.md) | 0    | 0      | 26   | 26   |
| [frontend-maintenance](./frontend-maintenance/index.md)                     | 0    | 0      | 73   | 73   |
| [frontend-tooling](./frontend-tooling/index.md)                             | 0    | 0      | 7    | 7    |
| [frontend-ui-guidance](./frontend-ui-guidance/index.md)                     | 0    | 0      | 62   | 62   |
| [infrastructure](./infrastructure/index.md)                                 | 7    | 0      | 78   | 86   |
| [media-device-selection](./media-device-selection/index.md)                 | 0    | 0      | 8    | 8    |
| [multimodal-asr](./multimodal-asr/index.md)                                 | 0    | 0      | 26   | 34   |
| [performance](./performance/index.md)                                       | 1    | 0      | 13   | 17   |
| [proper-noun-biasing](./proper-noun-biasing/index.md)                       | 0    | 0      | 10   | 10   |
| [python-tooling](./python-tooling/index.md)                                 | 0    | 0      | 2    | 2    |
| [realtime-translate](./realtime-translate/index.md)                         | 0    | 0      | 13   | 13   |
| [rtc](./rtc/index.md)                                                       | 0    | 0      | 2    | 2    |
| [rtc-maintenance](./rtc-maintenance/index.md)                               | 0    | 0      | 10   | 10   |
| [server](./server/index.md)                                                 | 0    | 0      | 2    | 2    |
| [sincro-rtc](./sincro-rtc/index.md)                                         | 2    | 0      | 86   | 94   |
| [task-management](./task-management/index.md)                               | 0    | 0      | 49   | 49   |

<!-- AUTOGEN:tasks END -->
