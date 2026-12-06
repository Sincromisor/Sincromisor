# タスク索引

全カテゴリを横断する進行中タスクとカテゴリ別件数を示す。運用手順は [タスク管理](README.md) を参照する。

<!-- AUTOGEN:tasks START — scripts/tasks/genIndex.mjs が再生成します。手で編集しないでください -->

## 進行中タスク（open 7 件 / blocked 3 件）

### open（未完） — 7 件

| カテゴリ                        | タスク                                                                                                          | タイトル                                                   | 依存状況                                                                                                                                            |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| [frontend](./frontend/index.md) | [task-261207002027-scene-package-format](./frontend/task-261207002027-scene-package-format/task.md)             | 背景シーンパッケージの形式と読み込み検証を定める           | なし（着手可）                                                                                                                                      |
| [frontend](./frontend/index.md) | [task-261207002027-scene-package-runtime](./frontend/task-261207002027-scene-package-runtime/task.md)           | 会話画面のシーン選択と描画をパッケージから解決する         | `task-261207002027-scene-package-format` (open)                                                                                                     |
| [frontend](./frontend/index.md) | [task-261207002028-window-scene-package](./frontend/task-261207002028-window-scene-package/task.md)             | 窓辺の素材と環境表現を標準の背景パッケージに移す           | `task-261207002027-scene-package-runtime` (open)                                                                                                    |
| [frontend](./frontend/index.md) | [task-261207002054-scene-package-catalog](./frontend/task-261207002054-scene-package-catalog/task.md)           | 管理者が静的カタログで背景を全利用者へ配布できるようにする | `task-261207002027-scene-package-format` (open), `task-261207002027-scene-package-runtime` (open)                                                   |
| [frontend](./frontend/index.md) | [task-261207002054-scene-package-import](./frontend/task-261207002054-scene-package-import/task.md)             | 利用者の背景パッケージを検証してブラウザーに保存する       | `task-261207002027-scene-package-format` (open)                                                                                                     |
| [frontend](./frontend/index.md) | [task-261207002055-scene-package-author-guide](./frontend/task-261207002055-scene-package-author-guide/task.md) | 同じ作例で背景の作成・個人追加・管理者配布を通して確認する | `task-261207002028-window-scene-package` (open), `task-261207002054-scene-package-catalog` (open), `task-261207002055-scene-package-library` (open) |
| [frontend](./frontend/index.md) | [task-261207002055-scene-package-library](./frontend/task-261207002055-scene-package-library/task.md)           | 設定画面から個人の背景を追加・選択・削除できるようにする   | `task-261207002027-scene-package-runtime` (open), `task-261207002054-scene-package-import` (open)                                                   |

### blocked（停止中） — 3 件

| カテゴリ                                                      | タスク                                                                                                                                                                 | タイトル                                              | 停止理由・依存                                               |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------ |
| [character-sincro-motion](./character-sincro-motion/index.md) | [task-260712171317-capture-m1-macbook-air-motion-validation-suite](./character-sincro-motion/task-260712171317-capture-m1-macbook-air-motion-validation-suite/task.md) | M1 MacBook Airでジェスチャーの基準値を取得            | M1 MacBook Air実機の内蔵カメラによる120秒収録環境待ち        |
| [performance](./performance/index.md)                         | [task-261101110037-dialogue-endpoint-evaluation](./performance/task-261101110037-dialogue-endpoint-evaluation/task.md)                                                 | MediaPipeの入力窓と対話の発話終端の評価基準を確定する | サンプル位置を事前注釈した利用許可済み日本語実音声の準備待ち |
| [performance](./performance/index.md)                         | [task-261107202017-smart-turn-quality](./performance/task-261107202017-smart-turn-quality/task.md)                                                                     | 発話終端の実音声比較と採用基準を整備する              | 利用許可済みの日本語実音声録音と事前注釈の準備待ち           |

## カテゴリ別集計（全 25 カテゴリ / 全 813 件）

| カテゴリ                                                                    | 未完 | 停止中 | 完了 | 合計 |
| --------------------------------------------------------------------------- | ---- | ------ | ---- | ---- |
| [backend](./backend/index.md)                                               | 0    | 0      | 41   | 41   |
| [bug](./bug/index.md)                                                       | 0    | 0      | 6    | 6    |
| [character-sincro-motion](./character-sincro-motion/index.md)               | 0    | 1      | 136  | 138  |
| [dependency-security](./dependency-security/index.md)                       | 0    | 0      | 12   | 12   |
| [design-documents](./design-documents/index.md)                             | 0    | 0      | 10   | 10   |
| [docs](./docs/index.md)                                                     | 0    | 0      | 10   | 10   |
| [documentation](./documentation/index.md)                                   | 0    | 0      | 44   | 44   |
| [failure-diagnostics](./failure-diagnostics/index.md)                       | 0    | 0      | 30   | 30   |
| [frontend](./frontend/index.md)                                             | 7    | 0      | 82   | 90   |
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
