# タスク索引

全カテゴリを横断する進行中タスクとカテゴリ別件数を示す。運用手順は [タスク管理](README.md) を参照する。

<!-- AUTOGEN:tasks START — scripts/tasks/genIndex.mjs が再生成します。手で編集しないでください -->

## 進行中タスク（open 8 件 / blocked 3 件）

### open（未完） — 8 件

| カテゴリ                                  | タスク                                                                                                                                                                      | タイトル                                                                                          | 依存状況                                                                                                                                                                                                    |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [backend](./backend/index.md)             | [task-261214021435-analyzer-real-dialogue-quality](./backend/task-261214021435-analyzer-real-dialogue-quality/task.md)                                                      | 実会話分布と標準前処理対照を含む品質・聴取比較をやり直す                                          | 解決済み（着手可）                                                                                                                                                                                          |
| [backend](./backend/index.md)             | [task-261214021440-analyzer-adoption-reassessment](./backend/task-261214021440-analyzer-adoption-reassessment/task.md)                                                      | システム全体の品質とコストに基づき日本語解析とMecariの採用方針を再判断する                        | `task-261214021435-analyzer-real-dialogue-quality` (open)                                                                                                                                                   |
| [documentation](./documentation/index.md) | [task-261230011316-passkey-auth-deployment-and-user-guide](./documentation/task-261230011316-passkey-auth-deployment-and-user-guide/task.md)                                | Passkey認証とユーザー管理の導入・運用ガイドを作成しREADMEと設定例を同期する                       | `task-261230011301-fix-talk-home-auth-navigation-and-responsive` (open), `task-261230011309-fix-auth-page-ux-and-profile-management` (open), `task-261230011309-fix-admin-console-ux-and-pagination` (open) |
| [frontend](./frontend/index.md)           | [task-261230011301-fix-talk-home-auth-navigation-and-responsive](./frontend/task-261230011301-fix-talk-home-auth-navigation-and-responsive/task.md)                         | トップページ・会話画面の認証導線、狭幅レイアウトおよびOBS・非管理者向け案内を改善する             | なし（着手可）                                                                                                                                                                                              |
| [frontend](./frontend/index.md)           | [task-261230011309-fix-admin-console-ux-and-pagination](./frontend/task-261230011309-fix-admin-console-ux-and-pagination/task.md)                                           | 管理者コンソール(/admin/)の表示名編集・リンクコピー状態・セッション失効・記憶ページ送りを改善する | `task-261230011300-passkey-auth-profile-preview-and-session-revocation-api` (open)                                                                                                                          |
| [frontend](./frontend/index.md)           | [task-261230011309-fix-auth-page-ux-and-profile-management](./frontend/task-261230011309-fix-auth-page-ux-and-profile-management/task.md)                                   | 認証ページ(/auth/)のサインイン後遷移・招待フロー・表示名変更と全端末ログアウトUXを改善する        | `task-261230011300-passkey-auth-profile-preview-and-session-revocation-api` (open)                                                                                                                          |
| [performance](./performance/index.md)     | [task-261227193715-barge-in-preemptive-real-env-validation](./performance/task-261227193715-barge-in-preemptive-real-env-validation/task.md)                                | 実機環境でBarge-in誤発火頻度と投機的LLM生成の遅延・負荷を実測検証する                             | 解決済み（着手可）                                                                                                                                                                                          |
| [sincro-rtc](./sincro-rtc/index.md)       | [task-261230011300-passkey-auth-profile-preview-and-session-revocation-api](./sincro-rtc/task-261230011300-passkey-auth-profile-preview-and-session-revocation-api/task.md) | Passkey認証APIに表示名変更・招待種別確認・Passkey失効時セッション遮断を追加する                   | なし（着手可）                                                                                                                                                                                              |

### blocked（停止中） — 3 件

