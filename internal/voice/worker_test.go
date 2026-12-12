package voice

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"engineering-flow-platform-spark/internal/voicemodels"
)

func TestPCM(t *testing.T) {
	data, err := pcm([]byte{0, 128, 0, 0, 255, 127})
	if err != nil || !slices.Equal(data, []float32{-1, 0, 32767.0 / 32768}) {
		t.Fatalf("%v: %v", data, err)
	}
	for _, bad := range [][]byte{nil, {1}, make([]byte, 16002)} {
		if _, err := pcm(bad); err == nil {
			t.Fatal("accepted invalid PCM length")
		}
	}
	var p Process
	for _, bad := range []string{"", "\n", "!", "AA==", strings.Repeat("A", 22000)} {
		if _, err := p.Audio(bad); err == nil {
			t.Fatal("accepted invalid packet")
		}
	}
}

// A child of the tests has the same protocol as the released executable.
func TestWorkerChild(t *testing.T) {
	switch os.Getenv("SPARK_TEST_CHILD_VOICE") {
	case "real":
		os.Exit(RunWorker(os.Stdin, os.Stdout))
	case "protocol":
		in, out := json.NewDecoder(os.Stdin), json.NewEncoder(os.Stdout)
		var paths voicemodels.Paths
		if in.Decode(&paths) != nil || paths.Tokens != "test" {
			os.Exit(2)
		}
		_ = out.Encode(reply{})
		var b []byte
		if in.Decode(&b) != nil || !bytes.Equal(b, []byte{1, 2}) {
			os.Exit(3)
		}
		_ = out.Encode(reply{Result: Result{Partial: "測試"}})
		if in.Decode(&b) != nil || len(b) != 0 {
			os.Exit(4)
		}
		_ = out.Encode(reply{Result: Result{Final: "測試 Spark"}})
		os.Exit(0)
	case "lost":
		os.Exit(7)
	}
}

func testProcess(t *testing.T, mode string, paths voicemodels.Paths) *Process {
	t.Helper()
	t.Setenv("SPARK_TEST_CHILD_VOICE", mode)
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	p, err := start(context.Background(), paths, exe, "-test.run=^TestWorkerChild$")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(p.Close)
	return p
}

func TestWorkerPackets(t *testing.T) {
	p := testProcess(t, "protocol", voicemodels.Paths{Tokens: "test"})
	got, err := p.Audio("AQI=")
	if err != nil || got.Partial != "測試" || got.Final != "" {
		t.Fatalf("%#v: %v", got, err)
	}
	got, err = p.Finish()
	if err != nil || got.Final != "測試 Spark" || got.Partial != "" {
		t.Fatalf("%#v: %v", got, err)
	}
}

func TestLostWorker(t *testing.T) {
	t.Setenv("SPARK_TEST_CHILD_VOICE", "lost")
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	if p, err := start(context.Background(), voicemodels.Paths{}, exe, "-test.run=^TestWorkerChild$"); err == nil {
		p.Close()
		t.Fatal("worker loss not reported")
	}
}

// TestLocalSpeech uses the WAVs supplied with the SenseVoice model. Each
// language arrives in the same listening session without a microphone.
func TestLocalSpeech(t *testing.T) {
	root, samples := os.Getenv("SPARK_VOICE_CACHE"), os.Getenv("SPARK_VOICE_SAMPLES")
	if root == "" || samples == "" {
		t.Skip("requires prepared local models and sample clips")
	}
	cache := voicemodels.New(root)
	for _, mode := range []string{"standard", "accurate"} {
		t.Run(mode, func(t *testing.T) {
			paths, err := cache.Paths(mode)
			if err != nil {
				t.Fatal(err)
			}
			p := testProcess(t, "real", paths)
			partials := 0
			stream := func(data []byte) string {
				var words []string
				for len(data) > 0 {
					n := min(4096, len(data))
					r, err := p.Audio(base64.StdEncoding.EncodeToString(data[:n]))
					if err != nil {
						t.Fatal(err)
					}
					data = data[n:]
					if r.Partial != "" {
						partials++
					}
					if r.Final != "" {
						words = append(words, r.Final)
					}
				}
				return strings.Join(words, " ")
			}
			silence := make([]byte, 32000)
			if got := stream(silence); got != "" {
				t.Fatalf("silence produced %q", got)
			}
			markers := map[string]string{"zh.wav": "九点", "en.wav": "boy"}
			if mode == "accurate" {
				markers["yue-0.wav"] = "小企鹅"
			}
			for _, file := range []string{"zh.wav", "yue-0.wav", "en.wav"} {
				data, err := os.ReadFile(filepath.Join(samples, file))
				if err != nil {
					t.Fatal(err)
				}
				i := bytes.Index(data, []byte("data"))
				if i < 0 || i+8 > len(data) {
					t.Fatal("missing WAV data")
				}
				n := int(binary.LittleEndian.Uint32(data[i+4:]))
				if n > len(data)-i-8 {
					t.Fatal("truncated WAV data")
				}
				got := stream(data[i+8 : i+8+n])
				if file == "en.wav" {
					tail, err := p.Finish()
					if err != nil {
						t.Fatal(err)
					}
					got += tail.Final
				} else {
					got += stream(silence)
				}
				t.Log(file, got)
				if strings.TrimSpace(got) == "" {
					t.Errorf("empty recognition for %s", file)
				} else if want := markers[file]; want != "" && !strings.Contains(strings.ToLower(got), want) {
					t.Errorf("%s: expected %q in %q", file, want, got)
				}
			}
			if partials == 0 {
				t.Error("no live preview")
			}
		})
	}
}
