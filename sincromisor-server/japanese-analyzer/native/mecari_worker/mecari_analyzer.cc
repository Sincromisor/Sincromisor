// UTF-8検証、発音分類、およびMecari解析パイプラインの実装。

#include "sincromisor_worker/mecari_analyzer.h"

#include <cstddef>
#include <cstdint>
#include <optional>
#include <string>
#include <utility>
#include <vector>

#include "absl/status/status.h"
#include "absl/status/status_macros.h"
#include "absl/status/statusor.h"
#include "absl/strings/match.h"
#include "absl/strings/string_view.h"
#include "absl/types/span.h"
#include "mecari/input_normalization.h"
#include "mecari/japanese_lattice_mecari.h"
#include "mecari/japanese_moras.h"
#include "mecari/japanese_node_mecari.h"
#include "mecari/special_prons.h"
#include "mecari/util.h"
#include "mecari/web_demo/mecari_web_demo_core.h"
#include "unicode/edits.h"

namespace sincromisor::mecari_worker {
namespace {

constexpr uint32_t kUtf16SurrogateMin = 0xD800;
constexpr uint32_t kUtf16SurrogateMax = 0xDFFF;
constexpr uint32_t kUnicodeMaxCodePoint = 0x10FFFF;

struct PronClassification {
  PronKind kind = PronKind::kSpeech;
  std::optional<SilenceLevel> silence_level;
};

constexpr bool IsContinuationByte(uint8_t byte) {
  return (byte & 0xC0u) == 0x80u;
}

// 先頭バイト位置から1文字分のUTF-8バイト列を検証し、消費バイト数を返す。不正時は0。
size_t ValidateUtf8Sequence(const uint8_t* bytes, size_t remaining) {
  const uint8_t b0 = bytes[0];
  if (b0 == 0x00u) return 0;
  if (b0 < 0x80u) return 1;

  if ((b0 & 0xE0u) == 0xC0u) {
    if (remaining < 2 || !IsContinuationByte(bytes[1])) return 0;
    const uint32_t cp = ((b0 & 0x1Fu) << 6) | (bytes[1] & 0x3Fu);
    return cp >= 0x80u ? 2 : 0;
  }
  if ((b0 & 0xF0u) == 0xE0u) {
    if (remaining < 3 || !IsContinuationByte(bytes[1]) ||
        !IsContinuationByte(bytes[2])) {
      return 0;
    }
    const uint32_t cp = ((b0 & 0x0Fu) << 12) | ((bytes[1] & 0x3Fu) << 6) |
                        (bytes[2] & 0x3Fu);
    const bool is_surrogate =
        cp >= kUtf16SurrogateMin && cp <= kUtf16SurrogateMax;
    return (cp >= 0x800u && !is_surrogate) ? 3 : 0;
  }
  if ((b0 & 0xF8u) == 0xF0u) {
    if (remaining < 4 || !IsContinuationByte(bytes[1]) ||
        !IsContinuationByte(bytes[2]) || !IsContinuationByte(bytes[3])) {
      return 0;
    }
    const uint32_t cp = ((b0 & 0x07u) << 18) | ((bytes[1] & 0x3Fu) << 12) |
                        ((bytes[2] & 0x3Fu) << 6) | (bytes[3] & 0x3Fu);
    return (cp >= 0x10000u && cp <= kUnicodeMaxCodePoint) ? 4 : 0;
  }
  return 0;
}

bool IsValidUtf8WithoutNul(absl::string_view input) {
  const auto* bytes = reinterpret_cast<const uint8_t*>(input.data());
  size_t offset = 0;
  while (offset < input.size()) {
    const size_t width = ValidateUtf8Sequence(bytes + offset,
                                              input.size() - offset);
    if (width == 0) return false;
    offset += width;
  }
  return true;
}

PronClassification ClassifyPronunciation(absl::string_view pron) {
  if (pron == mecari::kEmptyPron) {
    return {.kind = PronKind::kEmpty, .silence_level = std::nullopt};
  }
  if (pron == mecari::kUnkPron) {
    return {.kind = PronKind::kUnknown, .silence_level = std::nullopt};
  }
  if (pron == "sil-s") {
    return {.kind = PronKind::kSilence, .silence_level = SilenceLevel::kShort};
  }
  if (pron == "sil-m") {
    return {.kind = PronKind::kSilence, .silence_level = SilenceLevel::kMedium};
  }
  if (pron == "sil-l") {
    return {.kind = PronKind::kSilence, .silence_level = SilenceLevel::kLong};
  }
  if (absl::StartsWith(pron, mecari::kAnySil)) {
    return {.kind = PronKind::kSilence,
            .silence_level = SilenceLevel::kGeneric};
  }
  return {.kind = PronKind::kSpeech, .silence_level = std::nullopt};
}

// WebDemoPronPart をワーカー内部の型付き構造体へ変換し、発音種別とモーラ分割を付与する。
AnalyzedPronPart ConvertPronPart(
    const mecari::web_demo::WebDemoPronPart& source) {
  const PronClassification cls = ClassifyPronunciation(source.pronunciation);
  AnalyzedPronPart part;
  part.pronunciation = source.pronunciation;
  part.kind = cls.kind;
  part.silence_level = cls.silence_level;
  part.has_accent = source.has_accent;
  part.phrase_start = source.phrase_start;
  part.accent_type = source.accent_type;
  part.is_foreign_script = source.is_foreign_script;

  if (cls.kind == PronKind::kSpeech) {
    const std::vector<absl::string_view> moras = mecari::SplitIntoMoras(
        source.pronunciation, mecari::MoraIterator::kOmitNonMora);
    part.moras.reserve(moras.size());
    for (absl::string_view mora : moras) {
      part.moras.emplace_back(mora);
    }
  }
  return part;
}

// 原文スパン対応済みの WebDemoToken を AnalyzedToken へ変換する。
AnalyzedToken ConvertToken(const mecari::web_demo::WebDemoToken& source) {
  AnalyzedToken token;
  token.leading_whitespace = source.leading_whitespace;
  token.surface = source.surface;
  token.normalized_surface = source.normalized_surface;
  token.orig_byte_begin = source.orig_byte_begin;
  token.orig_byte_end = source.orig_byte_end;
  token.norm_byte_begin = source.norm_byte_begin;
  token.norm_byte_end = source.norm_byte_end;
  token.is_semiotic = source.is_semiotic;
  token.pron_parts.reserve(source.pron_parts.size());
  for (const mecari::web_demo::WebDemoPronPart& part : source.pron_parts) {
    token.pron_parts.push_back(ConvertPronPart(part));
  }
  return token;
}

}  // namespace

absl::StatusOr<AnalysisOutput> AnalyzeText(const LinearAnalyzer& analyzer,
                                           absl::string_view raw_input) {
  if (!IsValidUtf8WithoutNul(raw_input)) {
    return absl::InvalidArgumentError(
        "Input must be valid UTF-8 without NUL bytes.");
  }

  // 段階1: 原文とのバイト対応(icu::Edits)を保ったままMecari標準の正規化を行う。
  icu::Edits edits;
  ABSL_ASSIGN_OR_RETURN(
      std::string normalized,
      mecari::NormalizeAndRewrite(
          mecari::NormalizeTextOptions{.for_braille = false}, raw_input,
          &edits));

  // 段階2: BaseJapaneseLattice::SetText は末尾空白を許容しないため除去する。
  // 空白だけの入力はラティス解析を省き、原文をそのまま trailing_whitespace へ返す。
  const absl::string_view lattice_input =
      mecari_util::StripTrailingWhitespace(normalized);
  if (lattice_input.empty()) {
    return AnalysisOutput{
        .normalized_text = std::move(normalized),
        .trailing_whitespace = std::string(raw_input),
        .tokens = {},
    };
  }

  // 段階3: 要求専用のラティスで発音探索とピッチアクセント予測を実行する。
  mecari::JapaneseLatticeMecari lattice(/*debug=*/false);
  ABSL_ASSIGN_OR_RETURN(
      std::vector<mecari::JapaneseNodeMecari*> best_path,
      analyzer.Analyze(lattice_input, &lattice, /*diagnostics=*/nullptr));
  ABSL_RETURN_IF_ERROR(
      analyzer.PredictAccents(&lattice, best_path, /*diagnostics=*/nullptr));

  // 段階4: 正規化スパンを原文UTF-8バイト位置へ逆写像し、モーラ分割付き結果へ変換する。
  ABSL_ASSIGN_OR_RETURN(
      mecari::web_demo::WebDemoExtractedTokens extracted,
      mecari::web_demo::ExtractTokensFromMecariLattice(
          raw_input, normalized, edits, lattice,
          absl::MakeConstSpan(best_path)));

  AnalysisOutput output;
  output.normalized_text = std::move(normalized);
  output.trailing_whitespace = std::move(extracted.trailing_whitespace);
  output.tokens.reserve(extracted.tokens.size());
  for (const mecari::web_demo::WebDemoToken& token : extracted.tokens) {
    output.tokens.push_back(ConvertToken(token));
  }
  return output;
}

}  // namespace sincromisor::mecari_worker
