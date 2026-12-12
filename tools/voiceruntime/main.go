// Command voiceruntime stages the native libraries before the Wails build.
// SPARK_VOICE_ARCHIVE points to an offline copy of the pinned release asset.
package main

import (
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"engineering-flow-platform-spark/internal/voice/native"
)

func main() {
	if len(os.Args) != 2 {
		fail("usage: go run ./tools/voiceruntime windows-amd64|darwin-arm64")
	}
	p, ok := native.For(os.Args[1])
	if !ok {
		fail("unsupported target")
	}
	target := filepath.Join("internal", "voice", "native", native.Archive)
	if data, err := os.ReadFile(target); err == nil && p.Matches(data) {
		return
	}
	var src io.ReadCloser
	if local := os.Getenv("SPARK_VOICE_ARCHIVE"); local != "" {
		f, err := os.Open(local)
		if err != nil {
			fail(err.Error())
		}
		src = f
	} else {
		client := http.Client{Timeout: 5 * time.Minute}
		resp, err := client.Get("https://github.com/k2-fsa/sherpa-onnx/releases/download/v" + native.Version + "/" + p.Name)
		if err != nil || resp.StatusCode != 200 {
			fail("cannot fetch " + p.Name + "; set SPARK_VOICE_ARCHIVE to the local release file")
		}
		src = resp.Body
	}
	data, err := io.ReadAll(io.LimitReader(src, 16<<20))
	src.Close()
	if err != nil || !p.Matches(data) {
		fail("incorrect SHA-256 for " + p.Name)
	}
	if err := os.WriteFile(target, data, 0644); err != nil {
		fail(err.Error())
	}
	fmt.Println("Verified", p.Name)
}

func fail(message string) { fmt.Fprintln(os.Stderr, message); os.Exit(1) }
