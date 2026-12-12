package desktop

import (
	"context"
	"testing"
)

func TestVoiceSessionIsolation(t *testing.T) {
	a := &App{}
	ctx, cancel := context.WithCancel(context.Background())
	d := &dictation{id: "active", cancel: cancel}
	a.voice.active = d
	if _, err := a.VoiceAudio("other", "AAE="); err == nil {
		t.Fatal("accepted audio for another conversation")
	}
	if _, err := a.StopVoice("other"); err != nil || a.voice.session("active") != d {
		t.Fatal("late stop affected current session")
	}
	if err := a.StartVoice("standard", ""); err == nil {
		t.Fatal("empty session accepted")
	}
	a.voice.reset()
	if ctx.Err() == nil || a.voice.session("active") != nil {
		t.Fatal("session survived reset")
	}
	if _, err := a.StopVoice("active"); err != nil {
		t.Fatal(err)
	}
}

func TestVoiceResetRetiresDownloadAndRecognition(t *testing.T) {
	transfer, cancelTransfer := context.WithCancel(context.Background())
	stream, cancelStream := context.WithCancel(context.Background())
	a := &App{}
	a.voice.download = &voiceDownload{cancel: cancelTransfer}
	a.voice.active = &dictation{id: "old-window", cancel: cancelStream}
	a.voice.reset()
	if stream.Err() == nil || transfer.Err() == nil || a.voice.download != nil || a.voice.active != nil {
		t.Fatal("Portal switch left work active")
	}
}

func TestVoiceCancelDownload(t *testing.T) {
	a := &App{}
	ctx, cancel := context.WithCancel(context.Background())
	a.voice.download = &voiceDownload{cancel: cancel}
	a.CancelVoiceDownload()
	if ctx.Err() == nil {
		t.Fatal("download did not stop")
	}
	a.voice.reset()
	a.CancelVoiceDownload()
}
