# レビュー: task-261122001914-processor-pong-watch

## 判定

APPROVED

## 理由・申し送り

- 合成待ちに伴う受信の停止とPongの遅延は既存のWebSocket試験で確認できる。接続の受信処理は下流への結果配送中にも止まるため、未完了合成件数だけで受信可否を推定すると境界を取りこぼす。
- 正常な配送停止がPong期限を越える場合と、受信可能なままPongが返らない場合を短い期限の試験で区別できる。タイムアウト通知から再接続処理に渡る既存の終端経路と、接続終了時の監視回収も確認する。

## 自律補完

- `AUTO_FIX`。Goの文章処理接続が実際にフレームを読める時間だけを応答待ちとして扱う。受信を再開した後には、その監視周期に対応するPongを判定する。Python側は再生待ちを識別できないため、同じ誤切断を避ける現行設定を用いる。
- 同期先は [TextProcessor設計](../../../documents/design/backend/services/text-processor.md#再生待ち中の接続維持)と [WebSocket契約](../../../documents/design/contracts/audio-pipeline-websocket.md)。メッセージ形式や他の音声サービスの監視方式に手を広げる根拠はない。
