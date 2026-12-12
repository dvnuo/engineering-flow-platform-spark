package voicemodels

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"

	"engineering-flow-platform-spark/internal/portalapi"
)

// TestPublishedVoiceResources exercises the actual output of tools/voiceassets
// when SPARK_VOICE_RESOURCES names its folder. Set SPARK_VOICE_CACHE to a new
// or empty directory to keep the models there for a recognizer test.
func TestPublishedVoiceResources(t *testing.T) {
	dir := os.Getenv("SPARK_VOICE_RESOURCES")
	if dir == "" {
		t.Skip("set SPARK_VOICE_RESOURCES to a voice release directory")
	}
	data, err := os.ReadFile(filepath.Join(dir, "resources.json"))
	if err != nil {
		t.Fatal(err)
	}
	var release struct {
		Version string
		Files   []struct {
			ID, Name, SHA256 string
			Size             int64
		}
	}
	if err := json.Unmarshal(data, &release); err != nil {
		t.Fatal(err)
	}
	var offered []Resource
	targets := map[string]string{}
	for _, item := range release.Files {
		if files[item.ID] == nil || item.Name != item.ID+".zip" {
			t.Fatalf("unexpected resource %q", item.Name)
		}
		url := "/api/desktop/resources/" + item.ID + "?sha256=" + item.SHA256
		targets[url] = filepath.Join(dir, item.Name)
		offered = append(offered, Resource{ID: item.ID, Version: release.Version, Size: item.Size, SHA256: item.SHA256, URL: url})
	}
	var downloads atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.Header.Get("Authorization") != "Bearer session" {
			http.Error(w, "no sign-in", http.StatusUnauthorized)
			return
		}
		if r.URL.Path == "/api/desktop/profile" {
			_ = json.NewEncoder(w).Encode(map[string]any{"resources": offered})
			return
		}
		path, ok := targets[r.URL.RequestURI()]
		if !ok {
			http.NotFound(w, r)
			return
		}
		downloads.Add(1)
		http.ServeFile(w, r, path)
	}))
	defer server.Close()
	client := portalapi.Client{HTTP: server.Client(), Session: portalapi.Session{Portal: server.URL, Token: "session"}}
	var profile struct{ Resources []Resource }
	if err := client.Profile(t.Context(), &profile); err != nil {
		t.Fatal(err)
	}
	root := os.Getenv("SPARK_VOICE_CACHE")
	if root == "" {
		root = t.TempDir()
	} else if entries, err := os.ReadDir(root); len(entries) > 0 || err != nil && !os.IsNotExist(err) {
		t.Fatalf("SPARK_VOICE_CACHE must be a new or empty directory: %s", root)
	}
	c := New(root)
	for _, mode := range []string{Standard, Accurate, Accurate} {
		if err := c.Prepare(t.Context(), mode, client, profile.Resources, nil); err != nil {
			t.Fatalf("%s: %v", mode, err)
		}
		if int(downloads.Load()) != len(parts[mode]) {
			t.Fatalf("%s: %d downloads", mode, downloads.Load())
		}
	}
	server.Close()
	paths, err := New(root).Paths(Accurate)
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("offline model files: %+v", paths)
}
