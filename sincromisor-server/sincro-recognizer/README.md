# 音声認識の共通処理

NeMoとCPU認識器が共有する、差分入力の累積・接続管理・推論枠・確定時辞書補正・録音保存。モデル本体とGPU依存を持たない。

接続が `RecognitionSession` を所有し、共有の `RecognizerExecution` が推論を直列化する。切断時は実行を回収してから接続状態を閉じる。`RecognitionStorage` が受理した録音は接続の終了と独立して保存を完了する。詳細は[認識サービス設計](../../documents/design/backend/services/speech-recognizer.md)を参照する。

## 単体テスト

リポジトリルートから次を実行する。認識モデルやGPUは不要である。

```sh
uv run --group dev --group sincro-recognizer pytest sincromisor-server/sincro-recognizer/tests
```
