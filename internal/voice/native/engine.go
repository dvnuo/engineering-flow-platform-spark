package native

import (
	"errors"
	"strings"
	"unsafe"

	"engineering-flow-platform-spark/internal/voicemodels"
)

const (
	rate      = 16000
	window    = 512 // 32 ms at 16 kHz, as required by this Silero model
	lead      = rate / 2
	maxFrames = 22 * rate / window
)

type Result struct {
	Final   string `json:"final"`
	Partial string `json:"partial"`
}

// Engine has a single owner, the audio worker. Keep a short pre-roll so
// unvoiced consonants and short words survive the VAD's start decision.
type Engine struct {
	a                            *api
	vad, online, offline, stream uintptr
	pending, preroll             []float32
	utterance                    []float32
	frames                       int
}

func Open(paths voicemodels.Paths) (*Engine, error) {
	a, err := bind()
	if err != nil {
		return nil, err
	}
	e := &Engine{a: a}
	e.vad = a.CreateVoiceActivityDetector(&vadConfig{
		model: cstr(paths.VAD), threshold: 0.5, silence: 0.65, speech: 0.15,
		window: window, maxSpeech: 18, rate: rate, threads: 1,
	}, 30)
	if e.vad == 0 {
		return nil, errors.New("cannot start speech detection")
	}
	e.online = a.CreateOnlineRecognizer(&onlineConfig{
		rate: rate, features: 80, encoder: cstr(paths.Encoder), decoder: cstr(paths.Decoder),
		tokens: cstr(paths.Tokens), threads: 2, decoding: cstr("greedy_search"),
	})
	if e.online == 0 {
		e.Close()
		return nil, errors.New("cannot load the trilingual speech model")
	}
	if paths.SenseModel != "" {
		e.offline = a.CreateOfflineRecognizer(&offlineConfig{
			rate: rate, features: 80, tokens: cstr(paths.SenseTokens), threads: 2,
			model: cstr(paths.SenseModel), language: cstr("auto"), decoding: cstr("greedy_search"),
		})
		if e.offline == 0 {
			e.Close()
			return nil, errors.New("cannot load the second-pass speech model")
		}
	}
	return e, nil
}

func (e *Engine) Close() {
	if e.stream != 0 {
		e.a.DestroyOnlineStream(e.stream)
	}
	if e.offline != 0 {
		e.a.DestroyOfflineRecognizer(e.offline)
	}
	if e.online != 0 {
		e.a.DestroyOnlineRecognizer(e.online)
	}
	if e.vad != 0 {
		e.a.DestroyVoiceActivityDetector(e.vad)
	}
	*e = Engine{}
}

// Both result APIs expose a NUL-terminated UTF-8 string owned by the
// recognizer. Copy it before destroying the result.
func text(r *result) string {
	if r == nil || r.text == nil {
		return ""
	}
	p := unsafe.Pointer(r.text)
	for n := 0; n < 64<<10; n++ {
		if *(*byte)(unsafe.Add(p, n)) == 0 {
			return strings.TrimSpace(string(unsafe.Slice(r.text, n)))
		}
	}
	return ""
}

func (e *Engine) live(samples []float32) {
	a := e.a
	if e.offline != 0 {
		e.utterance = append(e.utterance, samples...)
	}
	a.OnlineStreamAcceptWaveform(e.stream, rate, &samples[0], int32(len(samples)))
	for a.IsOnlineStreamReady(e.online, e.stream) != 0 {
		a.DecodeOnlineStream(e.online, e.stream)
	}
}

func (e *Engine) current() string {
	if e.stream == 0 {
		return ""
	}
	r := e.a.GetOnlineStreamResult(e.online, e.stream)
	if r == nil {
		return ""
	}
	defer e.a.DestroyOnlineRecognizerResult(r)
	return text(r)
}

func (e *Engine) review() string {
	a := e.a
	if len(e.utterance) == 0 {
		return ""
	}
	s := a.CreateOfflineStream(e.offline)
	if s == 0 {
		return ""
	}
	defer a.DestroyOfflineStream(s)
	a.AcceptWaveformOffline(s, rate, &e.utterance[0], int32(len(e.utterance)))
	a.DecodeOfflineStream(e.offline, s)
	r := a.GetOfflineStreamResult(s)
	if r == nil {
		return ""
	}
	defer a.DestroyOfflineRecognizerResult(r)
	return text(r)
}

func (e *Engine) finish() string {
	a := e.a
	final := ""
	if e.offline != 0 {
		final = e.review()
	}
	if e.stream != 0 {
		if final == "" {
			// Paraformer needs right context to emit the last syllables.
			e.live(make([]float32, rate*4/5))
			a.OnlineStreamInputFinished(e.stream)
			for a.IsOnlineStreamReady(e.online, e.stream) != 0 {
				a.DecodeOnlineStream(e.online, e.stream)
			}
			final = e.current()
		}
		a.DestroyOnlineStream(e.stream)
		e.stream = 0
	}
	e.preroll = nil
	e.utterance = nil
	e.frames = 0
	return final
}

func (e *Engine) frame(input []float32) (string, error) {
	a := e.a
	a.VoiceActivityDetectorAcceptWaveform(e.vad, &input[0], window)
	if e.stream == 0 {
		e.preroll = append(e.preroll, input...)
		if len(e.preroll) > lead {
			e.preroll = e.preroll[len(e.preroll)-lead:]
		}
		if a.VoiceActivityDetectorDetected(e.vad) != 0 {
			e.stream = a.CreateOnlineStream(e.online)
			if e.stream == 0 {
				return "", errors.New("speech stream failed")
			}
			e.live(e.preroll)
			e.preroll = nil
		}
	} else {
		e.live(input)
	}
	if e.stream != 0 {
		e.frames++
	}
	// Force a boundary even when there is no silence, to bound memory and
	// second-pass latency. A pause commits text, it never sends a message.
	limit := e.frames >= maxFrames
	if limit {
		a.VoiceActivityDetectorFlush(e.vad)
	}
	ended := a.VoiceActivityDetectorEmpty(e.vad) == 0
	if ended || limit {
		final := e.finish()
		if limit {
			a.VoiceActivityDetectorReset(e.vad)
		} else {
			a.VoiceActivityDetectorPop(e.vad)
		}
		return final, nil
	}
	return "", nil
}

func (e *Engine) Accept(samples []float32, flush bool) (Result, error) {
	e.pending = append(e.pending, samples...)
	if flush && len(e.pending)%window != 0 {
		e.pending = append(e.pending, make([]float32, window-len(e.pending)%window)...)
	}
	var parts []string
	for len(e.pending) >= window {
		s, err := e.frame(e.pending[:window])
		if err != nil {
			return Result{}, err
		}
		e.pending = e.pending[window:]
		if s != "" {
			parts = append(parts, s)
		}
	}
	if flush {
		e.a.VoiceActivityDetectorFlush(e.vad)
		if s := e.finish(); s != "" {
			parts = append(parts, s)
		}
		e.a.VoiceActivityDetectorReset(e.vad)
	}
	return Result{Final: strings.Join(parts, " "), Partial: e.current()}, nil
}