| カテゴリ                                                      | タスク                                                                                                                                                                 | タイトル                                              | 停止理由・依存                                               |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------ |
| [character-sincro-motion](./character-sincro-motion/index.md) | [task-260712171317-capture-m1-macbook-air-motion-validation-suite](./character-sincro-motion/task-260712171317-capture-m1-macbook-air-motion-validation-suite/task.md) | M1 MacBook Airでジェスチャーの基準値を取得            | M1 MacBook Air実機の内蔵カメラによる120秒収録環境待ち        |
| [performance](./performance/index.md)                         | [task-261101110037-dialogue-endpoint-evaluation](./performance/task-261101110037-dialogue-endpoint-evaluation/task.md)                                                 | MediaPipeの入力窓と対話の発話終端の評価基準を確定する | サンプル位置を事前注釈した利用許可済み日本語実音声の準備待ち |
| [performance](./performance/index.md)                         | [task-261107202017-smart-turn-quality](./performance/task-261107202017-smart-turn-quality/task.md)                                                                     | 発話終端の実音声比較と採用基準を整備する              | 利用許可済みの日本語実音声録音と事前注釈の準備待ち           |

## カテゴリ別集計（全 26 カテゴリ / 全 989 件）

| カテゴリ                                                                    | 未完 | 停止中 | 完了 | 合計 |
| --------------------------------------------------------------------------- | ---- | ------ | ---- | ---- |
| [backend](./backend/index.md)                                               | 2    | 0      | 81   | 83   |
| [bug](./bug/index.md)                                                       | 0    | 0      | 7    | 7    |
| [character-sincro-motion](./character-sincro-motion/index.md)               | 0    | 1      | 140  | 142  |
| [dependency-security](./dependency-security/index.md)                       | 0    | 0      | 13   | 13   |
| [design-documents](./design-documents/index.md)                             | 0    | 0      | 10   | 10   |
| [docs](./docs/index.md)                                                     | 0    | 0      | 10   | 10   |
| [documentation](./documentation/index.md)                                   | 1    | 0      | 52   | 53   |
| [failure-diagnostics](./failure-diagnostics/index.md)                       | 0    | 0      | 32   | 32   |
| [frontend](./frontend/index.md)                                             | 3    | 0      | 145  | 149  |
| [frontend-coding-standards](./frontend-coding-standards/index.md)           | 0    | 0      | 13   | 13   |
| [frontend-directory-restructure](./frontend-directory-restructure/index.md) | 0    | 0      | 26   | 26   |
| [frontend-maintenance](./frontend-maintenance/index.md)                     | 0    | 0      | 73   | 73   |
| [frontend-tooling](./frontend-tooling/index.md)                             | 0    | 0      | 7    | 7    |
| [frontend-ui-guidance](./frontend-ui-guidance/index.md)                     | 0    | 0      | 62   | 62   |
| [infrastructure](./infrastructure/index.md)                                 | 0    | 0      | 74   | 74   |
| [media-device-selection](./media-device-selection/index.md)                 | 0    | 0      | 8    | 8    |
| [multimodal-asr](./multimodal-asr/index.md)                                 | 0    | 0      | 26   | 34   |
| [performance](./performance/index.md)                                       | 1    | 2      | 13   | 16   |
| [proper-noun-biasing](./proper-noun-biasing/index.md)                       | 0    | 0      | 10   | 10   |
| [python-tooling](./python-tooling/index.md)                                 | 0    | 0      | 2    | 2    |
| [realtime-translate](./realtime-translate/index.md)                         | 0    | 0      | 13   | 13   |
| [rtc](./rtc/index.md)                                                       | 0    | 0      | 2    | 2    |
| [rtc-maintenance](./rtc-maintenance/index.md)                               | 0    | 0      | 10   | 10   |
| [server](./server/index.md)                                                 | 0    | 0      | 2    | 2    |
| [sincro-rtc](./sincro-rtc/index.md)                                         | 1    | 0      | 82   | 89   |
| [task-management](./task-management/index.md)                               | 0    | 0      | 49   | 49   |

<!-- AUTOGEN:tasks END -->
