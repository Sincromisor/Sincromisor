// MecariのFlatBufferモデルを読み込み、整列済みバッファと解析器を安全な寿命で所有する。
//
// 責務境界:
// - ファイル読込み、FlatBuffer識別子・構造検証、必須テーブル検証、構築後の状態・PronType検証を担う。
// - 解析実行や標準入出力プロトコルは扱わず、呼び出し元へ検証済みの LoadedMecariModel を返す。

#ifndef SINCROMISOR_MECARI_WORKER_MODEL_LOADER_H_
#define SINCROMISOR_MECARI_WORKER_MODEL_LOADER_H_

#include <cstddef>
#include <cstdint>
#include <memory>

#include "absl/status/statusor.h"
#include "absl/strings/string_view.h"
#include "mecari/japanese_analyzer_linear.h"
#include "mecari/japanese_lattice_mecari.h"

namespace sincromisor::mecari_worker {

using LinearAnalyzer =
    mecari::JapaneseAnalyzerLinear<mecari::JapaneseLatticeMecari>;

// FlatBuffersの(force_align: 8)制約を満たす8バイト整列バッファをRAIIで所有する。
// コピーするとポインタ所有権が曖昧になるため、ムーブ専用とする。
class AlignedByteBuffer {
 public:
  AlignedByteBuffer() = default;
  ~AlignedByteBuffer();

  AlignedByteBuffer(const AlignedByteBuffer&) = delete;
  AlignedByteBuffer& operator=(const AlignedByteBuffer&) = delete;

  AlignedByteBuffer(AlignedByteBuffer&& other) noexcept;
  AlignedByteBuffer& operator=(AlignedByteBuffer&& other) noexcept;

  // 指定バイト列を8バイト整列ヒープへ複製する。確保失敗時はResourceExhaustedを返す。
  static absl::StatusOr<AlignedByteBuffer> CopyFrom(absl::string_view bytes);

  const uint8_t* data() const { return data_; }
  size_t size() const { return size_; }

 private:
  AlignedByteBuffer(uint8_t* data, size_t size) noexcept;
  void Reset() noexcept;

  uint8_t* data_ = nullptr;
  size_t size_ = 0;
};

// モデルバッファとLinearAnalyzerを同一寿命で保持するコンテナ。
//
// 不変条件:
// LinearAnalyzerの内部リソースはbufferが所有するFlatBuffer領域を非所有参照する。
// C++のメンバ破棄順は宣言の逆順となるため、bufferをanalyzerより先に宣言して
// analyzerが破棄された後にだけbufferを解放する。
struct LoadedMecariModel {
  AlignedByteBuffer buffer;
  LinearAnalyzer analyzer;

  LoadedMecariModel(AlignedByteBuffer buf, LinearAnalyzer loaded_analyzer);
};

// 展開済みmecari_prons_pitch.binを読み込み、構造検証済みの解析器を構築して返す。
//
// - 事前に EnsureIcuDataInitialized() が完了していることを前提とする。
// - 自前のバッファ確保と検証失敗は absl::Status で返す。標準・上流ライブラリ内部の
//   メモリ不足による異常終了は、親プロセス（MecariRuntime）のプロセス隔離で回収する。
absl::StatusOr<std::unique_ptr<LoadedMecariModel>> LoadPronsPitchModel(
    absl::string_view model_path);

}  // namespace sincromisor::mecari_worker

#endif  // SINCROMISOR_MECARI_WORKER_MODEL_LOADER_H_
