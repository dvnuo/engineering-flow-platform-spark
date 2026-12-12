// Package voice runs the native recognizer in a separate instance of Spark.
// Local pipes carry only model paths, PCM and draft text, never a Portal token.
// A decoder abort, stall or broken model must not take down a conversation.
package voice

import (
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"time"

	"engineering-flow-platform-spark/internal/voice/native"
	"engineering-flow-platform-spark/internal/voicemodels"
)

const WorkerArg = "--spark-voice-worker"

type Result = native.Result

type reply struct {
	Result
	Error string `json:"error,omitempty"`
}

func pcm(data []byte) ([]float32, error) {
	if len(data) == 0 || len(data)%2 != 0 || len(data) > 16000 {
		return nil, errors.New("invalid speech frame")
	}
	samples := make([]float32, len(data)/2)
	for i := range samples {
		samples[i] = float32(int16(binary.LittleEndian.Uint16(data[i*2:]))) / 32768
	}
	return samples, nil
}

// RunWorker is reached before Wails startup. An empty packet finishes the
// last utterance. Loss of the desktop's pipe ends recognition immediately.
func RunWorker(input io.Reader, output io.Writer) int {
	in, out := json.NewDecoder(input), json.NewEncoder(output)
	var paths voicemodels.Paths
	if in.Decode(&paths) != nil {
		return 1
	}
	engine, err := native.Open(paths)
	if err != nil {
		_ = out.Encode(reply{Error: err.Error()})
		return 1
	}
	defer engine.Close()
	if out.Encode(reply{}) != nil {
		return 1
	}
	for {
		var packet []byte
		if in.Decode(&packet) != nil {
			return 1
		}
		var samples []float32
		finish := len(packet) == 0
		if !finish {
			samples, err = pcm(packet)
			if err != nil {
				return 1
			}
		}
		result, err := engine.Accept(samples, finish)
		if err != nil {
			_ = out.Encode(reply{Error: err.Error()})
			return 1
		}
		if out.Encode(reply{Result: result}) != nil {
			return 1
		}
		if finish {
			return 0
		}
	}
}

// Process is used sequentially by the controller. Context cancellation also
// terminates the worker while a request is blocked inside native inference.
type Process struct {
	cmd    *exec.Cmd
	cancel context.CancelFunc
	input  *json.Encoder
	output *json.Decoder
}

func Start(ctx context.Context, paths voicemodels.Paths) (*Process, error) {
	exe, err := os.Executable()
	if err != nil {
		return nil, err
	}
	return start(ctx, paths, exe, WorkerArg)
}

func start(ctx context.Context, paths voicemodels.Paths, exe string, args ...string) (*Process, error) {
	ctx, cancel := context.WithCancel(ctx)
	cmd := exec.CommandContext(ctx, exe, args...)
	hide(cmd)
	in, err := cmd.StdinPipe()
	if err != nil {
		cancel()
		return nil, err
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		cancel()
		in.Close()
		return nil, err
	}
	if err = cmd.Start(); err != nil {
		cancel()
		in.Close()
		out.Close()
		return nil, err
	}
	p := &Process{cmd: cmd, cancel: cancel, input: json.NewEncoder(in), output: json.NewDecoder(out)}
	if _, err = p.request(paths, 90*time.Second); err != nil {
		p.Close()
		return nil, err
	}
	return p, nil
}

func (p *Process) request(payload any, timeout time.Duration) (Result, error) {
	timer := time.AfterFunc(timeout, p.cancel)
	defer timer.Stop()
	var r reply
	if p.input.Encode(payload) != nil || p.output.Decode(&r) != nil {
		return Result{}, errors.New("the local speech recognizer stopped")
	}
	if r.Error != "" {
		return Result{}, errors.New(r.Error)
	}
	return r.Result, nil
}

func (p *Process) Audio(encoded string) (Result, error) {
	// JSON []byte is base64. Validate and pass through without retaining audio.
	if len(encoded) == 0 || len(encoded) > base64.StdEncoding.EncodedLen(16000) {
		return Result{}, errors.New("invalid speech frame")
	}
	data, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil || len(data) == 0 || len(data)%2 != 0 || len(data) > 16000 {
		return Result{}, errors.New("invalid speech frame")
	}
	return p.request(data, 30*time.Second)
}

func (p *Process) Finish() (Result, error) { return p.request([]byte{}, 30*time.Second) }

func (p *Process) Close() {
	p.cancel()
	_ = p.cmd.Wait()
}
