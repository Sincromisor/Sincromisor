// UTF-8検証、発音分類、およびMecari解析パイプラインの実装。

#include "sincromisor_worker/mecari_analyzer.h"

#include <algorithm>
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
#include "mecari/input_normalization.h"
#include "mecari/japanese_lattice_mecari.h"
#include "mecari/japanese_moras.h"
#include "mecari/japanese_node_mecari.h"
#include "mecari/japanese_util.h"
#include "mecari/special_prons.h"
#include "mecari/util.h"
#include "unicode/edits.h"
#include "unicode/uchar.h"
#include "unicode/uscript.h"
#include "unicode/utf8.h"
#include "unicode/utypes.h"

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
    const uint32_t cp =
        ((b0 & 0x0Fu) << 12) | ((bytes[1] & 0x3Fu) << 6) | (bytes[2] & 0x3Fu);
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
    const size_t width =
        ValidateUtf8Sequence(bytes + offset, input.size() - offset);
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

// 数字・記号だけの表記と日本語を含む混在表記は外国語と判定しない。
bool IsForeignScript(absl::string_view surface) {
  bool has_letter = false;
  size_t offset = 0;
  while (offset < surface.size()) {
    UChar32 cp;
    U8_NEXT(surface.data(), offset, surface.size(), cp);
    if (cp < 0 || mecari::japanese_util::IsKana(cp) || cp == U'ｰ' ||
        mecari::japanese_util::IsKanji(cp)) {
      return false;
    }
    UErrorCode error = U_ZERO_ERROR;
    const UScriptCode script = uscript_getScript(cp, &error);
    if (U_FAILURE(error)) continue;
    switch (script) {
      case USCRIPT_HAN:
      case USCRIPT_HIRAGANA:
      case USCRIPT_JAPANESE:
      case USCRIPT_KATAKANA:
      case USCRIPT_KATAKANA_OR_HIRAGANA:
        return false;
      case USCRIPT_COMMON:
      case USCRIPT_INHERITED:
      case USCRIPT_UNKNOWN:
      case USCRIPT_INVALID_CODE:
        break;
      default:
        has_letter |= u_isalpha(cp);
    }
  }
  return has_letter;
}

// 時刻などは1ノード内に複数の発音部分がある。核位置は各部分の先頭を
// 基準にしたまま送り、句全体の位置への変換はPython側に任せる。
void AppendPronunciations(const mecari::JapaneseNodeMecari& node,
                          AnalyzedToken& token) {
  const bool foreign =
      !node.has_semiotic_type() && IsForeignScript(node.surface());
  token.is_semiotic |= node.has_semiotic_type();
  for (const auto& subnode : node.subnodes) {
    AnalyzedPronPart& part = token.pron_parts.emplace_back();
    part.pronunciation = subnode.pron();
    part.is_foreign_script = foreign;
    if (const auto accent = subnode.accent()) {
      part.has_accent = true;
      part.phrase_start = accent->phrase_start;
      part.accent_type = accent->type;
    }
    const PronClassification cls = ClassifyPronunciation(part.pronunciation);
    part.kind = cls.kind;
    part.silence_level = cls.silence_level;
    if (cls.kind != PronKind::kSpeech) continue;
    for (absl::string_view mora : mecari::SplitIntoMoras(
             part.pronunciation, mecari::MoraIterator::kOmitNonMora)) {
      part.moras.emplace_back(mora);
    }
  }
}

struct ByteRange {
  size_t begin;
  size_t end;
};

// 正規化で文字が展開された区間は原文側の範囲全体を返す。終端は最後の
// バイトから求め、直後の削除区間（末尾空白など）を巻き込まない。
absl::StatusOr<ByteRange> OriginalRange(icu::Edits::Iterator& it,
                                        ByteRange normalized) {
  UErrorCode error = U_ZERO_ERROR;
  if (normalized.begin == normalized.end) {
    const int32_t pos = it.sourceIndexFromDestinationIndex(
        static_cast<int32_t>(normalized.begin), error);
    if (U_FAILURE(error)) return absl::InternalError("Invalid empty range.");
    return ByteRange{static_cast<size_t>(pos), static_cast<size_t>(pos)};
  }

  if (!it.findDestinationIndex(static_cast<int32_t>(normalized.begin), error) ||
      U_FAILURE(error)) {
    return absl::InternalError("Invalid normalized start.");
  }
  const size_t begin =
      it.sourceIndex() +
      (it.hasChange() ? 0 : normalized.begin - it.destinationIndex());
  if (!it.findDestinationIndex(static_cast<int32_t>(normalized.end - 1),
                               error) ||
      U_FAILURE(error)) {
    return absl::InternalError("Invalid normalized end.");
  }
  const size_t end = it.sourceIndex() +
                     (it.hasChange() ? it.oldLength()
                                     : normalized.end - it.destinationIndex());
  return ByteRange{begin, end};
}

// ラティスの各表記は同一の正規化済み文字列を参照する。原文に戻した
// 範囲が重なるノードをまとめ、元の文字を重複して出力しない。
absl::StatusOr<AnalysisOutput> ExtractTokens(
    absl::string_view raw, const icu::Edits& edits,
    const mecari::JapaneseLatticeMecari& lattice,
    const std::vector<mecari::JapaneseNodeMecari*>& path) {
  AnalysisOutput output;
  output.tokens.reserve(path.size());
  const absl::string_view text = lattice.text().str();
  auto it = edits.getFineIterator();
  size_t previous_end = 0;
  for (const auto* node : path) {
    const absl::string_view surface = node->surface();
    if (surface.empty() && node->subnodes.empty()) continue;
    const size_t start = static_cast<size_t>(surface.data() - text.data());
    const ByteRange norm{start, start + surface.size()};
    ByteRange source = norm;
    if (edits.hasChanges()) {
      ABSL_ASSIGN_OR_RETURN(source, OriginalRange(it, norm));
    }
    if (source.end > raw.size() || source.end < source.begin) {
      return absl::InternalError("Invalid original range.");
    }
    if (output.tokens.empty() ||
        (source.begin >= previous_end && source.begin != source.end)) {
      AnalyzedToken& next = output.tokens.emplace_back();
      next.leading_whitespace =
          raw.substr(previous_end, source.begin - previous_end);
      next.orig_byte_begin = source.begin;
      next.norm_byte_begin = norm.begin;
    }
    AnalyzedToken& token = output.tokens.back();
    previous_end = std::max(previous_end, source.end);
    token.orig_byte_end = previous_end;
    token.norm_byte_end = norm.end;
    token.surface =
        raw.substr(token.orig_byte_begin, previous_end - token.orig_byte_begin);
    token.normalized_surface =
        text.substr(token.norm_byte_begin, norm.end - token.norm_byte_begin);
    AppendPronunciations(*node, token);
  }
  output.trailing_whitespace = raw.substr(previous_end);
  return output;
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
  ABSL_ASSIGN_OR_RETURN(std::string normalized,
                        mecari::NormalizeAndRewrite(
                            mecari::NormalizeTextOptions{.for_braille = false},
                            raw_input, &edits));

  // 段階2: BaseJapaneseLattice::SetText は末尾空白を許容しないため除去する。
  // 空白だけなら解析を省き、原文全体を末尾空白として返す。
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

  // 段階4: 原文のバイト範囲を復元し、発音をモーラに分ける。
  ABSL_ASSIGN_OR_RETURN(AnalysisOutput output,
                        ExtractTokens(raw_input, edits, lattice, best_path));
  output.normalized_text = std::move(normalized);
  return output;
}

}  // namespace sincromisor::mecari_worker
