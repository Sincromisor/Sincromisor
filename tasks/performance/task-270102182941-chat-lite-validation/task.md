# 2vCPU・2GB相当でchat-liteの会話とシンクロの往復・資源消費を確認する

## 背景 / 目的

[2GB VPS向けにsincroとchatを併用する軽量構成chat-liteを提供する](../../infrastructure/task-270102182936-chat-lite-profile/task.md) の構成が、GPU なし・2vCPU・メモリ 2GB 相当の制約下で同時 1 接続の `chat` と `sincro` の双方を実用上成立させられるかを確認する。

既存の [軽量シンクロの資源消費確認](../../performance/task-270102025522-sincro-lite-validation/task.md) と同じ軽量な実測手法を用い、利用者が構成と制約を判断できる目安を文書へ残す。

## 完了条件（受け入れ条件）

- [ ] 隔離したローカル環境で `chat-lite`（`chibi-tts`・`TinyASR` 1 スレッド・ビーム幅 1・`agent-server`・保存とキャッシュなし）の全コンテナへ 2 論理 CPU・合計メモリ上限 2GB 未満・スワップ無効を適用し、外部 OpenAI 互換 API（再現可能なローカルモックまたは管理下の OpenAI 互換エンドポイント）へ接続して確認する。
- [ ] 代表的な日本語音声入力を用い、実際のブラウザー経由で `sincro` と `chat`（連続 2〜3 発話の履歴維持を含む）の両モードで、字幕・チャット本文・返却音声・テロップ・口形が成立することを確認する。
- [ ] 計測範囲（OS・ブラウザー除外の有無、外部 LLM 応答時間の扱い）を明記したうえで、全常駐 9 コンテナ（`agent-server` の単体内訳を含む）のピークメモリ、CPU 負荷、発話終了から返却音声開始までの目安、OOM・スワップ発生の有無を本タスクの `確認結果` へ記録する。
- [ ] 成立範囲・制約・未測定項目を区別して [README.md](../../../README.md) へ追記し、[LLM推論エンジンの分離と軽量チャット構成](../../../documents/design/backend/services/external-llm-and-lite-chat.md) と [ADR-270102](../../../documents/design/decisions/ADR-270102-external-llm-separation-and-lite-chat.md) のステータスを実装・確認済みへ更新する。

## 設計判断

- 開発者 1 名の趣味開発に見合う軽量検証として、VPS 実機での計測や多人数負荷試験・大規模試聴は完了条件に含めず、ローカル cgroup 制限下での代表入力 1 組の観測と未測定事項の明記で判断する（[評価タスクの完了判断](../../workflow-reference.md#調査比較評価タスクの完了判断) に準拠）。
- 外部 LLM 側のネットワーク遅延や生成速度は接続先サービスに依存するため、実測条件では「ローカル OpenAI 互換モック（応答遅延を一定にした基準測定）」を主とし、必要なら任意で実 API のスポット確認結果を条件別に併記する。
- 2GB 制限下で `agent-server` 同居により OOM や深刻なメモリ圧迫が観測された場合は、成功扱いせず原因（ヒープ上限・同時起動ピーク等）を切り分けて対策方針を記録する。

## スコープ境界

- **本タスクで扱う範囲**:
    - 2vCPU・2GB 制限下での `chat-lite` 実測（`chibi-tts` 構成）と検証用一時資源の後片付け
    - 確認結果の記録と `README.md`・`external-llm-and-lite-chat.md`・`ADR-270102` の最終同期
- **今回は行わないこと**:
    - `irodori` での 2GB `chat-lite` 保証（必要時のみ参考確認に留める）
    - VPS 実機プロバイダー別の性能比較や、Python プロセス統合の実装

## 実装方針

- [task-270102025522-sincro-lite-validation](../task-270102025522-sincro-lite-validation/task.md) の計測手順（cgroup v2 の `memory.current` と `cpu.stat` の周期合算、仮想マイクからの同一日本語音声入力、ブラウザー受信トラックの返却音声先頭計測）を再利用する。
- `chat` モード検証用に、`POST /v1/chat/completions` の SSE ストリーム（`delta.content`・`finish_reason: "stop"`・`[DONE]`）を返す軽量なローカル OpenAI 互換モックを検証時だけ起動し、認証ヘッダーの到達と 2 発話目以降の会話履歴送信もあわせて確認する。
- 測定終了後は [Docker Compose管理ルール](../../../documents/rules/docker-compose.md) に従い、検証専用のコンテナ・ネットワーク・ボリューム・一時ファイルを削除して記録する。非公開情報や実写・未加工録音は公開リポジトリへ残さない（[成果物の公開範囲](../../publication-boundary.md)）。

## テスト

リポジトリルートで文書整形・リンク検査を実行する。

```sh
node_modules/.bin/prettier --check README.md documents/design/backend/services/external-llm-and-lite-chat.md documents/design/decisions/ADR-270102-external-llm-separation-and-lite-chat.md
npm run check:links -- --check
```

## ドキュメント同期の要否

要。実測したメモリ・応答の目安と制約を [README.md](../../../README.md) へ反映し、[external-llm-and-lite-chat.md](../../../documents/design/backend/services/external-llm-and-lite-chat.md) と [ADR-270102](../../../documents/design/decisions/ADR-270102-external-llm-separation-and-lite-chat.md) の状態を実装済み・確認済みへ更新する。
