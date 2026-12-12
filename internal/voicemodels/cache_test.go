package voicemodels

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"

	"engineering-flow-platform-spark/internal/portalapi"
)

func archive(t *testing.T, payload string, perm os.FileMode, names ...string) []byte {
	t.Helper()
	var b bytes.Buffer
	z := zip.NewWriter(&b)
	for _, name := range names {
		h := &zip.FileHeader{Name: name, Method: zip.Store}
		h.SetMode(perm)
		w, err := z.CreateHeader(h)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = w.Write([]byte(payload)); err != nil {
			t.Fatal(err)
		}
	}
	if err := z.Close(); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func describe(id string, data []byte) Resource {
	h := fmt.Sprintf("%x", sha256.Sum256(data))
	return Resource{ID: id, Version: "1.0", Size: int64(len(data)), SHA256: h, URL: "/api/desktop/resources/" + id + "?sha256=" + h}
}

// Prefix on the base address exercises Portal installations behind a proxy.
// The immutable catalogue and Server requests are safe to use concurrently.
func portal(t *testing.T, payload string, corrupt string) (portalapi.Client, []Resource, *atomic.Int32) {
	t.Helper()
	data := map[string][]byte{}
	var offers []Resource
	for _, id := range []string{vad, para, sense} {
		var names []string
		for name := range files[id] {
			names = append(names, name)
		}
		slices.Sort(names)
		b := archive(t, payload, 0o755, names...)
		r := describe(id, b)
		if id == corrupt {
			b[len(b)/2] ^= 0xff
		}
		offers = append(offers, r)
		data["/efp"+r.URL] = b
	}
	hits := &atomic.Int32{}
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		b, ok := data[r.URL.RequestURI()]
		if !ok || r.Method != http.MethodGet || r.Header.Get("Authorization") != "Bearer signed" {
			http.Error(w, "unexpected request", 400)
			return
		}
		_, _ = w.Write(b)
	}))
	t.Cleanup(s.Close)
	client := portalapi.Client{HTTP: s.Client(), Session: portalapi.Session{Portal: s.URL + "/efp", Token: "signed"}}
	return client, offers, hits
}

func TestSelectInstallAndReuse(t *testing.T) {
	ctx := t.Context()
	c := New(t.TempDir())
	client, offers, hits := portal(t, "initial", "")
	standard := offers[0].Size + offers[1].Size
	status := c.Status(offers, true)
	if !status.Available || status.Standard.Installed || status.Standard.Bytes != standard || status.Accurate.Bytes != standard+offers[2].Size {
		t.Fatalf("before install: %+v", status)
	}
	if st := c.Status(offers[:2], true); !st.Available || st.Accurate.Bytes != -1 {
		t.Fatalf("no second pass offered: %+v", st)
	}
	if st := c.Status(offers, false); st.Available || st.Standard.Bytes != -1 {
		t.Fatalf("signed out: %+v", st)
	}
	if hits.Load() != 0 {
		t.Fatal("checking the sizes downloaded models")
	}
	var last int64
	err := c.Prepare(ctx, Standard, client, offers, func(done, total int64) {
		st := c.Status(offers, true)
		if total != standard || done < last || done > total || !st.Downloading || st.Done != done || st.Total != total {
			t.Errorf("progress: %+v", st)
		}
		last = done
	})
	if err != nil || last != standard || hits.Load() != 2 {
		t.Fatalf("install: %v, %d bytes, hits %d", err, last, hits.Load())
	}
	std, err := c.Paths(Standard)
	if err != nil || std.SenseModel != "" || std.SenseTokens != "" {
		t.Fatalf("standard: %v, %v", std, err)
	}
	if _, err := c.Paths(Accurate); err == nil {
		t.Fatal("accurate prematurely available")
	}
	c = New(c.root)
	if st := c.Status(offers, true); st.Downloading || !st.Standard.Installed || st.Standard.Bytes != 0 || st.Accurate.Bytes != offers[2].Size {
		t.Fatalf("reopened: %+v", st)
	}
	if err := c.Prepare(ctx, Accurate, client, offers, nil); err != nil {
		t.Fatal(err)
	}
	both, err := c.Paths(Accurate)
	if err != nil || both.Encoder != std.Encoder || both.VAD != std.VAD {
		t.Fatalf("not reused: %+v / %+v: %v", std, both, err)
	}
	for _, path := range []string{both.VAD, both.Encoder, both.Decoder, both.Tokens, both.SenseModel, both.SenseTokens} {
		info, err := os.Stat(path)
		if err != nil || !filepath.IsAbs(path) || info.Mode()&0o111 != 0 {
			t.Errorf("not a regular non-executable model file: %q %v", path, err)
		}
	}
	for i := range offers {
		offers[i].Version = "1.1"
	}
	if err := c.Prepare(ctx, Accurate, client, offers, nil); err != nil || hits.Load() != 3 {
		t.Fatalf("unchanged hashes: %v (%d requests)", err, hits.Load())
	}
	if err := c.Prepare(ctx, Accurate, portalapi.Client{}, nil, nil); err != nil {
		t.Fatal(err)
	}
	if st := c.Status(nil, false); st.SignedIn || st.Available || !st.Standard.Installed || !st.Accurate.Installed || st.Accurate.Bytes != 0 {
		t.Fatalf("offline: %+v", st)
	}
	if err := os.Remove(both.SenseTokens); err != nil {
		t.Fatal(err)
	}
	if st := c.Status(offers, true); !st.Standard.Installed || st.Accurate.Installed || st.Accurate.Bytes != offers[2].Size {
		t.Fatalf("damaged: %+v", st)
	}
	if err := c.Prepare(ctx, Accurate, client, offers, nil); err != nil || hits.Load() != 4 {
		t.Fatalf("repair: %v (%d requests)", err, hits.Load())
	}
}

