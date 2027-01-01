# シンクロの読み上げを辞書不要の句読点単位で分ける

## 背景と目的

[PokeText](../../../sincromisor-server/text-processor/src/text_processor/PokeText/PokeText.py)はSudachiの大辞書を使い、短い文節でも合成を繰り返す。シンクロに辞書不要の選択肢を加える。

## 完了条件

- [x] `SINCRO_PROCESSOR_SEGMENTATION=punctuation|sudachi` を追加する。既定の `sudachi` は現行動作。`punctuation` は句読点を優先し、句読点がない長文も調整可能な文字数上限で分ける。本文を落とさず記号だけの合成を避ける。
- [x] 軽量方式ではクラス定義時を含めSudachi辞書をロードしない。確定入力の増分順、最終履歴、取消と `chat` の既存経路を保つ。

## 変更範囲

[シンクロ用ワーカー](../../../sincromisor-server/text-processor/src/text_processor/TextProcessor/PokeTextProcessorWorker.py)と生成・設定箇所、`examples/env/advanced.env`、`compose/text-processor.yml`、[文章処理設計](../../../documents/design/backend/services/text-processor.md)を同期する。TTS内部の分割は対象外。

## 確認方法

通常文・句読点なしの長文・空入力について増分と最終本文を照合し、軽量方式で辞書初期化が呼ばれないことと現行方式の回帰を確認する。

## 確認結果

句読点・長文・空入力・記号を含む5例と既存経路を含む156テスト、Ruff、本番コードの型検査、構造検査、Composeの設定展開を確認した。既存テストのWebSocket代役などの型エラーは変更前から残る。
