// Package native loads the pinned CPU runtime shipped with Spark. Only data
// files come from the Portal. No CGO toolchain is needed on the Windows builder.
package native

import (
	"archive/tar"
	"bytes"
	"compress/bzip2"
	"crypto/sha256"
	"embed"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
)

//go:embed lib
var embedded embed.FS

const Version = "2.0.4"
const Archive = "lib/sherpa.tar.bz2"

type Package struct {
	Name, SHA256, Library string
	Files                 map[string]string
}

// The 64-bit ABI in api.go and these hashes refer to the same upstream tag.
func For(platform string) (Package, bool) {
	switch platform {
	case "windows-amd64":
		return Package{
			Name:    "sherpa-onnx-v2.0.4-win-x64-shared-MT-Release-no-tts-lib.tar.bz2",
			SHA256:  "cb82aa455d4058ab68b64ba0db79f35aabc407c93b679608116555ea1b6a18ae",
			Library: "sherpa-onnx-c-api.dll",
			Files: map[string]string{
				"onnxruntime.dll":                  "7f66f939a881baf4f46a2216496798edf4a1429878b646d12674aa62f27d8a25",
				"onnxruntime_providers_shared.dll": "551d0e1fe4c227d8542314ba718d52f4379e0c7bfe729a37c59833a884e27b4d",
				"sherpa-onnx-c-api.dll":            "7040c4df0b2ef8aceed05e63e5ed97fc23377122b84a6b86798695f879dac57e",
			},
		}, true
	case "darwin-arm64":
		return Package{
			Name:    "sherpa-onnx-v2.0.4-osx-arm64-shared-no-tts-lib.tar.bz2",
			SHA256:  "2862e2cbd00c5a94e1a939b48f56b9d15f3a7361535e63deb92937d1928539b5",
			Library: "libsherpa-onnx-c-api.dylib",
			Files: map[string]string{
				"libonnxruntime.dylib":       "3567d114f7299d559993e536d605a6f46d7bc9d2542004accc80ee9bf5457f0b",
				"libsherpa-onnx-c-api.dylib": "5c25bff7285fecacdbbb0a6b7be4e9eb3240b9e234adf9f00c34823992f88505",
			},
		}, true
	}
	return Package{}, false
}

func (p Package) Matches(data []byte) bool { return fmt.Sprintf("%x", sha256.Sum256(data)) == p.SHA256 }

func (p Package) valid(dir string) bool {
	for name, expected := range p.Files {
		path := filepath.Join(dir, name)
		info, err := os.Lstat(path)
		if err != nil || !info.Mode().IsRegular() || info.Size() > 64<<20 {
			return false
		}
		f, err := os.Open(path)
		if err != nil {
			return false
		}
		hash := sha256.New()
		_, err = io.Copy(hash, f)
		f.Close()
		if err != nil || fmt.Sprintf("%x", hash.Sum(nil)) != expected {
			return false
		}
	}
	return true
}

// Check both a reused directory and each new library before loading code.
func install() (string, error) {
	p, ok := For(runtime.GOOS + "-" + runtime.GOARCH)
	if !ok {
		return "", errors.New("local dictation is unavailable on this platform")
	}
	cache, err := os.UserCacheDir()
	if err != nil {
		return "", err
	}
	root := filepath.Join(cache, "Spark", "speech")
	dir := filepath.Join(root, p.SHA256)
	target := filepath.Join(dir, p.Library)
	if p.valid(dir) {
		return target, nil
	}
	data, err := embedded.ReadFile(Archive)
	if err != nil || !p.Matches(data) {
		return "", errors.New("this Spark build lacks its speech runtime")
	}
	if err := os.MkdirAll(root, 0700); err != nil {
		return "", err
	}
	tmp, err := os.MkdirTemp(root, ".runtime-")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(tmp)
	tr := tar.NewReader(bzip2.NewReader(bytes.NewReader(data)))
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return "", err
		}
		name := filepath.Base(hdr.Name)
		if _, ok := p.Files[name]; !ok || hdr.Typeflag != tar.TypeReg {
			continue
		}
		f, err := os.OpenFile(filepath.Join(tmp, name), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0700)
		if err != nil {
			return "", err
		}
		_, err = io.Copy(f, tr)
		closed := f.Close()
		if err != nil {
			return "", err
		}
		if closed != nil {
			return "", closed
		}
	}
	if !p.valid(tmp) {
		return "", errors.New("invalid speech libraries")
	}
	if !p.valid(dir) {
		// Preserve a damaged cache until the replacement is fully validated.
		if _, err := os.Lstat(dir); err == nil {
			if err = os.Rename(dir, tmp+".old"); err != nil {
				return "", err
			}
			defer os.RemoveAll(tmp + ".old")
		}
		if err := os.Rename(tmp, dir); err != nil && !p.valid(dir) {
			return "", err
		}
	}
	return target, nil
}
