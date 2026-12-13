// Python常駐ランタイム（MecariRuntime）とC++ワーカー間の行単位プロトコルを定義する。
//
// 契約（変更時は sincromisor-server/japanese-analyzer/src/japanese_analyzer/mecari/runtime.py
// および models.py と同時に確認すること）:
// - 起動通知(stdout):
//   成功: {"event":"ready","model_identifier":"MJLL","pron_type":"prons"}
//   失敗: {"event":"error","code":"model_load_failed","message":"..."}
// - 要求フレーム(stdin): "<request_id>\t<base64_utf8_text>\n" または "quit\n"
// - 応答フレーム(stdout): 1要求につき1行のJSON（改行終端・即時flush）。
//   エラー応答には入力本文や発音を含めない。

#ifndef SINCROMISOR_MECARI_WORKER_WORKER_PROTOCOL_H_
#define SINCROMISOR_MECARI_WORKER_WORKER_PROTOCOL_H_

#include <cstdint>
#include <string>

#include "absl/strings/string_view.h"
#include "sincromisor_worker/mecari_analyzer.h"

namespace sincromisor::mecari_worker {

// プロトコル契約上の固定語彙。Python側の許可リスト(_KNOWN_ERROR_CODES等)と一致させる。
inline constexpr absl::string_view kQuitCommand = "quit";
inline constexpr absl::string_view kModelIdentifier = "MJLL";
inline constexpr absl::string_view kPronTypeProns = "prons";

inline constexpr absl::string_view kErrorModelLoadFailed = "model_load_failed";
inline constexpr absl::string_view kErrorInvalidProtocol = "invalid_protocol";
inline constexpr absl::string_view kErrorInvalidInput = "invalid_input";
inline constexpr absl::string_view kErrorAnalysisFailed = "analysis_failed";

// 1行のstdin入力を解釈した分類。
enum class FrameKind : uint8_t {
  kEmpty,
  kQuit,
  kRequest,
  kError,
};

// stdinの1行を解析した構造化結果。
struct ParsedFrame {
  FrameKind kind = FrameKind::kEmpty;
  int64_t request_id = 0;
  std::string decoded_text;
  absl::string_view error_code;
  absl::string_view error_message;
};

// stdinから受け取った1行（末尾CR除去前後いずれも可）を解析し、要求またはエラーへ分類する。
ParsedFrame ParseRequestFrame(absl::string_view raw_line);

// 起動完了ハンドシェイクJSON行（末尾改行なし）を返す。
std::string SerializeStartupReady();

// 起動失敗ハンドシェイクJSON行（末尾改行なし）を返す。
std::string SerializeStartupError(absl::string_view message);

// 要求単位の失敗応答JSON行（末尾改行なし）を返す。
std::string SerializeErrorResponse(int64_t request_id, absl::string_view code,
                                   absl::string_view message);

// 解析成功結果 AnalysisOutput を1行のJSON応答（末尾改行なし）へ直列化する。
std::string SerializeAnalysisResponse(int64_t request_id,
                                      const AnalysisOutput& output);

}  // namespace sincromisor::mecari_worker

#endif  // SINCROMISOR_MECARI_WORKER_WORKER_PROTOCOL_H_
