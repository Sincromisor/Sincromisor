# タスク索引

全カテゴリを横断する進行中タスクとカテゴリ別件数を示す。運用手順は [タスク管理](README.md) を参照する。

<!-- AUTOGEN:tasks START — scripts/tasks/genIndex.mjs が再生成します。手で編集しないでください -->

## 進行中タスク（open 10 件 / blocked 3 件）

### open（未完） — 10 件

| カテゴリ                                              | タスク                                                                                                                       | タイトル                                                             | 依存状況                                             |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | ---------------------------------------------------- |
| [failure-diagnostics](./failure-diagnostics/index.md) | [task-261206040145-frontend-probe-summary](./failure-diagnostics/task-261206040145-frontend-probe-summary/task.md)           | フロントエンドの正常な死活確認ログをVectorで集約する                 | なし（着手可）                                       |
| [failure-diagnostics](./failure-diagnostics/index.md) | [task-261206040145-python-probe-logs](./failure-diagnostics/task-261206040145-python-probe-logs/task.md)                     | Python APIの死活確認ログを安全に分類し正常応答を集約する             | なし（着手可）                                       |
| [failure-diagnostics](./failure-diagnostics/index.md) | [task-261206040145-voicevox-probe-summary](./failure-diagnostics/task-261206040145-voicevox-probe-summary/task.md)           | VOICEVOXの死活確認ログを音声生成の記録設定に合わせて集約する         | `task-261206040145-frontend-probe-summary` (open)    |
| [failure-diagnostics](./failure-diagnostics/index.md) | [task-261206040146-python-registration-summary](./failure-diagnostics/task-261206040146-python-registration-summary/task.md) | PythonサービスのConsul再登録ログを状態変化と定期要約にまとめる       | なし（着手可）                                       |
| [failure-diagnostics](./failure-diagnostics/index.md) | [task-261206040146-shell-registration-summary](./failure-diagnostics/task-261206040146-shell-registration-summary/task.md)   | シェルのConsul登録ログに重大度を付けて正常な再登録をまとめる         | なし（着手可）                                       |
| [failure-diagnostics](./failure-diagnostics/index.md) | [task-261206040147-observer-delivery-summary](./failure-diagnostics/task-261206040147-observer-delivery-summary/task.md)     | ログ配送の正常時出力をまとめて収集異常を重大度で検索できるようにする | なし（着手可）                                       |
| [failure-diagnostics](./failure-diagnostics/index.md) | [task-261206040147-rtc-connection-log-events](./failure-diagnostics/task-261206040147-rtc-connection-log-events/task.md)     | RTCのパイプライン接続結果をイベント名で検索できるようにする          | なし（着手可）                                       |
| [failure-diagnostics](./failure-diagnostics/index.md) | [task-261206040147-s3-registration-summary](./failure-diagnostics/task-261206040147-s3-registration-summary/task.md)         | S3のConsul登録結果を正しく記録し正常な更新をまとめる                 | なし（着手可）                                       |
| [failure-diagnostics](./failure-diagnostics/index.md) | [task-261206040148-conversation-log-guide](./failure-diagnostics/task-261206040148-conversation-log-guide/task.md)           | 字幕と返答音声の不調をログで切り分ける手順を整える                   | `task-261206040147-rtc-connection-log-events` (open) |
| [failure-diagnostics](./failure-diagnostics/index.md) | [task-261206040148-operations-log-guide](./failure-diagnostics/task-261206040148-operations-log-guide/task.md)               | サービス探索とログ収集の障害を切り分ける手順を整える                 | なし（着手可）                                       |

### blocked（停止中） — 3 件

| カテゴリ                                                      | タスク                                                                                                                                                                 | タイトル                                              | 停止理由・依存                                               |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------ |
| [character-sincro-motion](./character-sincro-motion/index.md) | [task-260712171317-capture-m1-macbook-air-motion-validation-suite](./character-sincro-motion/task-260712171317-capture-m1-macbook-air-motion-validation-suite/task.md) | M1 MacBook Airでジェスチャーの基準値を取得            | M1 MacBook Air実機の内蔵カメラによる120秒収録環境待ち        |
| [performance](./performance/index.md)                         | [task-261101110037-dialogue-endpoint-evaluation](./performance/task-261101110037-dialogue-endpoint-evaluation/task.md)                                                 | MediaPipeの入力窓と対話の発話終端の評価基準を確定する | サンプル位置を事前注釈した利用許可済み日本語実音声の準備待ち |
| [performance](./performance/index.md)                         | [task-261107202017-smart-turn-quality](./performance/task-261107202017-smart-turn-quality/task.md)                                                                     | 発話終端の実音声比較と採用基準を整備する              | 利用許可済みの日本語実音声録音と事前注釈の準備待ち           |

## カテゴリ別集計（全 25 カテゴリ / 全 783 件）

| カテゴリ                                                                    | 未完 | 停止中 | 完了 | 合計 |
| --------------------------------------------------------------------------- | ---- | ------ | ---- | ---- |
| [backend](./backend/index.md)                                               | 0    | 0      | 41   | 41   |
| [bug](./bug/index.md)                                                       | 0    | 0      | 6    | 6    |
| [character-sincro-motion](./character-sincro-motion/index.md)               | 0    | 1      | 132  | 134  |
| [dependency-security](./dependency-security/index.md)                       | 0    | 0      | 12   | 12   |
| [design-documents](./design-documents/index.md)                             | 0    | 0      | 10   | 10   |
| [docs](./docs/index.md)                                                     | 0    | 0      | 10   | 10   |
| [documentation](./documentation/index.md)                                   | 0    | 0      | 44   | 44   |
| [failure-diagnostics](./failure-diagnostics/index.md)                       | 10   | 0      | 19   | 29   |
| [frontend](./frontend/index.md)                                             | 0    | 0      | 65   | 65   |
| [frontend-coding-standards](./frontend-coding-standards/index.md)           | 0    | 0      | 13   | 13   |
| [frontend-directory-restructure](./frontend-directory-restructure/index.md) | 0    | 0      | 26   | 26   |
| [frontend-maintenance](./frontend-maintenance/index.md)                     | 0    | 0      | 69   | 69   |
| [frontend-tooling](./frontend-tooling/index.md)                             | 0    | 0      | 6    | 6    |
| [frontend-ui-guidance](./frontend-ui-guidance/index.md)                     | 0    | 0      | 62   | 62   |
| [infrastructure](./infrastructure/index.md)                                 | 0    | 0      | 58   | 58   |
| [media-device-selection](./media-device-selection/index.md)                 | 0    | 0      | 8    | 8    |
| [multimodal-asr](./multimodal-asr/index.md)                                 | 0    | 0      | 25   | 33   |
| [performance](./performance/index.md)                                       | 0    | 2      | 11   | 13   |
| [proper-noun-biasing](./proper-noun-biasing/index.md)                       | 0    | 0      | 10   | 10   |
| [python-tooling](./python-tooling/index.md)                                 | 0    | 0      | 2    | 2    |
| [rtc](./rtc/index.md)                                                       | 0    | 0      | 2    | 2    |
| [rtc-maintenance](./rtc-maintenance/index.md)                               | 0    | 0      | 9    | 9    |
| [server](./server/index.md)                                                 | 0    | 0      | 2    | 2    |
| [sincro-rtc](./sincro-rtc/index.md)                                         | 0    | 0      | 70   | 76   |
| [task-management](./task-management/index.md)                               | 0    | 0      | 43   | 43   |

<!-- AUTOGEN:tasks END -->
