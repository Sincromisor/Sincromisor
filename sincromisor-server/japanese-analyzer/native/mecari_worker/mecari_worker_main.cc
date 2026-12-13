// Mecari常駐ワーカーのプロセス入口。
//
// 処理全体の流れ（見取り図）:
// 1. CLI引数から単一の --model 指定を厳密に解析する（ParseWorkerOptions）。
// 2. 組込みICUデータを初期化する（InitializeIcu）。
//    Bazel runfilesなしで単体バイナリ実行するため、モデル読込みより先に必須。
// 3. モデルをマップして検証し、準備完了を通知する。
// 4. worker_protocol と mecari_analyzer を繋ぐ標準入出力ループを実行し、
//    1要求につき1行のJSONを即時flushで返す。標準入出力エラーは握り潰さず非ゼロ終了する。

#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <iostream>
#include <limits>
#include <memory>
#include <optional>
#include <string>

#include "absl/status/status.h"
#include "absl/status/statusor.h"
#include "absl/strings/match.h"
#include "absl/strings/string_view.h"
#include "lzma.h"
#include "sincromisor_worker/icu_data.h"
#include "sincromisor_worker/mecari_analyzer.h"
#include "sincromisor_worker/model_loader.h"
#include "sincromisor_worker/worker_protocol.h"
#include "unicode/putil.h"
#include "unicode/udata.h"
#include "unicode/utypes.h"

namespace sincromisor::mecari_worker {
namespace {

constexpr absl::string_view kModelFlag = "--model";
constexpr absl::string_view kModelFlagPrefix = "--model=";

constexpr int kExitOk = 0;
constexpr int kExitModelLoadError = 1;
constexpr int kExitInvalidArgs = 2;
constexpr int kExitIoError = 3;

// mainから一度だけ呼ぶ。ICUは登録したデータをコピーしないため、
// 16バイト整列した展開先をプロセス終了まで保持する。
bool InitializeIcu() {
  // 固定版の組込みデータは展開後約1.33 MiB。上流更新で収まらなければ
  // 起動時に失敗させ、外部のICUデータを探す動作には切り替えない。
  alignas(16) static uint8_t data[2 * 1024 * 1024];
  uint64_t limit = std::numeric_limits<uint64_t>::max();
  size_t consumed = 0;
  size_t written = 0;
  const lzma_ret result = lzma_stream_buffer_decode(
      &limit, 0, nullptr, kEmbeddedIcuDataXz, &consumed, kEmbeddedIcuDataXzLen,
      data, &written, sizeof(data));
  if (result != LZMA_OK || consumed != kEmbeddedIcuDataXzLen || written == 0) {
    return false;
  }

  UErrorCode error = U_ZERO_ERROR;
  u_setDataDirectory("");
  udata_setFileAccess(UDATA_NO_FILES, &error);
  udata_setCommonData(data, &error);
  return U_SUCCESS(error);
}

struct WorkerOptions {
  std::string model_path;
};

// `--model <path>` または `--model=<path>` を厳密に解析する。
// 未知引数、重複指定、値の欠落・空文字列はすべて拒否して std::nullopt を返す。
std::optional<WorkerOptions> ParseWorkerOptions(int argc, char* argv[]) {
  WorkerOptions options;
  for (int i = 1; i < argc; ++i) {
    const absl::string_view arg(argv[i]);
    absl::string_view value;
    if (arg == kModelFlag) {
      if (i + 1 >= argc) return std::nullopt;
      value = argv[++i];
    } else if (absl::StartsWith(arg, kModelFlagPrefix)) {
      value = arg.substr(kModelFlagPrefix.size());
    } else {
      return std::nullopt;
    }
    if (value.empty() || !options.model_path.empty()) {
      return std::nullopt;
    }
    options.model_path = std::string(value);
  }
  if (options.model_path.empty()) {
    return std::nullopt;
  }
  return options;
}

// 1行の応答を出力して即時flushし、書込みがすべて成功したか返す。
bool WriteLineAndFlush(std::ostream& out, absl::string_view line) {
  out.write(line.data(), static_cast<std::streamsize>(line.size()));
  out.put('\n');
  out.flush();
  return out.good();
}

// 1要求の解析結果または失敗Statusをプロトコル応答へ変換する。
std::string ExecuteAnalysisRequest(const LinearAnalyzer& analyzer,
                                   const ParsedFrame& frame) {
  absl::StatusOr<AnalysisOutput> result =
      AnalyzeText(analyzer, frame.decoded_text);
  if (result.ok()) {
    return SerializeAnalysisResponse(frame.request_id, *result);
  }
  const absl::string_view code = absl::IsInvalidArgument(result.status())
                                     ? kErrorInvalidInput
                                     : kErrorAnalysisFailed;
  // 上流Statusに予期せぬ入力断片が混じる可能性を避け、応答メッセージは固定文とする。
  const absl::string_view message = code == kErrorInvalidInput
                                        ? "Invalid input text."
                                        : "Mecari analysis failed.";
  return SerializeErrorResponse(frame.request_id, code, message);
}

// stdinから正常なEOFまたはquitを受け取るまで処理する。入出力異常時はfalseを返す。
bool RunWorkerLoop(const LinearAnalyzer& analyzer, std::istream& in,
                   std::ostream& out) {
  std::string line;
  while (std::getline(in, line)) {
    const ParsedFrame frame = ParseRequestFrame(line);
    switch (frame.kind) {
      case FrameKind::kEmpty:
        continue;
      case FrameKind::kQuit:
        return true;
      case FrameKind::kError:
        if (!WriteLineAndFlush(
                out, SerializeErrorResponse(frame.request_id, frame.error_code,
                                            frame.error_message))) {
          return false;
        }
        continue;
      case FrameKind::kRequest:
        if (!WriteLineAndFlush(out, ExecuteAnalysisRequest(analyzer, frame))) {
          return false;
        }
        continue;
    }
  }
  return in.eof() && !in.bad();
}

}  // namespace
}  // namespace sincromisor::mecari_worker

int main(int argc, char* argv[]) {
  using namespace sincromisor::mecari_worker;

  // stdio同期を切って行単位パイプ入出力のオーバーヘッドを抑える。
  std::ios::sync_with_stdio(false);
  std::cin.tie(nullptr);

  const std::optional<WorkerOptions> options = ParseWorkerOptions(argc, argv);
  if (!options.has_value()) {
    WriteLineAndFlush(std::cout, SerializeStartupError(
                                     "Invalid or missing --model argument."));
    return kExitInvalidArgs;
  }

  // runfilesに依存しない単体バイナリとして動作するため、モデル読込み前にICUデータを初期化する。
  if (!InitializeIcu()) {
    WriteLineAndFlush(std::cout,
                      SerializeStartupError("Failed to initialize ICU data."));
    return kExitModelLoadError;
  }

  absl::StatusOr<std::unique_ptr<LoadedMecariModel>> loaded =
      LoadPronsPitchModel(options->model_path);
  if (!loaded.ok()) {
    WriteLineAndFlush(std::cout,
                      SerializeStartupError("Failed to load Mecari model."));
    return kExitModelLoadError;
  }

  if (!WriteLineAndFlush(std::cout, SerializeStartupReady())) {
    return kExitIoError;
  }
  if (!RunWorkerLoop((*loaded)->analyzer, std::cin, std::cout) ||
      std::ferror(stdin) != 0) {
    return kExitIoError;
  }
  return kExitOk;
}
