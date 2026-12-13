// Mecariモデルのファイル読込み・FlatBuffer検証・解析器構築の実装。

#include "sincromisor_worker/model_loader.h"

#include <cstddef>
#include <cstdint>
#include <cstring>
#include <memory>
#include <new>
#include <string>
#include <utility>

#include "absl/status/status.h"
#include "absl/status/status_macros.h"
#include "absl/status/statusor.h"
#include "absl/strings/string_view.h"
#include "flatbuffers/flatbuffer_builder.h"
#include "flatbuffers/verifier.h"
#include "mecari/filesystem.h"
#include "mecari/japanese_analyzer_linear_resources.h"
#include "mecari/japanese_feature_extractor.lite.fbs.h"
#include "mecari/japanese_lattice_populator.lite.fbs.h"
#include "mecari/japanese_model_linear.lite.fbs.h"
#include "mecari/pitch_accent/japanese_accent_feature_extractor.lite.fbs.h"
#include "mecari/pron_type.h"

namespace sincromisor::mecari_worker {
namespace {

// FlatBuffersの(force_align: 8)要件に合わせたアラインメント境界（バイト）。
constexpr size_t kFlatBufferAlignmentBytes = 8;
// Mecariモデル内の巨大テーブル数を検証しつつ、破損モデルの無限ループを防ぐ上限。
constexpr size_t kMaxFlatBufferVerifierTables = 10'000'000;
// FlatBuffer先頭のルートオフセット(4バイト)＋識別子長の下限。
constexpr size_t kMinFlatBufferHeaderBytes =
    flatbuffers::FlatBufferBuilder::kFileIdentifierLength + 4;

// ルートFlatBuffer配下にラティス生成・ノードスコア・アクセントスコアの必須テーブルが
// すべて揃っていることを検証する。BuildFromRoot単体は識別子しか見ないため事前に検査する。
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

// 整列済みバッファの識別子・構造整合性・必須テーブルをまとめて検証する。
absl::Status VerifyLinearAccentModelBuffer(const AlignedByteBuffer& buffer) {
  if (buffer.size() < kMinFlatBufferHeaderBytes) {
    return absl::InvalidArgumentError("Model FlatBuffer is too small.");
  }

  const absl::string_view identifier(
      flatbuffers::GetBufferIdentifier(buffer.data()),
      flatbuffers::FlatBufferBuilder::kFileIdentifierLength);
  if (identifier !=
      mecari::JapaneseAnalyzerWithLinearNodeAndAccentScorerDataIdentifier()) {
    return absl::InvalidArgumentError("Unexpected Mecari model identifier.");
  }

  flatbuffers::Verifier::Options verifier_opts;
  verifier_opts.max_tables = kMaxFlatBufferVerifierTables;
  flatbuffers::Verifier verifier(buffer.data(), buffer.size(), verifier_opts);
  if (!mecari::VerifyJapaneseAnalyzerWithLinearNodeAndAccentScorerDataBuffer(
          verifier)) {
    return absl::InvalidArgumentError(
        "Corrupted or invalid Mecari linear+accent model FlatBuffer.");
  }

  const auto* model_data =
      mecari::GetJapaneseAnalyzerWithLinearNodeAndAccentScorerData(
          buffer.data());
  return ValidateRequiredTables(model_data);
}

}  // namespace

AlignedByteBuffer::AlignedByteBuffer(uint8_t* data, size_t size) noexcept
    : data_(data), size_(size) {}

AlignedByteBuffer::~AlignedByteBuffer() { Reset(); }

AlignedByteBuffer::AlignedByteBuffer(AlignedByteBuffer&& other) noexcept
    : data_(other.data_), size_(other.size_) {
  other.data_ = nullptr;
  other.size_ = 0;
}

AlignedByteBuffer& AlignedByteBuffer::operator=(
    AlignedByteBuffer&& other) noexcept {
  if (this != &other) {
    Reset();
    data_ = other.data_;
    size_ = other.size_;
    other.data_ = nullptr;
    other.size_ = 0;
  }
  return *this;
}

absl::StatusOr<AlignedByteBuffer> AlignedByteBuffer::CopyFrom(
    absl::string_view bytes) {
  const size_t alloc_size =
      bytes.empty() ? kFlatBufferAlignmentBytes : bytes.size();
  // -fno-exceptions ビルドでは std::nothrow を使い、確保失敗をStatusで返す。
  void* raw = ::operator new(
      alloc_size, std::align_val_t{kFlatBufferAlignmentBytes}, std::nothrow);
  if (raw == nullptr) {
    return absl::ResourceExhaustedError(
        "Failed to allocate aligned buffer for Mecari model.");
  }
  auto* data = static_cast<uint8_t*>(raw);
  if (!bytes.empty()) {
    std::memcpy(data, bytes.data(), bytes.size());
  }
  return AlignedByteBuffer(data, bytes.size());
}

void AlignedByteBuffer::Reset() noexcept {
  if (data_ != nullptr) {
    ::operator delete(data_, std::align_val_t{kFlatBufferAlignmentBytes});
    data_ = nullptr;
    size_ = 0;
  }
}

LoadedMecariModel::LoadedMecariModel(AlignedByteBuffer buf,
                                     LinearAnalyzer loaded_analyzer)
    : buffer(std::move(buf)), analyzer(std::move(loaded_analyzer)) {}

absl::StatusOr<std::unique_ptr<LoadedMecariModel>> LoadPronsPitchModel(
    absl::string_view model_path) {
  std::string raw_bytes;
  ABSL_RETURN_IF_ERROR(
      mecari::filesystem::GetContents(model_path, &raw_bytes, true));

  ABSL_ASSIGN_OR_RETURN(AlignedByteBuffer aligned_buf,
                        AlignedByteBuffer::CopyFrom(raw_bytes));
  // 読込み直後の生バッファを解放し、常駐メモリを1コピー分（約29 MiB）に抑える。
  raw_bytes.clear();
  raw_bytes.shrink_to_fit();

  ABSL_RETURN_IF_ERROR(VerifyLinearAccentModelBuffer(aligned_buf));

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

  return std::make_unique<LoadedMecariModel>(std::move(aligned_buf),
                                             std::move(analyzer));
}

}  // namespace sincromisor::mecari_worker
