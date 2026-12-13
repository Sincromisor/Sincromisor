// MecariのFlatBufferモデルを読み込み、読取専用マッピングと解析器を安全な寿命で所有する。
//
// FlatBufferの構造と必須テーブルを検証してから解析器を構築する。
// 初期化状態と発音種別を確認し、利用可能なモデルだけを返す。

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

// モデルの読取専用マッピングを所有する。利用中のファイルの上書き・切詰めは禁止。
// コピーするとポインタ所有権が曖昧になるため、ムーブ専用とする。
class MappedModel {
 public:
  ~MappedModel();

  MappedModel(const MappedModel&) = delete;
  MappedModel& operator=(const MappedModel&) = delete;

  MappedModel(MappedModel&& other) noexcept;
  MappedModel& operator=(MappedModel&& other) noexcept;

  // 通常ファイルをマップし、8バイト整列を確認する。失敗時はStatusを返す。
  static absl::StatusOr<MappedModel> Open(absl::string_view path);

  const uint8_t* data() const { return data_; }
  size_t size() const { return size_; }

 private:
  MappedModel(uint8_t* data, size_t size) noexcept;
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
  MappedModel buffer;
  LinearAnalyzer analyzer;

  LoadedMecariModel(MappedModel buf, LinearAnalyzer loaded_analyzer);
};

// 展開済みmecari_prons_pitch.binを読み込み、構造検証済みの解析器を構築して返す。
//
// - 事前に組込みICUの初期化が完了していることを前提とする。
// - マッピングや検証の失敗は absl::Status で返す。標準・上流ライブラリ内部の
//   メモリ不足による異常終了は、親プロセス（MecariRuntime）のプロセス隔離で回収する。
absl::StatusOr<std::unique_ptr<LoadedMecariModel>> LoadPronsPitchModel(
    absl::string_view model_path);

}  // namespace sincromisor::mecari_worker

#endif  // SINCROMISOR_MECARI_WORKER_MODEL_LOADER_H_
