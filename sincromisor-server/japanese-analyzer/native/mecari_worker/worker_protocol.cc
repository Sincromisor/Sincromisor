// 行単位の要求フレーム解析とRFC 8259準拠のJSON応答直列化の実装。

#include "sincromisor_worker/worker_protocol.h"

#include <cstddef>
#include <cstdint>
#include <optional>
#include <string>
#include <utility>

#include "absl/strings/escaping.h"
#include "absl/strings/numbers.h"
#include "absl/strings/str_cat.h"
#include "absl/strings/str_format.h"
#include "absl/strings/string_view.h"

namespace sincromisor::mecari_worker {
namespace {

// 通常の短文解析応答で不要な再確保を減らす初期予約サイズ（バイト）。
constexpr size_t kInitialResponseReserveBytes = 512;

absl::string_view PronKindToString(PronKind kind) {
  switch (kind) {
    case PronKind::kSpeech:
      return "speech";
    case PronKind::kSilence:
      return "silence";
    case PronKind::kEmpty:
      return "empty";
    case PronKind::kUnknown:
      return "unknown";
  }
  return "unknown";
}

absl::string_view SilenceLevelToString(SilenceLevel level) {
  switch (level) {
    case SilenceLevel::kShort:
      return "short";
    case SilenceLevel::kMedium:
      return "medium";
    case SilenceLevel::kLong:
      return "long";
    case SilenceLevel::kGeneric:
      return "generic";
  }
  return "generic";
}

// 任意のUTF-8文字列をJSON文字列リテラルとしてエスケープ追記する。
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
        if (ch < 0x20u) {
          absl::StrAppendFormat(out, "\\u%04x", ch);
        } else {
          out->push_back(static_cast<char>(ch));
        }
        break;
    }
  }
  out->push_back('"');
}

void AppendBoolLiteral(std::string* out, bool value) {
  out->append(value ? "true" : "false");
}

void AppendPronPartJson(std::string* out, const AnalyzedPronPart& part) {
  out->append("{\"pronunciation\":");
  AppendJsonString(out, part.pronunciation);
  out->append(",\"moras\":[");
  for (size_t i = 0; i < part.moras.size(); ++i) {
    if (i > 0) out->push_back(',');
    AppendJsonString(out, part.moras[i]);
  }
  out->append("],\"kind\":");
  AppendJsonString(out, PronKindToString(part.kind));
  out->append(",\"silence_level\":");
  if (part.silence_level.has_value()) {
    AppendJsonString(out, SilenceLevelToString(*part.silence_level));
  } else {
    out->append("null");
  }
  out->append(",\"has_accent\":");
  AppendBoolLiteral(out, part.has_accent);
  out->append(",\"phrase_start\":");
  AppendBoolLiteral(out, part.phrase_start);
  absl::StrAppend(out, ",\"accent_type\":",
                  static_cast<unsigned int>(part.accent_type),
                  ",\"is_foreign_script\":");
  AppendBoolLiteral(out, part.is_foreign_script);
  out->push_back('}');
}

void AppendTokenJson(std::string* out, const AnalyzedToken& token) {
  out->append("{\"leading_whitespace\":");
  AppendJsonString(out, token.leading_whitespace);
  out->append(",\"surface\":");
  AppendJsonString(out, token.surface);
  out->append(",\"normalized_surface\":");
  AppendJsonString(out, token.normalized_surface);
  absl::StrAppend(out, ",\"orig_byte_begin\":", token.orig_byte_begin,
                  ",\"orig_byte_end\":", token.orig_byte_end,
                  ",\"norm_byte_begin\":", token.norm_byte_begin,
                  ",\"norm_byte_end\":", token.norm_byte_end,
                  ",\"is_semiotic\":");
  AppendBoolLiteral(out, token.is_semiotic);
  out->append(",\"pron_parts\":[");
  for (size_t i = 0; i < token.pron_parts.size(); ++i) {
    if (i > 0) out->push_back(',');
    AppendPronPartJson(out, token.pron_parts[i]);
  }
  out->append("]}");
}

