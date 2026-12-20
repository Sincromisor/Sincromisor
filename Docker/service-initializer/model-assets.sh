#!/bin/sh
# 固定したモデル本体・ハッシュ・API別名を一組で返す。初期化と起動で同じ対応表を使う。
select_model_assets() {
    case "$1" in
        gemma-4-E2B-it-Q4_0.gguf)
            asset_repo=ggml-org/gemma-4-E2B-it-GGUF
            asset_revision=b4243c156154b6dca9324415f8c7ccc098b4aed1
            asset_sha=8e30dff3ac4c8434c49a7036fa15564bdbb6044e42bf04550bf1a096ad7e6a52
            asset_alias=gemma-4-E2B-it
            ;;
        gemma-4-E4B-it-Q4_0.gguf)
            asset_repo=ggml-org/gemma-4-E4B-it-GGUF
            asset_revision=8903cb408c7df39cde2ed15fac397e6d7be92951
            asset_sha=a555b900214b477d8880e7832e0b8925e139b0159640036b09fe472b6f2097f2
            asset_alias=gemma-4-E4B-it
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
