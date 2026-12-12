package hosttools

import (
	"encoding/json"
	"testing"

	"engineering-flow-platform-spark/internal/portalapi"
)

func TestVoiceVocabulary(t *testing.T) {
	m := &Manager{portal: "https://first.test"}
	guest := m.VoiceVocabulary()
	if guest.Terms == nil || len(guest.Terms) != 0 || guest.Scope == "" {
		t.Fatal("signed-out profile must not reuse member terms")
	}
	m.sess = portalapi.Session{User: "alice", Token: "first", Portal: m.portal}
	alice := m.VoiceVocabulary()
	if alice.Scope == guest.Scope || alice.Terms != nil {
		t.Fatal("offline member should be able to reuse only their own cache")
	}
	m.sess.Token = "renewed"
	var profile Profile
	if err := json.Unmarshal([]byte(`{"voice_terms":[{"term":"DevCloud","aliases":["dev cloud"]},{"term":"Spark","aliases":[]}]}`), &profile); err != nil {
		t.Fatal(err)
	}
	m.profile = &profile
	v := m.VoiceVocabulary()
	if v.Scope != alice.Scope || len(v.Terms) != 2 || v.Terms[0].Term != "DevCloud" || v.Terms[1].Aliases == nil {
		t.Fatalf("unexpected terms %#v", v)
	}
	v.Terms[0].Aliases[0] = "changed"
	if m.profile.VoiceTerms[0].Aliases[0] != "dev cloud" {
		t.Fatal("changed stored profile through vocabulary")
	}
	m.profile = &Profile{}
	if got := m.VoiceVocabulary(); got.Terms == nil || len(got.Terms) != 0 {
		t.Fatal("a profile without terms must clear cached terms")
	}
	m.sess.User = "bob"
	if m.VoiceVocabulary().Scope == alice.Scope {
		t.Fatal("shared dictionary between members")
	}
	m.sess.User = "alice"
	m.portal = "https://second.test"
	if m.VoiceVocabulary().Scope == alice.Scope {
		t.Fatal("shared dictionary between portals")
	}
}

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
