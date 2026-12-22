# wLipSync 音素プロファイル

`profile.bin` は [mrxz/wlipsync v1.3.1](https://github.com/mrxz/wlipsync/tree/v1.3.1) の `example/profile.json` を同ライブラリの変換ツールでバイナリ化したものです。wLipSync は [hecomi/uLipSync](https://github.com/hecomi/uLipSync) に基づきます。両者のライセンスは MIT です。

- 音素: A / I / U / E / O / S
- サイズ: 713 バイト
- SHA-256: `2a60ebc18a6f981c6f4be41acc0f56d2f8fabef6f1559f554f05676a4106a546`

フロントエンドディレクトリで、取得済みの公式例プロファイルを次のコマンドで変換します。

```sh
node node_modules/wlipsync/tools/json2bin.js profile.json public/wlipsync/profile.bin
```

## MIT License

The MIT License (MIT)

Copyright (c) 2021 hecomi
Copyright (c) 2024 Noeri Huisman

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
