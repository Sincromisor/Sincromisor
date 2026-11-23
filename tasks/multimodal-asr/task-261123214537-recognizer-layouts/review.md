# レビュー: task-261123214537-recognizer-layouts

## 判定

APPROVED

## 理由・申し送り

- `compose/speech-recognizer.yml` の NeMo プロファイル、`bandog.sh` の固定監視対象、`client/recognizer.go` の固定探索名は記述どおりである。前段の配置値を使い、標準配置の三構成で起動と探索を照合できる。

## 自律補完

- `AUTO_FIX` として、CPU 認識器の死活確認と、Go が実際に解決したアドレス・WebSocket パスを一往復の試験で照合する。分散用の配布設定に影響する場合は設定例にも反映し、影響箇所の構成解決を確認する。