// 符号・空白を認めない正の10進要求ID（1以上）だけを厳密に解析する。
bool ParseStrictPositiveRequestId(absl::string_view token,
                                  int64_t* out_request_id) {
  if (token.empty()) return false;
  for (unsigned char ch : token) {
    if (ch < '0' || ch > '9') return false;
  }
  int64_t parsed = 0;
  if (!absl::SimpleAtoi(token, &parsed) || parsed <= 0) {
    return false;
  }
  *out_request_id = parsed;
  return true;
}

// Base64ペイロードに空白や余分なタブが混入していないことを事前検証する。
bool ContainsAsciiWhitespace(absl::string_view value) {
  for (unsigned char ch : value) {
    if (ch == ' ' || ch == '\t' || ch == '\r' || ch == '\n' || ch == '\v' ||
        ch == '\f') {
      return true;
    }
  }
  return false;
}

}  // namespace

ParsedFrame ParseRequestFrame(absl::string_view raw_line) {
  if (!raw_line.empty() && raw_line.back() == '\r') {
    raw_line.remove_suffix(1);
  }
  if (raw_line.empty()) {
    return {.kind = FrameKind::kEmpty};
  }
  if (raw_line == kQuitCommand) {
    return {.kind = FrameKind::kQuit};
  }

  const size_t tab_pos = raw_line.find('\t');
  if (tab_pos == absl::string_view::npos) {
    return {
        .kind = FrameKind::kError,
        .error_code = kErrorInvalidProtocol,
        .error_message = "Expected '<id>\\t<base64_text>'.",
    };
  }

  int64_t request_id = 0;
  if (!ParseStrictPositiveRequestId(raw_line.substr(0, tab_pos), &request_id)) {
    return {
        .kind = FrameKind::kError,
        .error_code = kErrorInvalidProtocol,
        .error_message = "Invalid positive numeric request id.",
    };
  }

  const absl::string_view encoded = raw_line.substr(tab_pos + 1);
  std::string decoded;
  if (ContainsAsciiWhitespace(encoded) ||
      !absl::Base64Unescape(encoded, &decoded)) {
    return {
        .kind = FrameKind::kError,
        .request_id = request_id,
        .error_code = kErrorInvalidInput,
        .error_message = "Invalid base64 payload.",
    };
  }

  return {
      .kind = FrameKind::kRequest,
      .request_id = request_id,
      .decoded_text = std::move(decoded),
  };
}

std::string SerializeStartupReady() {
  std::string out = "{\"event\":\"ready\",\"model_identifier\":";
  AppendJsonString(&out, kModelIdentifier);
  out.append(",\"pron_type\":");
  AppendJsonString(&out, kPronTypeProns);
  out.push_back('}');
  return out;
}

std::string SerializeStartupError(absl::string_view message) {
  std::string out = "{\"event\":\"error\",\"code\":";
  AppendJsonString(&out, kErrorModelLoadFailed);
  out.append(",\"message\":");
  AppendJsonString(&out, message);
  out.push_back('}');
  return out;
}

std::string SerializeErrorResponse(int64_t request_id, absl::string_view code,
                                   absl::string_view message) {
  std::string out;
  absl::StrAppend(&out, "{\"id\":", request_id, ",\"ok\":false,\"code\":");
  AppendJsonString(&out, code);
  out.append(",\"message\":");
  AppendJsonString(&out, message);
  out.push_back('}');
  return out;
}

std::string SerializeAnalysisResponse(int64_t request_id,
                                      const AnalysisOutput& output) {
  std::string out;
  out.reserve(kInitialResponseReserveBytes);
  absl::StrAppend(&out, "{\"id\":", request_id,
                  ",\"ok\":true,\"normalized_text\":");
  AppendJsonString(&out, output.normalized_text);
  out.append(",\"trailing_whitespace\":");
  AppendJsonString(&out, output.trailing_whitespace);
  out.append(",\"tokens\":[");
  for (size_t i = 0; i < output.tokens.size(); ++i) {
    if (i > 0) out.push_back(',');
    AppendTokenJson(&out, output.tokens[i]);
  }
  out.append("]}");
  return out;
}

}  // namespace sincromisor::mecari_worker
