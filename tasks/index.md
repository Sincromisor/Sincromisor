# タスク索引

全カテゴリを横断する進行中タスクとカテゴリ別件数を示す。運用手順は [タスク管理](README.md) を参照する。

<!-- AUTOGEN:tasks START — scripts/tasks/genIndex.mjs が再生成します。手で編集しないでください -->

## 進行中タスク（open 9 件 / blocked 3 件）

### open（未完） — 9 件

| カテゴリ                              | タスク                                                                                                                                                      | タイトル                                                                     | 依存状況                                                                                                                                 |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| [backend](./backend/index.md)         | [task-261214021435-analyzer-real-dialogue-quality](./backend/task-261214021435-analyzer-real-dialogue-quality/task.md)                                      | 実会話分布と標準前処理対照を含む品質・聴取比較をやり直す                     | 解決済み（着手可）                                                                                                                       |
| [backend](./backend/index.md)         | [task-261214021440-analyzer-adoption-reassessment](./backend/task-261214021440-analyzer-adoption-reassessment/task.md)                                      | システム全体の品質とコストに基づき日本語解析とMecariの採用方針を再判断する   | `task-261214021435-analyzer-real-dialogue-quality` (open)                                                                                |
| [backend](./backend/index.md)         | [task-261228012008-family-memory-admin-proxy-and-role-auth](./backend/task-261228012008-family-memory-admin-proxy-and-role-auth/task.md)                    | sincro-rtcの家族記憶管理プロキシとagent-serverのロール認可連携を実装する     | `task-261228012007-sincro-rtc-passkey-auth-http-api` (open)                                                                              |
| [backend](./backend/index.md)         | [task-261228012008-pipeline-authenticated-speaker-role-propagation](./backend/task-261228012008-pipeline-authenticated-speaker-role-propagation/task.md)    | 音声パイプラインに認証済み話者IDとロールの伝播契約を実装する                 | `task-261228012008-sincro-rtc-signaling-auth-and-session-ownership` (open)                                                               |
| [frontend](./frontend/index.md)       | [task-261228012008-frontend-admin-console-users-and-family-memory](./frontend/task-261228012008-frontend-admin-console-users-and-family-memory/task.md)     | フロントエンドに管理者コンソールとメンバー・家族記憶メンテナンスUIを実装する | `task-261228012008-family-memory-admin-proxy-and-role-auth` (open), `task-261228012008-frontend-passkey-auth-page-and-talk-guard` (open) |
| [frontend](./frontend/index.md)       | [task-261228012008-frontend-passkey-auth-page-and-talk-guard](./frontend/task-261228012008-frontend-passkey-auth-page-and-talk-guard/task.md)               | フロントエンドにPasskey認証ページと会話画面の認証連携を実装する              | `task-261228012008-sincro-rtc-signaling-auth-and-session-ownership` (open)                                                               |
| [performance](./performance/index.md) | [task-261227193715-barge-in-preemptive-real-env-validation](./performance/task-261227193715-barge-in-preemptive-real-env-validation/task.md)                | 実機環境でBarge-in誤発火頻度と投機的LLM生成の遅延・負荷を実測検証する        | 解決済み（着手可）                                                                                                                       |
| [sincro-rtc](./sincro-rtc/index.md)   | [task-261228012007-sincro-rtc-passkey-auth-http-api](./sincro-rtc/task-261228012007-sincro-rtc-passkey-auth-http-api/task.md)                               | sincro-rtcにWebAuthn認証・セッション・ユーザー管理HTTP APIを実装する         | 解決済み（着手可）                                                                                                                       |
| [sincro-rtc](./sincro-rtc/index.md)   | [task-261228012008-sincro-rtc-signaling-auth-and-session-ownership](./sincro-rtc/task-261228012008-sincro-rtc-signaling-auth-and-session-ownership/task.md) | RTCシグナリング認可とセッション所有者検証を実装する                          | `task-261228012007-sincro-rtc-passkey-auth-http-api` (open)                                                                              |

### blocked（停止中） — 3 件

| カテゴリ                                                      | タスク                                                                                                                                                                 | タイトル                                              | 停止理由・依存                                               |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------ |
| [character-sincro-motion](./character-sincro-motion/index.md) | [task-260712171317-capture-m1-macbook-air-motion-validation-suite](./character-sincro-motion/task-260712171317-capture-m1-macbook-air-motion-validation-suite/task.md) | M1 MacBook Airでジェスチャーの基準値を取得            | M1 MacBook Air実機の内蔵カメラによる120秒収録環境待ち        |
| [performance](./performance/index.md)                         | [task-261101110037-dialogue-endpoint-evaluation](./performance/task-261101110037-dialogue-endpoint-evaluation/task.md)                                                 | MediaPipeの入力窓と対話の発話終端の評価基準を確定する | サンプル位置を事前注釈した利用許可済み日本語実音声の準備待ち |
| [performance](./performance/index.md)                         | [task-261107202017-smart-turn-quality](./performance/task-261107202017-smart-turn-quality/task.md)                                                                     | 発話終端の実音声比較と採用基準を整備する              | 利用許可済みの日本語実音声録音と事前注釈の準備待ち           |

## カテゴリ別集計（全 26 カテゴリ / 全 982 件）

| カテゴリ                                                                    | 未完 | 停止中 | 完了 | 合計 |
| --------------------------------------------------------------------------- | ---- | ------ | ---- | ---- |
| [backend](./backend/index.md)                                               | 4    | 0      | 79   | 83   |
| [bug](./bug/index.md)                                                       | 0    | 0      | 7    | 7    |
| [character-sincro-motion](./character-sincro-motion/index.md)               | 0    | 1      | 140  | 142  |
| [dependency-security](./dependency-security/index.md)                       | 0    | 0      | 13   | 13   |
| [design-documents](./design-documents/index.md)                             | 0    | 0      | 10   | 10   |
| [docs](./docs/index.md)                                                     | 0    | 0      | 10   | 10   |
| [documentation](./documentation/index.md)                                   | 0    | 0      | 52   | 52   |
| [failure-diagnostics](./failure-diagnostics/index.md)                       | 0    | 0      | 32   | 32   |
| [frontend](./frontend/index.md)                                             | 2    | 0      | 142  | 145  |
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
| [sincro-rtc](./sincro-rtc/index.md)                                         | 2    | 0      | 79   | 87   |
| [task-management](./task-management/index.md)                               | 0    | 0      | 49   | 49   |

<!-- AUTOGEN:tasks END -->
