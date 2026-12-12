package desktop

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"

	"engineering-flow-platform-spark/internal/hosttools"
	"engineering-flow-platform-spark/internal/portalapi"
	"engineering-flow-platform-spark/internal/voice"
	"engineering-flow-platform-spark/internal/voicemodels"
)

type voiceState struct {
	mu       sync.Mutex
	portal   string
	cache    *voicemodels.Cache
	download *voiceDownload
	active   *dictation
}

type voiceDownload struct{ cancel context.CancelFunc }

type dictation struct {
	id      string
	cancel  context.CancelFunc
	mu      sync.Mutex // serialize audio, startup, flush and teardown
	process *voice.Process
	idle    *time.Timer
}

func (d *dictation) close() {
	d.cancel()
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.idle != nil {
		d.idle.Stop()
	}
	if d.process != nil {
		d.process.Close()
		d.process = nil
	}
}

func (v *voiceState) reset() {
	v.mu.Lock()
	if v.download != nil {
		v.download.cancel()
		v.download = nil
	}
	d := v.active
	v.active = nil
	v.cache = nil
	v.mu.Unlock()
	if d != nil {
		d.close()
	}
}

func (a *App) voiceSource() (*voicemodels.Cache, portalapi.Client, []voicemodels.Resource, bool) {
	client, resources, signedIn := a.toolbox().VoiceResources()
	v := &a.voice
	v.mu.Lock()
	defer v.mu.Unlock()
	if v.cache == nil || v.portal != client.Portal {
		root, err := os.UserCacheDir()
		if err != nil {
			root = a.main.Dir()
		}
		name := fmt.Sprintf("%x", sha256.Sum256([]byte(client.Portal)))
		v.cache = voicemodels.New(filepath.Join(root, "Spark", "resources", name))
		v.portal = client.Portal
	}
	return v.cache, client, resources, signedIn
}

func (a *App) VoiceStatus() voicemodels.Status {
	c, _, r, signed := a.voiceSource()
	return c.Status(r, signed)
}

func (a *App) VoiceVocabulary() hosttools.VoiceVocabulary {
	return a.toolbox().VoiceVocabulary()
}

// PrepareVoice is the only operation allowed to fetch speech resources.
// Microphone permission and start are separate actions, even after success.
func (a *App) PrepareVoice(mode string) error {
	c, client, r, signed := a.voiceSource()
	v := &a.voice
	v.mu.Lock()
	if v.cache != c || v.download != nil || v.active != nil {
		v.mu.Unlock()
		return errors.New("voice input is busy")
	}
	ctx, cancel := context.WithCancel(context.Background())
	job := &voiceDownload{cancel: cancel}
	v.download = job
	v.mu.Unlock()
	notify := func() {
		v.mu.Lock()
		live := v.download == job
		v.mu.Unlock()
		if live {
			a.emit("voice:status", c.Status(r, signed))
		}
	}
	err := c.Prepare(ctx, mode, client, r, func(int64, int64) { notify() })
	cancel()
	v.mu.Lock()
	live := v.download == job
	if live {
		v.download = nil
	}
	v.mu.Unlock()
	if live {
		a.emit("voice:status", a.VoiceStatus())
	}
	return err
}

func (a *App) CancelVoiceDownload() {
	v := &a.voice
	v.mu.Lock()
	defer v.mu.Unlock()
	if v.download != nil {
		v.download.cancel()
	}
}

func (a *App) StartVoice(mode, session string) error {
	if session == "" || len(session) > 128 {
		return errors.New("invalid voice session")
	}
	c, _, _, _ := a.voiceSource()
	v := &a.voice
	v.mu.Lock()
	if v.cache != c || v.active != nil || v.download != nil {
		v.mu.Unlock()
		return errors.New("voice input is busy")
	}
	paths, err := c.Paths(mode)
	if err != nil {
		v.mu.Unlock()
		return err
	}
	ctx, cancel := context.WithCancel(context.Background())
	d := &dictation{id: session, cancel: cancel}
	d.mu.Lock()
	v.active = d
	v.mu.Unlock()
	d.process, err = voice.Start(ctx, paths)
	// A reloaded page can lose its stop handler. Even silence produces frames.
	if err == nil {
		d.idle = time.AfterFunc(time.Minute, func() { v.end(d) })
	}
	d.mu.Unlock()
	if err != nil {
		v.end(d)
	}
	return err
}

func (v *voiceState) session(id string) *dictation {
	v.mu.Lock()
	defer v.mu.Unlock()
	if v.active != nil && v.active.id == id {
		return v.active
	}
	return nil
}

func (v *voiceState) end(d *dictation) {
	v.mu.Lock()
	if v.active == d {
		v.active = nil
	}
	v.mu.Unlock()
	d.close()
}

func (a *App) VoiceAudio(session, pcmBase64 string) (voice.Result, error) {
	d := a.voice.session(session)
	if d == nil {
		return voice.Result{}, errors.New("voice session ended")
	}
	d.mu.Lock()
	if d.process == nil {
		d.mu.Unlock()
		return voice.Result{}, errors.New("voice session ended")
	}
	d.idle.Reset(time.Minute)
	result, err := d.process.Audio(pcmBase64)
	d.mu.Unlock()
	if err != nil {
		a.voice.end(d)
	}
	return result, err
}

func (a *App) StopVoice(session string) (voice.Result, error) {
	d := a.voice.session(session)
	if d == nil {
		return voice.Result{}, nil
	}
	defer a.voice.end(d)
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.process == nil {
		return voice.Result{}, nil
	}
	d.idle.Stop()
	return d.process.Finish()
}
