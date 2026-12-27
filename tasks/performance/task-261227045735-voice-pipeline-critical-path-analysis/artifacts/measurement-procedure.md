# 音声応答遅延の計測手順

## 目的

中央ログから発話終了後の処理をターン単位で追跡し、同時録音による端末での体感遅延と突合する。

## 原本の保存

リポジトリルートで保存先を準備する。除外確認に失敗した場合は保存先を見直す。

```sh
private_dir=work/private-artifacts/task-261227045735-voice-pipeline-critical-path-analysis
tools_dir=tasks/performance/task-261227045735-voice-pipeline-critical-path-analysis/artifacts
git check-ignore "$private_dir/input.jsonl" "$private_dir/stereo.wav"
umask 077
mkdir -p "$private_dir"
chmod 700 "$private_dir"
```

原本、識別子を含む集計結果、録音、発話対応表はこの非公開領域に保存する。公開成果物は公開可能と確認した集計値と再現手順に限定する。[成果物の公開範囲](../../../publication-boundary.md)に従い、実音声、個人情報、接続情報を公開側に残さない。

## 中央ログの取得

権限のある VictoriaLogs の接続先を実行環境で `VICTORIALOGS_URL` に設定する。計測開始前から最後の合成完了までを含め、モデル復帰の照合用に開始前のログも10秒以上確保する。次は直近1時間の対象イベントを取得する例である。計測期間に合わせて時間条件を調整する。

```sh
curl --fail --silent --show-error "$VICTORIALOGS_URL/select/logsql/query" \
  --data-urlencode 'query=_time:1h (event:in("speech_endpoint","turn_inference","recognition_execution","recognizer_model_offload","conversation_processing","agent_stream","synthesis_received","synthesis_operation","synthesis_delivery","synthesis_processing","outbound_first_audio_sent") OR stage:in("recognition_request_sent","recognizer_result_received","processor_request_sent","processor_result_received","synthesizer_result_received"))' \
  --output "$private_dir/input.jsonl"
python3 "$tools_dir/analyze_turn_timeline.py" "$private_dir/input.jsonl" \
  --output "$private_dir/timeline.json"
```

必要に応じて `--session-id` を指定する。共有モデル復帰にはセッション ID がないため、エクスポート時にはセッションで絞り込まず、集計時に指定する。入力順は問わない。

集計は発話終端から初回 RTP までの時計時刻差に無音時間を加える。主要段階または必要な時刻・無音時間が欠けたターンは分布から除外し、欠損内訳を確認する。P50/P95 は各ターンの E2E 標本から線形補間で求める。GPU 復帰は時間による推定照合であり、複数セッションに同じ復帰が対応し得る。待機時間との重複を考慮する。

## 同時録音

- 同じ録音装置・サンプルクロックで左にマイク信号、右にスピーカー出力信号を入力する。左右の混入やクリッピングがないことを試録音で確認する。
- 48kHz、16-bit PCM、ステレオ WAV で保存する。応答間に十分な無音を設け、短文・中文・休止を含む発話を計測する。
- 10ms ごとの RMS から区間を検出する。既定の入力休止結合は1200ms、出力休止結合は1500ms、閾値は -40dBFS である。波形と照合して必要に応じて調整する。
- マイク発話終了のサンプル番号を E、応答開始を R、サンプルレートを F とすると、体感遅延は `(R - E) / F * 1000` ms となる。発話中の応答は負の遅延と途中確定フラグで記録する。

長い休止を含む発話では、波形から確認した終了サンプルを対応表に記録する。対応表は次の形式の JSON 配列で、サンプル番号は録音冒頭を0とした整数である。以下は合成例であり、実際の値は録音に合わせる。

```json
[
    {
        "speech_start_sample": 4800,
        "speech_end_sample": 57600,
        "session_id": "sample",
        "speech_id": "1"
    }
]
```

開始サンプルと識別子は省略できる。識別子を用いる場合は両方を指定する。識別子がない場合は録音とログの時系列順に照合するため、同じ計測対象・順序・件数か確認する。

```sh
python3 "$tools_dir/measure_audio_latency.py" "$private_dir/stereo.wav" \
  --manifest "$private_dir/turn_manifest.json" \
  --timeline-json "$private_dir/timeline.json" \
  --output "$private_dir/audio-latency.json"
sha256sum "$private_dir/input.jsonl" "$private_dir/stereo.wav" > "$private_dir/SHA256SUMS"
```

対応表が不要なら `--manifest` を省略する。両ツールとも `--format markdown` で Markdown の結果を取得できる。

`playback_overhead_ms` は同時録音による体感遅延とサーバー E2E の差であり、伝送、ジッターバッファ、再生出力などを含む。負値は警告し、-50ms 未満または2000ms 超の場合は時計・単位・ターン対応の異常候補として波形と原本を確認する。双方のターンが対応し、欠損がないことを確認してから比較する。
