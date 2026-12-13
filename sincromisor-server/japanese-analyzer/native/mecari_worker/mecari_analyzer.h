// UTF-8入力検証、Mecari解析（正規化・発音・アクセント予測）、および結果構造化を担う。
//
// 責務境界:
// - 読込み済み LinearAnalyzer を使って1文を解析し、型付き構造体 AnalysisOutput を返す。
// - JSON直列化や標準入出力プロトコルは worker_protocol へ委ねる。
// - 入力長の上限管理は呼び出し元のPython（MecariRuntime）側が担う。

#ifndef SINCROMISOR_MECARI_WORKER_MECARI_ANALYZER_H_
#define SINCROMISOR_MECARI_WORKER_MECARI_ANALYZER_H_

#include <cstddef>
#include <cstdint>
#include <optional>
#include <string>
#include <vector>

#include "absl/status/statusor.h"
#include "absl/strings/string_view.h"
#include "sincromisor_worker/model_loader.h"

namespace sincromisor::mecari_worker {

// Mecari出力の1発音部分の種別。Python側の MecariPronKind と1対1で対応する。
enum class PronKind : uint8_t {
  kSpeech,
  kSilence,
  kEmpty,
  kUnknown,
};

// 休止マーカー（sil-s / sil-m / sil-l / sil）の粒度。
enum class SilenceLevel : uint8_t {
  kShort,
  kMedium,
  kLong,
  kGeneric,
};

// トークン内の1発音単位。accent_typeはこの発音部分内のモーラ単位の下げ核位置（0は核なし）。
struct AnalyzedPronPart {
  std::string pronunciation;
  std::vector<std::string> moras;
  PronKind kind = PronKind::kSpeech;
  std::optional<SilenceLevel> silence_level;
  bool has_accent = false;
  bool phrase_start = false;
  uint8_t accent_type = 0;
  bool is_foreign_script = false;
};

// 原文UTF-8バイト範囲 [orig_byte_begin, orig_byte_end) と正規化・発音を対応付けたトークン。
struct AnalyzedToken {
  std::string leading_whitespace;
  std::string surface;
  std::string normalized_surface;
  size_t orig_byte_begin = 0;
  size_t orig_byte_end = 0;
  size_t norm_byte_begin = 0;
  size_t norm_byte_end = 0;
  bool is_semiotic = false;
  std::vector<AnalyzedPronPart> pron_parts;
};

// 1文の解析結果。後段のプロトコル層でそのままJSONへ直列化される。
struct AnalysisOutput {
  std::string normalized_text;
  std::string trailing_whitespace;
  std::vector<AnalyzedToken> tokens;
};

// 読込み済み解析器を使って1文を解析する。
//
// - 入力が不正UTF-8またはNULを含む場合は absl::InvalidArgumentError を返す。
// - 正規化・ラティス解析・アクセント予測・トークン抽出の失敗はエラーStatusで返す。
// - 要求ごとに独立した JapaneseLatticeMecari を生成し、analyzer自体は変更しない。
absl::StatusOr<AnalysisOutput> AnalyzeText(const LinearAnalyzer& analyzer,
                                           absl::string_view raw_input);

}  // namespace sincromisor::mecari_worker

#endif  // SINCROMISOR_MECARI_WORKER_MECARI_ANALYZER_H_
