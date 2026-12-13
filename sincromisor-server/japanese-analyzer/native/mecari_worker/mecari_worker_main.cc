// Mecariモデルを常駐保持し、標準入出力の行単位プロトコルで解析結果を返すC++20ワーカー。
//
// プロトコル:
// - 起動時: モデルのFlatBuffer検証と構築に成功したら
//   {"event":"ready","model_identifier":"MJLL","pron_type":"prons"} を出力する。
//   失敗時は {"event":"error","code":"model_load_failed","message":"..."} を出力して終了する。
// - 要求(stdin): "<request_id>\t<base64_utf8_text>\n" または "quit\n"
// - 応答(stdout): 1要求につき1行のJSONを出力し、即時flushする。
//   解析失敗時はワーカーを終了せず {"id":...,"ok":false,"code":"...","message":"..."} を返す。

#include <cstddef>
#include <cstdint>
#include <cstring>
#include <iostream>
#include <memory>
#include <new>
#include <string>
#include <utility>
#include <vector>

#include "absl/status/status.h"
#include "absl/status/status_macros.h"
#include "absl/status/statusor.h"
#include "absl/strings/escaping.h"
#include "absl/strings/match.h"
#include "absl/strings/numbers.h"
#include "absl/strings/str_cat.h"
#include "absl/strings/str_format.h"
#include "absl/strings/string_view.h"
#include "absl/types/span.h"
#include "flatbuffers/flatbuffer_builder.h"
#include "flatbuffers/verifier.h"
#include "mecari/filesystem.h"
#include "mecari/input_normalization.h"
#include "mecari/japanese_analyzer_linear.h"
#include "mecari/japanese_analyzer_linear_resources.h"
#include "mecari/japanese_feature_extractor.lite.fbs.h"
#include "mecari/japanese_lattice_mecari.h"
#include "mecari/japanese_lattice_populator.lite.fbs.h"
#include "mecari/japanese_model_linear.lite.fbs.h"
#include "mecari/japanese_moras.h"
#include "mecari/japanese_node_mecari.h"
#include "mecari/pitch_accent/japanese_accent_feature_extractor.lite.fbs.h"
#include "mecari/pron_type.h"
#include "mecari/special_prons.h"
#include "mecari/util.h"
#include "mecari/web_demo/mecari_web_demo_core.h"
#include "mecari/web_demo/wasm_icu_init.h"
#include "unicode/edits.h"

namespace {

using LinearAnalyzer =
    mecari::JapaneseAnalyzerLinear<mecari::JapaneseLatticeMecari>;

// FlatBuffersの(force_align: 8)要件を満たすため8バイト境界に整列したバッファを所有する。
class AlignedByteBuffer {
 public:
  AlignedByteBuffer() = default;

  explicit AlignedByteBuffer(absl::string_view bytes) : size_(bytes.size()) {
    const size_t alloc_size = size_ == 0 ? 8 : size_;
    data_ =
        static_cast<uint8_t*>(::operator new(alloc_size, std::align_val_t{8}));
    if (size_ > 0) {
      std::memcpy(data_, bytes.data(), size_);
    }
  }

  ~AlignedByteBuffer() { Reset(); }

  AlignedByteBuffer(const AlignedByteBuffer&) = delete;
  AlignedByteBuffer& operator=(const AlignedByteBuffer&) = delete;

  AlignedByteBuffer(AlignedByteBuffer&& other) noexcept
      : data_(other.data_), size_(other.size_) {
    other.data_ = nullptr;
    other.size_ = 0;
  }

  AlignedByteBuffer& operator=(AlignedByteBuffer&& other) noexcept {
    if (this != &other) {
      Reset();
      data_ = other.data_;
      size_ = other.size_;
      other.data_ = nullptr;
      other.size_ = 0;
    }
    return *this;
  }

  const uint8_t* data() const { return data_; }
  size_t size() const { return size_; }

 private:
  void Reset() {
    if (data_ != nullptr) {
      ::operator delete(data_, std::align_val_t{8});
      data_ = nullptr;
      size_ = 0;
    }
  }