func TestWholeSetOrNothing(t *testing.T) {
	ctx := t.Context()
	c := New(t.TempDir())
	client, offers, _ := portal(t, "old", "")
	if err := c.Prepare(ctx, Accurate, client, offers, nil); err != nil {
		t.Fatal(err)
	}
	old, _ := c.Paths(Accurate)
	bad, update, hits := portal(t, "new", sense)
	if st := c.Status(update, true); !st.Accurate.Installed || st.Accurate.Bytes <= 0 {
		t.Fatalf("update unavailable: %+v", st)
	}
	if err := c.Prepare(ctx, Accurate, bad, update, nil); err == nil || !strings.Contains(err.Error(), "checksum") || hits.Load() != 3 {
		t.Fatalf("expected checksum failure after last download, got %v", err)
	}
	if restored, err := New(c.root).Paths(Accurate); err != nil || restored != old {
		t.Fatalf("lost installed set: %v %v", restored, err)
	}
	if dirs, err := os.ReadDir(c.root); err != nil || len(dirs) != 4 {
		t.Fatalf("incomplete files left: %v %v", dirs, err)
	}
	next, catalog, _ := portal(t, "new", "")
	if err := c.Prepare(ctx, Standard, next, catalog, nil); err != nil {
		t.Fatal(err)
	}
	if p, err := c.Paths(Standard); err != nil || p.Encoder == old.Encoder {
		t.Fatalf("not updated: %v %v", p, err)
	}
	if p, err := c.Paths(Accurate); err != nil || p != old {
		t.Fatalf("standard update changed accurate dependencies: %v %v", p, err)
	}
	// A release can update the first pass and leave the second unchanged.
	mixed := slices.Clone(catalog)
	mixed[2] = offers[2]
	if st := c.Status(mixed, true).Accurate; !st.Update || !st.Installed || st.Bytes != 0 {
		t.Fatalf("cached update not offered: %+v", st)
	}
	if err := c.Prepare(ctx, Accurate, next, mixed, nil); err != nil {
		t.Fatal(err)
	}
	if p, err := c.Paths(Accurate); err != nil || p.Encoder == old.Encoder || p.SenseModel != old.SenseModel {
		t.Fatalf("cached update: %v %v", p, err)
	}
	if err := c.Prepare(ctx, Accurate, next, catalog, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(old.Encoder); !os.IsNotExist(err) {
		t.Fatalf("orphan not removed: %v", err)
	}
}

func TestCancelAndBusy(t *testing.T) {
	c := New(t.TempDir())
	client, offers, _ := portal(t, "new", "")
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	started := make(chan struct{})
	release := make(chan struct{})
	done := make(chan error, 1)
	go func() {
		done <- c.Prepare(ctx, Standard, client, offers, func(n, total int64) {
			if n == total {
				close(started)
				<-release
			}
		})
	}()
	select {
	case <-started:
	case err := <-done:
		t.Fatalf("unexpected early return: %v", err)
	}
	err := c.Prepare(t.Context(), Accurate, client, offers, nil)
	cancel()
	close(release)
	if err == nil {
		t.Fatal("concurrent prepare succeeded")
	}
	if err := <-done; !errors.Is(err, context.Canceled) {
		t.Fatalf("cancel: %v", err)
	}
	if st := c.Status(offers, true); st.Downloading || st.Standard.Installed {
		t.Fatalf("partial install: %+v", st)
	}
	if entries, err := os.ReadDir(c.root); err != nil || len(entries) != 0 {
		t.Fatalf("files left: %v %v", entries, err)
	}
}

func TestRejectMalformedOffersAndUnsafeArchives(t *testing.T) {
	c := New(t.TempDir())
	client, offers, hits := portal(t, "test", "")
	for _, change := range []func(*Resource){
		func(r *Resource) { r.Size = maxDownload + 1 },
		func(r *Resource) { r.Size = 0 },
		func(r *Resource) { r.URL = "https://external.invalid/" + r.ID },
		func(r *Resource) { r.URL = "/api/desktop/token" },
		func(r *Resource) { r.SHA256 = "../fake" },
		func(r *Resource) { r.ID = "../other" },
		func(r *Resource) { r.Version = "different" },
	} {
		broken := slices.Clone(offers)
		change(&broken[1])
		if c.Status(broken, true).Available || c.Prepare(t.Context(), Standard, client, broken, nil) == nil {
			t.Errorf("accepted %+v", broken[1])
		}
	}
	if c.Prepare(t.Context(), Standard, client, append(offers, offers[1]), nil) == nil {
		t.Fatal("accepted duplicate IDs")
	}
	if c.Prepare(t.Context(), "other", client, offers, nil) == nil {
		t.Fatal("unknown mode accepted")
	}
	if hits.Load() != 0 {
		t.Fatalf("invalid metadata caused %d requests", hits.Load())
	}
	for _, b := range [][]byte{
		archive(t, "data", 0o600, "../escape"),
		archive(t, "data", 0o600, "run.exe"),
		archive(t, "data", os.ModeSymlink|0o600, "silero_vad.onnx"),
		archive(t, "", 0o600, "silero_vad.onnx"),
		archive(t, "data", 0o600, "silero_vad.onnx", "run.exe"),
		archive(t, "data", 0o600, "tokens.txt", "tokens.txt", "encoder.int8.onnx"),
	} {
		dir := t.TempDir()
		name := filepath.Join(dir, "test.zip")
		if err := os.WriteFile(name, b, 0o600); err != nil {
			t.Fatal(err)
		}
		id := vad
		if bytes.Contains(b, []byte("tokens.txt")) {
			id = para
		}
		if _, err := unpack(t.Context(), Resource{ID: id}, name, dir); err == nil {
			t.Error("accepted unsafe archive")
		}
	}
}

func TestNoRedirectAndExpiredToken(t *testing.T) {
	c := New(t.TempDir())
	client, offers, _ := portal(t, "test", "")
	wrong := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { t.Error("followed redirect") }))
	defer wrong.Close()
	for _, code := range []int{302, 401, 426} {
		s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Location", wrong.URL)
			w.WriteHeader(code)
		}))
		client.Portal = s.URL
		ended := false
		client.Ended = func(context.Context) { ended = true }
		err := c.Prepare(t.Context(), Standard, client, offers, nil)
		s.Close()
		if err == nil || ended != (code != 302) {
			t.Errorf("HTTP %d ended %v: %v", code, ended, err)
		}
	}
}
