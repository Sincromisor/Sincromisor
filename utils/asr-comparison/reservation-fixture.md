# ブラウザー会話で試験室の予約を照合

## 目的

合成音声の依頼から、架空の試験室の予約に渡った引数を確認する。試験用MCPは曜日と予約成功を返し、引数と呼び出し時刻を試験プロセスのメモリに保持する。試験結果には会話セッションの処理段階と実際のツール呼び出しを対応付ける。

## 試験用MCPを接続

独立した試験プロジェクトと空のAgentServer保存領域を用意する。合成音声のセッションだけを接続する。AgentServerディレクトリで、試験ごとに作る32文字以上の英数字・ハイフン・下線のトークンを `SINCRO_TRIAL_MCP_TOKEN` に設定し、試験用MCPを起動する。

```sh
node probes/reservation-mcp.mjs 127.0.0.1 4312
```

コンテナのAgentServerから接続する場合は、試験用ネットワークにMCPを配置し、待受アドレスを `0.0.0.0` にする。ホストへ公開する場合はループバックに限定する。コンテナでスクリプトを実行するときは、AgentServerの依存を導入済みのディレクトリを読み取り専用でマウントして使える。

試験用の `/data/mcp.json` を所有者だけが読める権限で作成する。サーバー識別子を `probe` とし、`url` にAgentServerから接続できる試験用MCPの `/mcp`、`headers.Authorization` に `Bearer` と試験用トークンを設定する。試験用AgentServerを起動し、MCPの発見成功を確認する。設定ファイルの配置はAgentServerの手順に従う。 [MCP接続設定](../../documents/design/backend/services/agent-server.md#管理者のmcp接続)

## 予約ツールを公開して再生

AgentServerディレクトリで、試験用の管理者トークンを `SINCRO_AGENT_ADMIN_TOKEN` に設定する。ループバックのAgentServer URLと、AgentServerから接続できる試験用llama-serverの `/v1` URLを渡す。

```sh
node --import tsx probes/publish-reservation.mjs "$SINCRO_TRIAL_AGENT_ORIGIN" "$SINCRO_TRIAL_MODEL_URL"
```

公開は試験プロジェクトの初回だけ行う。既存の保存設定があればHTTP 409で終了する。試験ツールの完全名は `probe_reserve_room`。ブラウザー手順の末尾に `weekday followup` を指定し、木曜の予約が一度だけ成立し、次の応答が同じ曜日を答えるか照合する。 [音声と期待値](README.md#発話と正解)

採取側は `Authorization: Bearer <試験用トークン>` を付けて `GET /calls` を呼ぶ。返却値の `instance_id` はMCPの起動ごとに変わり、`started_wall_ms` は起動時のUTCミリ秒を示す。再生前後で同じ `instance_id` を確認し、再生前にあった `calls` の件数以降を照合する。各要素は `wall_ms`、`room`、`weekday` を持つ。複数試行を直列に行えば、試験プロセスを再起動せず同じ端点を使える。再起動や他セッションの混入で呼び出し元を特定できない場合は欠測として扱う。
