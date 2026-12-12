package native

import (
	"os"
	"testing"
	"unsafe"
)

func TestPinnedABI(t *testing.T) {
	if unsafe.Sizeof(uintptr(0)) != 8 {
		t.Skip("64-bit only")
	}
	var on onlineConfig
	var off offlineConfig
	var vad vadConfig
	if unsafe.Sizeof(on) != 280 || unsafe.Offsetof(on.encoder) != 32 || unsafe.Offsetof(on.tokens) != 56 || unsafe.Offsetof(on.decoding) != 152 ||
		unsafe.Sizeof(off) != 640 || unsafe.Offsetof(off.tokens) != 104 || unsafe.Offsetof(off.model) != 160 || unsafe.Offsetof(off.decoding) != 544 ||
		unsafe.Sizeof(vad) != 88 || unsafe.Offsetof(vad.rate) != 32 {
		t.Fatal("unexpected sherpa-onnx layout")
	}
}

func TestLibrary(t *testing.T) {
	if os.Getenv("SPARK_SPEECH_TEST") == "" {
		t.Skip("requires the native runtime")
	}
	a, err := bind()
	if err != nil {
		t.Fatal(err)
	}
	t.Log(a.GetVersionStr())
}
