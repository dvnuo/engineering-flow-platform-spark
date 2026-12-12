package native

import (
	"fmt"
	"reflect"
	"strings"

	"github.com/ebitengine/purego"
)

// Native layouts for the pinned 64-bit v2.0.4 sherpa-onnx/c-api/c-api.h.
// Unused nested configs are zero. Recheck sizes and offsets in api_test.go
// against the upstream header before changing the runtime.
type onlineConfig struct {
	rate, features   int32
	_                [24]byte // transducer
	encoder, decoder *byte
	_                [8]byte // zipformer2_ctc
	tokens           *byte
	threads          int32
	_                [84]byte // rest of OnlineModelConfig
	decoding         *byte
	_                [120]byte
}

type offlineConfig struct {
	rate, features  int32
	_               [96]byte // transducer through tdnn
	tokens          *byte
	threads, debug  int32
	_               [40]byte // provider through telespeech_ctc
	model, language *byte
	_               [368]byte // use_itn through LM config
	decoding        *byte
	_               [88]byte
}

type vadConfig struct {
	model                      *byte
	threshold, silence, speech float32
	window                     int32
	maxSpeech                  float32
	_                          [4]byte
	rate, threads              int32
	_                          [48]byte
}

type result struct{ text *byte } // first field of both result structures

type api struct {
	GetVersionStr                       func() string
	CreateVoiceActivityDetector         func(*vadConfig, float32) uintptr
	DestroyVoiceActivityDetector        func(uintptr)
	VoiceActivityDetectorAcceptWaveform func(uintptr, *float32, int32)
	VoiceActivityDetectorEmpty          func(uintptr) int32
	VoiceActivityDetectorDetected       func(uintptr) int32
	VoiceActivityDetectorPop            func(uintptr)
	VoiceActivityDetectorFlush          func(uintptr)
	VoiceActivityDetectorReset          func(uintptr)
	CreateOnlineRecognizer              func(*onlineConfig) uintptr
	DestroyOnlineRecognizer             func(uintptr)
	CreateOnlineStream                  func(uintptr) uintptr
	DestroyOnlineStream                 func(uintptr)
	OnlineStreamAcceptWaveform          func(uintptr, int32, *float32, int32)
	OnlineStreamInputFinished           func(uintptr)
	IsOnlineStreamReady                 func(uintptr, uintptr) int32
	DecodeOnlineStream                  func(uintptr, uintptr)
	GetOnlineStreamResult               func(uintptr, uintptr) *result
	DestroyOnlineRecognizerResult       func(*result)
	CreateOfflineRecognizer             func(*offlineConfig) uintptr
	DestroyOfflineRecognizer            func(uintptr)
	CreateOfflineStream                 func(uintptr) uintptr
	DestroyOfflineStream                func(uintptr)
	AcceptWaveformOffline               func(uintptr, int32, *float32, int32)
	DecodeOfflineStream                 func(uintptr, uintptr)
	GetOfflineStreamResult              func(uintptr) *result
	DestroyOfflineRecognizerResult      func(*result)
}

// One worker process owns the library until dictation ends, including all
// ONNX Runtime globals. The desktop itself never loads native model code.
func bind() (*api, error) {
	path, err := install()
	if err != nil {
		return nil, err
	}
	h, err := load(path)
	if err != nil {
		return nil, err
	}
	var a api
	fields := reflect.ValueOf(&a).Elem()
	for i := range fields.NumField() {
		purego.RegisterLibFunc(fields.Field(i).Addr().Interface(), h, "SherpaOnnx"+fields.Type().Field(i).Name)
	}
	if v := strings.TrimPrefix(a.GetVersionStr(), "v"); v != Version {
		return nil, fmt.Errorf("unexpected speech runtime %q", v)
	}
	return &a, nil
}

func cstr(value string) *byte { return &append([]byte(value), 0)[0] }
