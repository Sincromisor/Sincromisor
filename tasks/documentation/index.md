# documentation タスク一覧

日本語推敲は、`documents/rules`と`documents/design`の現在有効な46文書を対象に、yomiyasuを使う33件のタスクに分けた。採用済みの設計判断、継続中の取り組み計画、現行テンプレートと文書運用ガイドも含む。`archive/`と旧`template.md`、対象ディレクトリ外の文書は除く。各タスクは最大約2万文字を担当し、同じ文書の分割タスクは依存順に実行する。

<!-- AUTOGEN:tasks START — scripts/tasks/genIndex.mjs が再生成します。手で編集しないでください -->

## タスク一覧（自動生成 / 全 49 件）

### done（完了） — 49 件

| タスク                                                                                                                               | タイトル                                                            | 判定    | 依存                                     |
| ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------- | ------- | ---------------------------------------- |
| [task-260905105729-japanese-document-readability](./task-260905105729-japanese-document-readability/task.md)                         | 実装エージェントの参照文書に残る不要な英語表記を日本語へ修正        | ✅ PASS | —                                        |
| [task-261001221346-readme-japanese](./task-261001221346-readme-japanese/task.md)                                                     | READMEの日本語を自然な表現に整える                                  | ✅ PASS | —                                        |
| [task-261001222158-yomiyasu-02-overview](./task-261001222158-yomiyasu-02-overview/task.md)                                           | 文書の日本語表現を整える（Sincromisor 全体構成ほか）                | ✅ PASS | —                                        |
| [task-261001222201-yomiyasu-22-agent-server](./task-261001222201-yomiyasu-22-agent-server/task.md)                                   | 文書の日本語表現を整える（バックエンド: AgentServerほか）           | ✅ PASS | —                                        |
| [task-261001222202-yomiyasu-23-text-processor](./task-261001222202-yomiyasu-23-text-processor/task.md)                               | 文書の日本語表現を整える（バックエンドサービス: TextProcessorほか） | ✅ PASS | —                                        |
| [task-261001222202-yomiyasu-24-audio-pipeline-websocket](./task-261001222202-yomiyasu-24-audio-pipeline-websocket/task.md)           | 文書の日本語表現を整える（音声パイプラインのWebSocket契約）         | ✅ PASS | —                                        |
| [task-261001222202-yomiyasu-25-frontend-rtc](./task-261001222202-yomiyasu-25-frontend-rtc/task.md)                                   | 文書の日本語表現を整える（フロントエンドのRTC契約ほか）             | ✅ PASS | —                                        |
| [task-261001222202-yomiyasu-26-adr-260222-react-migration](./task-261001222202-yomiyasu-26-adr-260222-react-migration/task.md)       | 文書の日本語表現を整える（ADR-260222 React移行ほか）                | ✅ PASS | —                                        |
| [task-261001222202-yomiyasu-27-adr-260726-pion-codec-poc](./task-261001222202-yomiyasu-27-adr-260726-pion-codec-poc/task.md)         | 文書の日本語表現を整える（ADR-260726 Pion コーデック PoC）          | ✅ PASS | —                                        |
| [task-261001222203-yomiyasu-28-documentation-guide](./task-261001222203-yomiyasu-28-documentation-guide/task.md)                     | 文書の日本語表現を整える（設計ドキュメント運用ガイド）              | ✅ PASS | —                                        |
| [task-261001222203-yomiyasu-29-app-shell](./task-261001222203-yomiyasu-29-app-shell/task.md)                                         | 文書の日本語表現を整える（フロントエンドの共通枠組み）              | ✅ PASS | —                                        |
| [task-261001222203-yomiyasu-30-vad](./task-261001222203-yomiyasu-30-vad/task.md)                                                     | 文書の日本語表現を整える（フロントエンド VAD）                      | ✅ PASS | —                                        |
| [task-261001222203-yomiyasu-31-motion](./task-261001222203-yomiyasu-31-motion/task.md)                                               | 文書の日本語表現を整える（フロントエンドのキャラクター動作・第1部） | ✅ PASS | —                                        |
| [task-261001222203-yomiyasu-32-motion](./task-261001222203-yomiyasu-32-motion/task.md)                                               | 文書の日本語表現を整える（フロントエンドのキャラクター動作・第2部） | ✅ PASS | `task-261001222203-yomiyasu-31-motion`   |
| [task-261001222204-yomiyasu-33-motion](./task-261001222204-yomiyasu-33-motion/task.md)                                               | 文書の日本語表現を整える（フロントエンドのキャラクター動作・第3部） | ✅ PASS | `task-261001222203-yomiyasu-32-motion`   |
| [task-261001222204-yomiyasu-34-motion](./task-261001222204-yomiyasu-34-motion/task.md)                                               | 文書の日本語表現を整える（フロントエンドのキャラクター動作・第4部） | ✅ PASS | `task-261001222204-yomiyasu-33-motion`   |
| [task-261001222204-yomiyasu-36-overview](./task-261001222204-yomiyasu-36-overview/task.md)                                           | 文書の日本語表現を整える（フロントエンドのキャラクター概要）        | ✅ PASS | —                                        |
| [task-261001222204-yomiyasu-37-tracking](./task-261001222204-yomiyasu-37-tracking/task.md)                                           | 文書の日本語表現を整える（フロントエンドのキャラクター追跡・第1部） | ✅ PASS | —                                        |
| [task-261001222204-yomiyasu-38-tracking](./task-261001222204-yomiyasu-38-tracking/task.md)                                           | 文書の日本語表現を整える（フロントエンドのキャラクター追跡・第2部） | ✅ PASS | `task-261001222204-yomiyasu-37-tracking` |
| [task-261001222205-yomiyasu-39-tracking](./task-261001222205-yomiyasu-39-tracking/task.md)                                           | 文書の日本語表現を整える（フロントエンドのキャラクター追跡・第3部） | ✅ PASS | `task-261001222204-yomiyasu-38-tracking` |
| [task-261001222205-yomiyasu-40-pages](./task-261001222205-yomiyasu-40-pages/task.md)                                                 | 文書の日本語表現を整える（フロントエンドのページ構成）              | ✅ PASS | —                                        |
| [task-261001222205-yomiyasu-41-readme](./task-261001222205-yomiyasu-41-readme/task.md)                                               | 文書の日本語表現を整える（設定・診断画面の案内ほか）                | ✅ PASS | —                                        |
| [task-261001222205-yomiyasu-42-debug-items](./task-261001222205-yomiyasu-42-debug-items/task.md)                                     | 文書の日本語表現を整える（デバッグUIの項目一覧）                    | ✅ PASS | —                                        |
| [task-261001222206-yomiyasu-43-settings-design](./task-261001222206-yomiyasu-43-settings-design/task.md)                             | 文書の日本語表現を整える（設定UIの設計）                            | ✅ PASS | —                                        |
| [task-261001222206-yomiyasu-44-settings-items](./task-261001222206-yomiyasu-44-settings-items/task.md)                               | 文書の日本語表現を整える（設定UIの項目一覧）                        | ✅ PASS | —                                        |
| [task-261001222206-yomiyasu-45-index](./task-261001222206-yomiyasu-45-index/task.md)                                                 | 文書の日本語表現を整える（設計ドキュメント）                        | ✅ PASS | —                                        |
| [task-261001222206-yomiyasu-46-compose](./task-261001222206-yomiyasu-46-compose/task.md)                                             | 文書の日本語表現を整える（インフラ: Docker Composeほか）            | ✅ PASS | —                                        |
| [task-261001222206-yomiyasu-47-logging](./task-261001222206-yomiyasu-47-logging/task.md)                                             | 文書の日本語表現を整える（インフラ: ログの保存と検索）              | ✅ PASS | —                                        |
| [task-261001222207-yomiyasu-48-storage](./task-261001222207-yomiyasu-48-storage/task.md)                                             | 文書の日本語表現を整える（インフラ: 保存領域）                      | ✅ PASS | —                                        |
| [task-261001222207-yomiyasu-49-proper-noun-biasing](./task-261001222207-yomiyasu-49-proper-noun-biasing/task.md)                     | 文書の日本語表現を整える（固有名詞認識の補強計画ほか）              | ✅ PASS | —                                        |
| [task-261001222207-yomiyasu-51-contract-spec](./task-261001222207-yomiyasu-51-contract-spec/task.md)                                 | 文書の日本語表現を整える（<契約名>ほか）                            | ✅ PASS | —                                        |
| [task-261001222210-yomiyasu-35-motion](./task-261001222210-yomiyasu-35-motion/task.md)                                               | 文書の日本語表現を整える（フロントエンドのキャラクター動作・第5部） | ✅ PASS | `task-261001222204-yomiyasu-34-motion`   |
| [task-261001222215-yomiyasu-89-code-structure](./task-261001222215-yomiyasu-89-code-structure/task.md)                               | 文書の日本語表現を整える（コード構造ルールほか）                    | ✅ PASS | —                                        |
| [task-261001222215-yomiyasu-90-coding-md](./task-261001222215-yomiyasu-90-coding-md/task.md)                                         | 文書の日本語表現を整える（コーディング規約(Markdown)ほか）          | ✅ PASS | —                                        |
| [task-261001222215-yomiyasu-91-coding-ts](./task-261001222215-yomiyasu-91-coding-ts/task.md)                                         | 文書の日本語表現を整える（コーディング規約(TypeScript)ほか）        | ✅ PASS | —                                        |
| [task-261009014405-fix-existing-markdown-format](./task-261009014405-fix-existing-markdown-format/task.md)                           | 既存15文書のMarkdown整形不一致を解消する                            | ✅ PASS | —                                        |
| [task-261017073951-refresh-current-documents](./task-261017073951-refresh-current-documents/task.md)                                 | documents配下の資料を現行実装と照合して更新する                     | ✅ PASS | —                                        |
| [task-261025052500-logging-user-guide](./task-261025052500-logging-user-guide/task.md)                                               | ログの準備・検索・記録設定を利用者向けガイドにまとめる              | ✅ PASS | —                                        |
| [task-261025052500-mastra-studio-user-guide](./task-261025052500-mastra-studio-user-guide/task.md)                                   | Mastra Studioのサインインと会話設定の操作ガイドを作成する           | ✅ PASS | —                                        |
| [task-261025052500-proper-noun-dictionary-user-guide](./task-261025052500-proper-noun-dictionary-user-guide/task.md)                 | 音声認識の固有名詞辞書の追加ガイドを作成する                        | ✅ PASS | —                                        |
| [task-261025052501-network-deployment-user-guide](./task-261025052501-network-deployment-user-guide/task.md)                         | 別端末からの利用と分散配置の案内をガイドにまとめる                  | ✅ PASS | —                                        |
| [task-261103204742-public-documentation-boundaries](./task-261103204742-public-documentation-boundaries/task.md)                     | 公開文書の対象読者と記録範囲を整理する                              | ✅ PASS | —                                        |
| [task-261121233913-first-conversation-navigation](./task-261121233913-first-conversation-navigation/task.md)                         | 初回の会話開始手順を現在の画面表示に合わせる                        | ✅ PASS | —                                        |
| [task-261122183846-python-package-entry-guides](./task-261122183846-python-package-entry-guides/task.md)                             | Pythonサービスと共通設定のREADMEに開発入口を追加する                | ✅ PASS | —                                        |
| [task-261209011749-scene-art-workflow](./task-261209011749-scene-art-workflow/task.md)                                               | 背景の構図選びと採光素材の作り方を補足する                          | ✅ PASS | —                                        |
| [task-261212234632-vrm-rendering-research](./task-261212234632-vrm-rendering-research/task.md)                                       | 3D描画基盤の刷新案と同梱VRMの比較結果を調査報告にまとめる           | ✅ PASS | —                                        |
| [task-261212235827-looking-glass-rendering-compatibility](./task-261212235827-looking-glass-rendering-compatibility/task.md)         | Looking GlassとWebGPUの併用条件とXRの迂回策を調査報告に追記する     | ✅ PASS | —                                        |
| [task-261215023018-clarify-journal-scope](./task-261215023018-clarify-journal-scope/task.md)                                         | ホストのjournal設定を導入手順から外し、ログ収集の範囲を明確にする   | ✅ PASS | —                                        |
| [task-261227033744-cleanup-stale-entry-docs-and-instructions](./task-261227033744-cleanup-stale-entry-docs-and-instructions/task.md) | 陳腐化した入口文書と孤立メモを整理する                              | ✅ PASS | —                                        |

<!-- AUTOGEN:tasks END -->