  uint8_t* data_ = nullptr;
  size_t size_ = 0;
};

// モデルバッファと解析器を同じ寿命で保持する。
struct LoadedModel {
  AlignedByteBuffer buffer;
  LinearAnalyzer analyzer;

  LoadedModel(AlignedByteBuffer buf, LinearAnalyzer loaded)
      : buffer(std::move(buf)), analyzer(std::move(loaded)) {}
};

// 厳密なUTF-8列（サロゲートと冗長符号を除外）かつNULを含まないことを検証する。
bool IsValidUtf8WithoutNul(absl::string_view input) {
  const auto* bytes = reinterpret_cast<const uint8_t*>(input.data());
  const size_t len = input.size();
  size_t i = 0;
  while (i < len) {
    const uint8_t c = bytes[i];
    if (c == 0x00) return false;
    if (c < 0x80) {
      ++i;
      continue;
    }
    if ((c & 0xE0) == 0xC0) {
      if (i + 1 >= len) return false;
      const uint8_t c1 = bytes[i + 1];
      if ((c1 & 0xC0) != 0x80) return false;
      const uint32_t cp = ((c & 0x1Fu) << 6) | (c1 & 0x3Fu);
      if (cp < 0x80) return false;
      i += 2;
      continue;
    }
    if ((c & 0xF0) == 0xE0) {
      if (i + 2 >= len) return false;
      const uint8_t c1 = bytes[i + 1];
      const uint8_t c2 = bytes[i + 2];
      if ((c1 & 0xC0) != 0x80 || (c2 & 0xC0) != 0x80) return false;
      const uint32_t cp =
          ((c & 0x0Fu) << 12) | ((c1 & 0x3Fu) << 6) | (c2 & 0x3Fu);
      if (cp < 0x800 || (cp >= 0xD800 && cp <= 0xDFFF)) return false;
      i += 3;
      continue;
    }
    if ((c & 0xF8) == 0xF0) {
      if (i + 3 >= len) return false;
      const uint8_t c1 = bytes[i + 1];
      const uint8_t c2 = bytes[i + 2];
      const uint8_t c3 = bytes[i + 3];
      if ((c1 & 0xC0) != 0x80 || (c2 & 0xC0) != 0x80 || (c3 & 0xC0) != 0x80) {
        return false;
      }
      const uint32_t cp = ((c & 0x07u) << 18) | ((c1 & 0x3Fu) << 12) |
                          ((c2 & 0x3Fu) << 6) | (c3 & 0x3Fu);
      if (cp < 0x10000 || cp > 0x10FFFF) return false;
      i += 4;
      continue;
    }
    return false;
  }
  return true;
}

void AppendJsonString(std::string* out, absl::string_view value) {
  out->push_back('"');
  for (unsigned char ch : value) {
    switch (ch) {
      case '"':
        out->append("\\\"");
        break;
      case '\\':
        out->append("\\\\");
        break;
      case '\b':
        out->append("\\b");
        break;
      case '\f':
        out->append("\\f");
        break;
      case '\n':
        out->append("\\n");
        break;
      case '\r':
        out->append("\\r");
        break;
      case '\t':
        out->append("\\t");
        break;
      default:
        if (ch < 0x20) {
          absl::StrAppendFormat(out, "\\u%04x", ch);
        } else {
          out->push_back(static_cast<char>(ch));
        }
        break;
    }
  }
  out->push_back('"');
}

absl::Status ValidateRequiredTables(
    const mecari::JapaneseAnalyzerWithLinearNodeAndAccentScorerData* data) {
  if (data == nullptr) {
    return absl::InvalidArgumentError("Model FlatBuffer root is null.");
  }
  const auto* populator = data->lattice_populator_nested_root();
  if (populator == nullptr || populator->dictionary_nested_root() == nullptr ||
      populator->suffix_word_verbalizer_nested_root() == nullptr) {
    return absl::InvalidArgumentError(
        "Model FlatBuffer is missing required lattice populator tables.");
  }
  const auto* node_scorer = data->node_scorer_nested_root();
  if (node_scorer == nullptr || node_scorer->config() == nullptr ||
      node_scorer->indexer() == nullptr) {
    return absl::InvalidArgumentError(
        "Model FlatBuffer is missing required node scorer tables.");
  }
  const auto* accent_scorer = data->accent_scorer_nested_root();
  if (accent_scorer == nullptr || accent_scorer->config() == nullptr ||
      accent_scorer->indexer() == nullptr) {
    return absl::InvalidArgumentError(
        "Model FlatBuffer is missing required accent scorer tables.");
  }
  return absl::OkStatus();
}

absl::StatusOr<std::unique_ptr<LoadedModel>> LoadPronsPitchModel(
    absl::string_view model_path) {
  std::string raw_bytes;
  ABSL_RETURN_IF_ERROR(
      mecari::filesystem::GetContents(model_path, &raw_bytes, true));
  if (raw_bytes.size() <
      flatbuffers::FlatBufferBuilder::kFileIdentifierLength + 4) {
    return absl::InvalidArgumentError("Model FlatBuffer is too small.");
  }
  AlignedByteBuffer aligned_buf(raw_bytes);
  // 読込み直後の生バッファを解放し、常駐メモリを1コピー分に抑える。
  raw_bytes.clear();
  raw_bytes.shrink_to_fit();

  const absl::string_view identifier(
      flatbuffers::GetBufferIdentifier(aligned_buf.data()),
      flatbuffers::FlatBufferBuilder::kFileIdentifierLength);
  if (identifier !=
      mecari::JapaneseAnalyzerWithLinearNodeAndAccentScorerDataIdentifier()) {
    return absl::InvalidArgumentError("Unexpected Mecari model identifier.");
  }

  flatbuffers::Verifier::Options verifier_opts;
  verifier_opts.max_tables = 10'000'000;
  flatbuffers::Verifier verifier(aligned_buf.data(), aligned_buf.size(),
                                 verifier_opts);
  if (!mecari::VerifyJapaneseAnalyzerWithLinearNodeAndAccentScorerDataBuffer(
          verifier)) {
    return absl::InvalidArgumentError(
        "Corrupted or invalid Mecari linear+accent model FlatBuffer.");
  }

  const auto* model_data =
      mecari::GetJapaneseAnalyzerWithLinearNodeAndAccentScorerData(
          aligned_buf.data());
  ABSL_RETURN_IF_ERROR(ValidateRequiredTables(model_data));

  ABSL_ASSIGN_OR_RETURN(
      mecari::OwnedJapaneseAnalyzerLinearResources resources,
      mecari::OwnedJapaneseAnalyzerLinearResources::BuildFromRoot(
          aligned_buf.data()));
  LinearAnalyzer analyzer(std::move(resources));
  ABSL_RETURN_IF_ERROR(analyzer.status());
  if (analyzer.pron_type() != mecari::PronType::kProns) {
    return absl::InvalidArgumentError(
        "Expected a Mecari prons+pitch model (PronType::kProns).");
  }
  return std::make_unique<LoadedModel>(std::move(aligned_buf),
                                       std::move(analyzer));
}

struct PronClassification {
  absl::string_view kind;
  absl::string_view silence_level;  // 空ならJSONではnull
};

PronClassification ClassifyPronunciation(absl::string_view pron) {
  if (pron == mecari::kEmptyPron) {
    return {"empty", ""};
  }
  if (pron == mecari::kUnkPron) {
    return {"unknown", ""};
  }
  if (pron == "sil-s") {
    return {"silence", "short"};
  }
  if (pron == "sil-m") {
    return {"silence", "medium"};
  }
  if (pron == "sil-l") {
    return {"silence", "long"};
  }
  if (absl::StartsWith(pron, mecari::kAnySil)) {
    return {"silence", "generic"};
  }
  return {"speech", ""};
}

std::string FormatErrorResponse(int64_t request_id, absl::string_view code,
                                absl::string_view message) {
  std::string out;
  absl::StrAppend(&out, "{\"id\":", request_id, ",\"ok\":false,\"code\":");
  AppendJsonString(&out, code);
  out.append(",\"message\":");
  AppendJsonString(&out, message);
  out.push_back('}');
  return out;
}

std::string HandleRequest(const LinearAnalyzer& analyzer, int64_t request_id,
                          absl::string_view raw_input) {
  if (!IsValidUtf8WithoutNul(raw_input)) {
    return FormatErrorResponse(request_id, "invalid_input",
                               "Input must be valid UTF-8 without NUL bytes.");
  }

  icu::Edits edits;
  absl::StatusOr<std::string> normalized = mecari::NormalizeAndRewrite(
      mecari::NormalizeTextOptions{.for_braille = false}, raw_input, &edits);
  if (!normalized.ok()) {
    return FormatErrorResponse(request_id, "analysis_failed",
                               "Failed to normalize input text.");
  }

  const absl::string_view lattice_input =
      mecari_util::StripTrailingWhitespace(*normalized);
  mecari::web_demo::WebDemoExtractedTokens extracted;
  if (lattice_input.empty()) {
    extracted.trailing_whitespace = std::string(raw_input);
  } else {
    mecari::JapaneseLatticeMecari lattice(/*debug=*/false);
    absl::StatusOr<std::vector<mecari::JapaneseNodeMecari*>> best_path =
        analyzer.Analyze(lattice_input, &lattice, /*diagnostics=*/nullptr);
    if (!best_path.ok()) {
      return FormatErrorResponse(request_id, "analysis_failed",
                                 "Mecari lattice analysis failed.");
    }
    absl::Status accent_status =
        analyzer.PredictAccents(&lattice, *best_path, /*diagnostics=*/nullptr);
    if (!accent_status.ok()) {
      return FormatErrorResponse(request_id, "analysis_failed",
                                 "Mecari pitch accent prediction failed.");
    }
    absl::StatusOr<mecari::web_demo::WebDemoExtractedTokens> extracted_or =
        mecari::web_demo::ExtractTokensFromMecariLattice(
            raw_input, *normalized, edits, lattice,
            absl::MakeConstSpan(*best_path));
    if (!extracted_or.ok()) {
      return FormatErrorResponse(request_id, "analysis_failed",
                                 "Failed to extract aligned Mecari tokens.");
    }
    extracted = std::move(*extracted_or);
  }

  std::string out;
  out.reserve(512);
  absl::StrAppend(&out, "{\"id\":", request_id,
                  ",\"ok\":true,\"normalized_text\":");
  AppendJsonString(&out, *normalized);
  out.append(",\"trailing_whitespace\":");
  AppendJsonString(&out, extracted.trailing_whitespace);
  out.append(",\"tokens\":[");
  for (size_t ti = 0; ti < extracted.tokens.size(); ++ti) {
    if (ti > 0) out.push_back(',');
    const mecari::web_demo::WebDemoToken& token = extracted.tokens[ti];
    out.append("{\"leading_whitespace\":");
    AppendJsonString(&out, token.leading_whitespace);
    out.append(",\"surface\":");
    AppendJsonString(&out, token.surface);
    out.append(",\"normalized_surface\":");
    AppendJsonString(&out, token.normalized_surface);
    absl::StrAppend(&out, ",\"orig_byte_begin\":", token.orig_byte_begin,
                    ",\"orig_byte_end\":", token.orig_byte_end,
                    ",\"norm_byte_begin\":", token.norm_byte_begin,
                    ",\"norm_byte_end\":", token.norm_byte_end,
                    ",\"is_semiotic\":", token.is_semiotic ? "true" : "false",
                    ",\"pron_parts\":[");
    for (size_t pi = 0; pi < token.pron_parts.size(); ++pi) {
      if (pi > 0) out.push_back(',');
      const mecari::web_demo::WebDemoPronPart& part = token.pron_parts[pi];
      const PronClassification cls = ClassifyPronunciation(part.pronunciation);
      out.append("{\"pronunciation\":");
      AppendJsonString(&out, part.pronunciation);
      out.append(",\"moras\":[");
      if (cls.kind == "speech") {
        const std::vector<absl::string_view> moras = mecari::SplitIntoMoras(
            part.pronunciation, mecari::MoraIterator::kOmitNonMora);
        for (size_t mi = 0; mi < moras.size(); ++mi) {
          if (mi > 0) out.push_back(',');
          AppendJsonString(&out, moras[mi]);
        }
      }
      out.append("],\"kind\":");
      AppendJsonString(&out, cls.kind);
      out.append(",\"silence_level\":");
      if (cls.silence_level.empty()) {
        out.append("null");
      } else {
        AppendJsonString(&out, cls.silence_level);
      }
      absl::StrAppend(
          &out, ",\"has_accent\":", part.has_accent ? "true" : "false",
          ",\"phrase_start\":", part.phrase_start ? "true" : "false",
          ",\"accent_type\":", static_cast<unsigned int>(part.accent_type),
          ",\"is_foreign_script\":", part.is_foreign_script ? "true" : "false",
          "}");
    }
    out.append("]}");
  }
  out.append("]}");
  return out;
}

void EmitStartupError(absl::string_view message) {
  std::string out = "{\"event\":\"error\",\"code\":\"model_load_failed\",\"message\":";
  AppendJsonString(&out, message);
  out.push_back('}');
  std::cout << out << '\n';
  std::cout.flush();
}

}  // namespace

