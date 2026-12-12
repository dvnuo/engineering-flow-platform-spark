package hosttools

import (
	"encoding/json"
	"testing"

	"engineering-flow-platform-spark/internal/portalapi"
)

func TestVoiceResourcesBelongToTheCurrentSignIn(t *testing.T) {
	var p Profile
	if err := json.Unmarshal([]byte(`{"resources":[{"id":"voice-vad","version":"1","size":217,"sha256":"example","url":"/api/desktop/resources/voice-vad?sha256=example"}]}`), &p); err != nil {
		t.Fatal(err)
	}
	m := &Manager{portal: "https://portal.test", profile: &p}
	if c, list, signedIn := m.VoiceResources(); signedIn || len(list) != 0 || c.Portal != m.portal || c.Token != "" {
		t.Fatal("signed-out resource list")
	}
	m.sess = portalapi.Session{Token: "current", Portal: "https://portal.test"}
	c, list, signedIn := m.VoiceResources()
	if !signedIn || c.Session != m.sess || len(list) != 1 || list[0].ID != "voice-vad" || list[0].Size != 217 {
		t.Fatal("missing resource or session")
	}
	list[0].ID = "changed"
	if m.profile.Resources[0].ID != "voice-vad" {
		t.Fatal("profile mutated via returned slice")
	}
	m.outdated = true
	if _, list, signedIn := m.VoiceResources(); !signedIn || len(list) != 0 {
		t.Fatal("outdated version offered downloads")
	}
	m.outdated = false
	m.profile = &Profile{}
	if _, list, signedIn := m.VoiceResources(); !signedIn || len(list) != 0 {
		t.Fatal("missing optional resources ended sign-in")
	}
}
