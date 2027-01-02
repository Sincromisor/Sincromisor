# sincromisor-configの分散参加フロー（親出力・子参加・共通設定同期）を実装する

## 背景 / 目的

分散構成の親ノードだけでなく、子ノードも同様に `sincromisor-config` を使って親クラスターへ参加し、各ノードが提供する機能（`rtc`・`recognizer`・`synthesizer`・`extractor`・`processor`・`backend`・`chat`・`translate`・`analyzer`・`s3`・`logs`・`frontend`）をそれぞれ選択できるようにする。

親ノードがクラスター共通設定と共有シークレットの正本を持ち、子ノードが参加用バンドル（または手入力）から共通設定を引き継いで自分の担当機能だけを設定するワークフローを実装する。

## 完了条件（受け入れ条件）

- [x] 親ノード（`mode: primary`）で実行する `join-info` コマンドを実装し、クラスター共通設定（`consul_server_host`・`recognizer_layout`・`llm_engine`・`synthesizer_engine`・`chat_backend`・`recognizer_storage`・`synthesizer_cache_policy`・必要時の `auth_agent_server_url` / S3 配置先等）および共有シークレットをまとめた参加バンドル（1 行トークンまたは `--out <file>` のファイル形式）を出力できる。シークレットを別経路で配布する運用向けに `--without-secrets` に対応する。
- [x] 子ノードで実行する `join` コマンドを実装し、参加バンドル（ファイル・標準入力・対話貼付）または手入力から親クラスター情報を取り込んだうえで、子ノード固有の最小項目だけを対話設定できる。
    - ノード識別名（`SINCRO_LOG_HOST`、既定はホスト名）
    - このノードの管理 IPv4（NIC 候補から自動検出・選択）
    - このノードで提供する機能（複数選択。特に `recognizer` と `synthesizer` を別々の子ノードへ分けて選択可能）
    - 担当機能に応じた最小追加項目のみ質問（例: `rtc` 選択時のみ別端末向け `SINCRO_PION_PUBLIC_IPV4` / UDP ポート / `management.yml`、外部 LLM を使う `chat` 選択時のみ接続先等）
- [x] 子ノードの生成時に `compose/distributed.yml`・`compose/distributed-member.yml`（および別ホスト S3 参照時のオーバーレイ）と担当サービスの `SINCRO_*_PUBLIC_BIND_HOST/PORT`（CPU 認識器 8006 等を含む）が正しく展開され、`env/secrets.env` が `0600` で生成される。
- [x] 親ノードでクラスター共通設定を変更した後に子ノードへ追従反映する `sync`（または `join --update`）を実装し、子ノード固有の `node.name`・`node.manage_ip`・`node.capabilities`・`node.access` を壊さずに `cluster` 設定と共有シークレットだけを更新し、差分と再作成コマンドを案内できる。
- [x] 親ノード 1 台＋複数子ノード（例: `primary(logs+s3+chat)`、`member(rtc)`、`member(recognizer)`、`member(synthesizer)`、`member(translate)`）の参加・生成・同期を自動テストで検証し、全ノードの出力が `docker compose config --quiet` を通過し共通項目が一致することを確認する。

## 設計判断

- 新たな管理用 HTTP デーモンや追加ポートを開かず、親ノードが出力する参加バンドル（`join-info`）を子ノードへ渡す方式とすることで、既存の管理ネットワーク境界（Consul HTTP 8500 のループバック限定等）を維持する。
- 参加バンドルにシークレットが含まれる場合は、履歴やログへ不用意に残らないよう画面出力時に注意喚起し、ファイル出力時のパーミッションを `0600` とする。
- `join` 実行時に親ノードの Consul ポート（`8301/tcp`）への疎通を任意で事前確認できるようにし、ネットワーク設定ミスを早い段階で検知する。

## スコープ境界

- **本タスクで扱う範囲**:
    - `sincromisor-config/internal/model/`（参加バンドルのシリアライズ・検証）
    - `sincromisor-config/internal/wizard/`（子ノード参加フロー・機能別質問分岐）
    - `cmd/sincromisor-config/` への `join-info` / `join` / `sync` コマンド追加
    - 複数ノード構成の統合テスト（`docker compose config` 検証含む）
- **今回は行わないこと**:
    - SSH 経由でのリモート自動デプロイ・自動実行
    - 配布ラッパーやリリース統合（後続タスクで実施）

## テスト

`sincromisor-config/` で以下を実行する。

```sh
cd sincromisor-config && go test ./... && go vet ./...
```

リポジトリルートで以下を実行する。

```sh
npm run check:structure
npm run test:infra:compose
```

## ドキュメント同期の要否

不要（利用者向けガイド・設計文書の更新はリリース統合タスクでまとめて実施する）。

## 確認結果

親と子5構成の生成・同期・Compose 解決、手入力、秘密値を含めない同期、鍵の更新を確認した。Go テスト・vet・構造検査と Compose テスト39件が通過した。共有アクセスキー不足と既存設定の差異を拒否する修正後、独立再評価に合格した。実ホスト間での参加は未実施。
