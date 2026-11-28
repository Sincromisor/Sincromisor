# 既存のGPU認識サービスでParakeetを選択できるようにする

## 目的

既存の `speech-recognizer` で、管理者が `SINCRO_RECOGNIZER_MODEL=parakeet` を選ぶとDeNA版が起動するようにする。現在はこの値を[Dockerfile](../../../Docker/speech-recognizer-nemo/Dockerfile)が `nemo` に限定し、[起動処理](../../../sincromisor-server/speech-recognizer-nemo/SpeechRecognizerNemoProcess.py)がReazonSpeechワーカーを直接生成している。

## 変更範囲と完了条件

- [x] [設定例](../../../examples/compose.env)、[Compose](../../../compose/speech-recognizer.yml)、Dockerfile、Python起動引数とワーカー生成でモデルの選択をそろえる。配布既定を `nemo` とし、`parakeet` のときだけ[固定重みの解決処理](../task-261129024020-parakeet-model-cache/task.md)と[TDTワーカー](../task-261129024021-parakeet-worker/task.md)を使う。誤った選択値や読込失敗を起動エラーにする。
- [x] ParakeetとReazonSpeech専用の文脈バイアスまたはN-best再ランキングを同時に有効にした場合、対応しない設定名を示して起動を拒否する。通常の辞書補正はワーカーに渡す。
- [x] Goの既存接続先、Consul名 `SpeechRecognizer`、状態確認、WebSocket、共通実行器と保存経路を利用する。モデル切替はGPU認識サービス内で完結させる。[サービス設計](../../../documents/design/backend/services/speech-recognizer.md)、[Compose設計](../../../documents/design/infrastructure/compose.md)と利用者向けの選択・戻し方を同期する。

## 確認方法

配布設定例で既定と明示選択のCompose構成・起動引数を確認する。試験用のParakeet構成で状態確認とConsulの正常登録を確認し、既存のGoクライアントから差分PCMを送り、暫定・確定の応答を照合する。既定ワーカー選択と未対応設定の拒否は対象テストで確かめる。ブラウザーでの品質確認は[実会話の検証](../task-261129024021-parakeet-dialogue/task.md)へ渡す。

## 確認結果

配布例のCompose展開で両モデルのビルド引数とコンテナ環境を照合した。起動引数の既定からReazonSpeechワーカーを選ぶ経路、不正なモデル名、Parakeetと文脈バイアス・N-bestの各組合せを対象試験4件で確認した。

固定重みを使うParakeetサービスを起動し、状態APIの応答とConsulの正常登録を確認した。既存のGo認識クライアントで2.25秒の合成質問を差分送信し、通番8,000の暫定と36,011の確定を受信した。会話・発話・通番・確定区分が一致し、両応答の本文スコアは欠測だった。