int main(int argc, char* argv[]) {
  std::ios::sync_with_stdio(false);
  std::cin.tie(nullptr);

  std::string model_path;
  for (int i = 1; i < argc; ++i) {
    absl::string_view arg(argv[i]);
    if (arg == "--model" && i + 1 < argc) {
      model_path = argv[++i];
    } else if (absl::StartsWith(arg, "--model=")) {
      model_path = std::string(arg.substr(8));
    }
  }
  if (model_path.empty()) {
    EmitStartupError("Missing required --model argument.");
    return 2;
  }

  // Bazel runfilesへ依存しない単体バイナリとして動作するよう、組込みICUデータを初期化する。
  absl::Status icu_status = mecari::web_demo::EnsureIcuDataInitialized();
  if (!icu_status.ok()) {
    EmitStartupError(icu_status.message());
    return 1;
  }

  absl::StatusOr<std::unique_ptr<LoadedModel>> loaded =
      LoadPronsPitchModel(model_path);
  if (!loaded.ok()) {
    EmitStartupError(loaded.status().message());
    return 1;
  }

  std::cout
      << "{\"event\":\"ready\",\"model_identifier\":\"MJLL\",\"pron_type\":\"prons\"}\n";
  std::cout.flush();

  std::string line;
  while (std::getline(std::cin, line)) {
    if (!line.empty() && line.back() == '\r') {
      line.pop_back();
    }
    if (line.empty()) {
      continue;
    }
    if (line == "quit") {
      break;
    }
    const size_t tab = line.find('\t');
    if (tab == std::string::npos) {
      std::cout << FormatErrorResponse(0, "invalid_protocol",
                                       "Expected '<id>\\t<base64_text>'.")
                << '\n';
      std::cout.flush();
      continue;
    }
    int64_t request_id = 0;
    if (!absl::SimpleAtoi(absl::string_view(line).substr(0, tab),
                          &request_id)) {
      std::cout << FormatErrorResponse(0, "invalid_protocol",
                                       "Invalid numeric request id.")
                << '\n';
      std::cout.flush();
      continue;
    }
    std::string decoded;
    if (!absl::Base64Unescape(absl::string_view(line).substr(tab + 1),
                              &decoded)) {
      std::cout << FormatErrorResponse(request_id, "invalid_input",
                                       "Invalid base64 payload.")
                << '\n';
      std::cout.flush();
      continue;
    }
    std::cout << HandleRequest((*loaded)->analyzer, request_id, decoded)
              << '\n';
    std::cout.flush();
  }
  return 0;
}
