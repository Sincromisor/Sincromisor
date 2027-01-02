// Package render は既存の明示値を読み、検証済みの設定だけをファイル単位で置き換える。
package render

import (
	"errors"
	"fmt"
	"github.com/compose-spec/compose-go/v2/dotenv"
	"maps"
	"os"
	"path/filepath"
	"sincromisor/config/internal/schema"
	"slices"
	"strings"
)

// Snapshot は実効値と配置を別に保持し、移行時に独自の秘密項目も保護する。
type Snapshot struct {
	Values schema.Values
	Files  map[string]schema.Values
	Dir    string
}

// Read は旧形式の .env を優先する。初期化前でも存在する設定は必ず読み取る。
func Read() (Snapshot, error) {
	s := Snapshot{schema.Values{}, map[string]schema.Values{}, "env"}
	root := schema.Values{}
	for _, file := range schema.Files {
		path := s.path(file)
		values, err := dotenv.ReadFile(path, func(k string) (string, bool) { x, ok := s.Values[k]; return x, ok })
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			return s, fmt.Errorf("%s を読み込めません", file)
		}
		if file == ".env" {
			root = values
			if dir := root["SINCRO_ENV_DIR"]; dir != "" {
				s.Dir = dir
			}
		}
		s.Files[file] = values
		maps.Copy(s.Values, values)
		maps.Copy(s.Values, root)
	}
	return s, nil
}

func (s Snapshot) path(file string) string {
	if file == ".env" {
		return file
	}
	return filepath.Join(s.Dir, file)
}

// Secrets は既存の秘密値をマニフェスト経由にせず引き継ぐ。
func (s Snapshot) Secrets() schema.Values {
	out := schema.Values{}
	for k, v := range s.Values {
		_, private := s.Files["secrets.env"][k]
		if _, known := schema.Fields[k]; known {
			private = false
		}
		if private || schema.Secret(k) {
			out[k] = v
		}
	}
	return out
}

// Split は未知の設定をルートへ、秘密情報を専用ファイルへ送る。
func (s Snapshot) Split(values schema.Values) (Snapshot, error) {
	next := Snapshot{values, map[string]schema.Values{}, values.Get("SINCRO_ENV_DIR")}
	if next.Dir == "" {
		next.Dir = "env"
	}
	if slices.Contains([]string{"compose", "Docker", "examples", ".git", "."}, strings.Split(filepath.Clean(next.Dir), "/")[0]) || !filepath.IsLocal(next.Dir) || strings.HasPrefix(filepath.Clean(next.Dir), ".git") || filepath.Clean(next.Dir) == "examples/env" {
		return next, errors.New("出力先には専用のローカルディレクトリを指定してください")
	}
	for _, f := range schema.Files {
		next.Files[f] = schema.Values{}
	}
	secrets := s.Secrets()
	for k, v := range values {
		if err := schema.Check(k, v); err != nil {
			return next, err
		}
		f := schema.Fields[k].File
		if f == "" {
			f = ".env"
		}
		if _, ok := secrets[k]; ok || schema.Secret(k) {
			f = "secrets.env"
		}
		next.Files[f][k] = v
	}
	return next, nil
}

// Drift は値のほか配置ずれや空ファイルの欠落も検出する。
func (s Snapshot) Drift(next Snapshot) error {
	for _, f := range schema.Files {
		if s.Files[f] == nil || !maps.Equal(s.Files[f], next.Files[f]) {
			return fmt.Errorf("%s がマニフェストと異なります。render --diff で確認してください", f)
		}
	}
	return nil
}

// dotenv の二重引用内で変数展開とエスケープを打ち消し、書き戻し前に再解析する。
func encode(v schema.Values) ([]byte, error) {
	var b strings.Builder
	escape := strings.NewReplacer("\\", "\\\\", "\"", "\\\"", "$", "$$", "\n", "\\n", "\r", "\\r")
	for _, k := range slices.Sorted(maps.Keys(v)) {
		fmt.Fprintf(&b, "%s=\"%s\"\n", k, escape.Replace(v[k]))
	}
	parsed, err := dotenv.UnmarshalWithLookup(b.String(), func(string) (string, bool) { return "", false })
	if err != nil || !maps.Equal(v, parsed) {
		return nil, errors.New("環境ファイルへ安全に変換できない値があります")
	}
	return []byte(b.String()), nil
}

// Save は全ファイルを同一ディレクトリ内の一時ファイルへ準備してから置換する。
// .env を最後に置くことで、新規の参照先を準備する前に有効化しない。
func (s Snapshot) Save(manifest []byte) error {
	if err := os.MkdirAll(s.Dir, 0700); err != nil {
		return err
	}
	real, err := filepath.EvalSymlinks(s.Dir)
	if err != nil || real != filepath.Clean(s.Dir) {
		return errors.New("出力先のシンボリックリンクは使えません")
	}
	pending := map[string]string{}
	defer func() {
		for _, tmp := range pending {
			os.Remove(tmp)
		}
	}()
	names := append(slices.Clone(schema.Files[1:]), ".env")
	if manifest != nil {
		names = append(names, "sincromisor.yaml")
	}
	for _, f := range names {
		path, data := f, manifest
		if f != "sincromisor.yaml" {
			path = s.path(f)
			data, err = encode(s.Files[f])
			if err != nil {
				return fmt.Errorf("%s: %w", f, err)
			}
		}
		if info, e := os.Lstat(path); e == nil && !info.Mode().IsRegular() {
			return fmt.Errorf("%s は通常ファイルではありません", f)
		}
		tmp, err := os.CreateTemp(filepath.Dir(path), ".config-*")
		if err != nil {
			return err
		}
		pending[path] = tmp.Name()
		_, err = tmp.Write(data)
		if e := tmp.Close(); e != nil {
			return e
		}
		if err != nil {
			return err
		}
	}
	for _, f := range names {
		path := s.path(f)
		if f == "sincromisor.yaml" {
			path = f
		}
		if err := os.Rename(pending[path], path); err != nil {
			return err
		}
	}
	return nil
}

// Stage はプレビュー用の非公開ディレクトリに設定を展開する。実ファイルを参照するリンクには書き込まない。
func (s Snapshot) Stage(dir string) error {
	target := filepath.Join(dir, s.Dir)
	if err := os.MkdirAll(target, 0700); err != nil {
		return err
	}
	resolved, err := filepath.EvalSymlinks(target)
	if err != nil || resolved != target {
		return errors.New("出力先が不正です")
	}
	for _, f := range schema.Files {
		data, err := encode(s.Files[f])
		if err != nil {
			return err
		}
		if err = os.WriteFile(filepath.Join(dir, s.path(f)), data, 0600); err != nil {
			return err
		}
	}
	return nil
}
