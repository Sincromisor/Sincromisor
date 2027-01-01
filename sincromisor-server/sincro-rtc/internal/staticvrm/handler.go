// Package staticvrm は、再ビルド不要で既定VRMモデルを差し替えるための安全な静的配信ハンドラーを提供する。
package staticvrm

import (
	"net/http"
	"os"
)

const defaultVRMFilename = "default.vrm"

// NewDefaultVRMHandler は /characters/default.vrm 要求時に customDir 内の通常ファイル default.vrm を
// 優先配信し、未配置または不正な場合は fallback へ委譲する http.Handler を返す。
//
// os.OpenRoot でディレクトリ境界を強制し、シンボリックリンク等による customDir 外への逸脱を防ぐ。
func NewDefaultVRMHandler(customDir string, fallback http.Handler) http.Handler {
	return http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		if customDir == "" || (request.Method != http.MethodGet && request.Method != http.MethodHead) {
			fallback.ServeHTTP(writer, request)
			return
		}
		if serveCustomDefaultVRM(customDir, writer, request) {
			return
		}
		fallback.ServeHTTP(writer, request)
	})
}

func serveCustomDefaultVRM(customDir string, writer http.ResponseWriter, request *http.Request) bool {
	root, err := os.OpenRoot(customDir)
	if err != nil {
		return false
	}
	defer func() { _ = root.Close() }()

	file, err := root.Open(defaultVRMFilename)
	if err != nil {
		return false
	}
	defer func() { _ = file.Close() }()

	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() {
		return false
	}

	// 差し替え後の再読込で古いキャッシュが残らないよう再検証を求める。
	writer.Header().Set("Cache-Control", "no-cache")
	http.ServeContent(writer, request, defaultVRMFilename, info.ModTime(), file)
	return true
}
