#!/bin/sh
# 固定した本体・投影器・API別名を一組で返す。初期化と起動で同じ対応表を使う。
select_model_assets() {
    asset_projector=
    asset_projector_sha=
    case "$1" in
        gemma-4-E2B-it-Q4_0.gguf)
            asset_repo=ggml-org/gemma-4-E2B-it-GGUF
            asset_revision=b4243c156154b6dca9324415f8c7ccc098b4aed1
            asset_sha=8e30dff3ac4c8434c49a7036fa15564bdbb6044e42bf04550bf1a096ad7e6a52
            asset_alias=gemma-4-E2B-it
            asset_projector=mmproj-gemma-4-E2B-it-Q8_0.gguf
            asset_projector_sha=9406f99c16d68cda4f1f0552192dcc99021ea1fc6d2fd50b1dc3ccf30d04b292
            ;;
        gemma-4-E4B-it-Q4_0.gguf)
            asset_repo=ggml-org/gemma-4-E4B-it-GGUF
            asset_revision=8903cb408c7df39cde2ed15fac397e6d7be92951
            asset_sha=a555b900214b477d8880e7832e0b8925e139b0159640036b09fe472b6f2097f2
            asset_alias=gemma-4-E4B-it
            asset_projector=mmproj-gemma-4-E4B-it-Q8_0.gguf
            asset_projector_sha=9257f21a0f5358204b4a612cff83fad2e56412f4f607f0049331ce60c0cf9d34
            ;;
        Qwen3-14B-Q4_K_M.gguf)
            asset_repo=Qwen/Qwen3-14B-GGUF
            asset_revision=530227a7d994db8eca5ab5ced2fb692b614357fd
            asset_sha=500a8806e85ee9c83f3ae08420295592451379b4f8cf2d0f41c15dffeb6b81f0
            asset_alias=Qwen3-14B
            ;;
        *) return 1 ;;
    esac
    test "${SINCRO_AGENT_LLM_MODEL:-gemma-4-E2B-it}" = "$asset_alias"
}
