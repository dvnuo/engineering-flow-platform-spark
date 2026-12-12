// Package voicemodels installs data files for local dictation. A single small
// index selects complete sets of models. It never holds a Portal credential.
package voicemodels

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"engineering-flow-platform-spark/internal/portalapi"
)

const (
	Standard    = "standard"
	Accurate    = "accurate"
	vad         = "voice-vad"
	para        = "voice-paraformer"
	sense       = "voice-sensevoice"
	maxDownload = 1 << 30
)

var (
	parts = map[string][]string{
		Standard: {vad, para},
		Accurate: {vad, para, sense},
	}
	// Exact names in a flat data-only zip, with unpacked limits per file.
	files = map[string]map[string]int64{
		vad:   {"silero_vad.onnx": 32 << 20},
		para:  {"encoder.int8.onnx": 512 << 20, "decoder.int8.onnx": 256 << 20, "tokens.txt": 8 << 20},
		sense: {"model.int8.onnx": 512 << 20, "tokens.txt": 8 << 20},
	}
	digest = regexp.MustCompile("^[0-9a-f]{64}$")
	folder = regexp.MustCompile("^voice-(vad|paraformer|sensevoice)-[0-9]+$")
)

// Resource is one optional file listed in the signed-in desktop profile.
type Resource struct {
	ID      string `json:"id"`
	Version string `json:"version"`
	Size    int64  `json:"size"`
	SHA256  string `json:"sha256"`
	URL     string `json:"url"`
}

type ModeStatus struct {
	Installed bool  `json:"installed"`
	Bytes     int64 `json:"bytes"`            // still to fetch, or -1 if neither installed nor on offer
	Update    bool  `json:"update,omitempty"` // a new selection can reuse every file and need no bytes
}

type Status struct {
	SignedIn    bool       `json:"signedIn"`
	Available   bool       `json:"available"`
	Standard    ModeStatus `json:"standard"`
	Accurate    ModeStatus `json:"accurate"`
	Downloading bool       `json:"downloading"`
	Done        int64      `json:"done"`
	Total       int64      `json:"total"`
}

type Paths struct {
	VAD, Encoder, Decoder, Tokens string
	SenseModel, SenseTokens       string
}

// Each set pins its own dependencies. A standard-only update must not change
// the files used by a previously installed accurate mode.
type selection map[string]installed
type index map[string]selection
type installed struct {
	SHA256 string
	Dir    string
	Files  map[string]stamp
}
type stamp struct {
	Size, Modified int64
}

type Cache struct {
	root        string
	mu          sync.Mutex
	current     index
	busy        bool
	done, total int64
}

func New(root string) *Cache {
	dir, err := filepath.Abs(root)
	if err != nil || root == "" {
		return &Cache{}
	}
	c := &Cache{root: dir}
	name := filepath.Join(dir, "current.json")
	if info, err := os.Lstat(name); err == nil && info.Mode().IsRegular() && info.Size() <= 32<<10 {
		var current index
		if b, err := os.ReadFile(name); err == nil && json.Unmarshal(b, &current) == nil {
			c.current = current
		}
	}
	return c
}

func (c *Cache) ready(id string, p installed) bool {
	if !digest.MatchString(p.SHA256) || !folder.MatchString(p.Dir) || !strings.HasPrefix(p.Dir, id+"-") {
		return false
	}
	dir := filepath.Join(c.root, p.Dir)
	if info, err := os.Lstat(dir); err != nil || !info.IsDir() {
		return false
	}
	for name, limit := range files[id] {
		s := p.Files[name]
		info, err := os.Lstat(filepath.Join(dir, name))
		if err != nil || !info.Mode().IsRegular() || s.Size <= 0 || s.Size > limit ||
			info.Size() != s.Size || info.ModTime().UnixNano() != s.Modified {
			return false
		}
	}
	return true
}

func (c *Cache) installed(mode string) bool {
	for _, id := range parts[mode] {
		if !c.ready(id, c.current[mode][id]) {
			return false
		}
	}
	return len(parts[mode]) != 0
}

func (c *Cache) Paths(mode string) (Paths, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.installed(mode) {
		return Paths{}, errors.New("the voice models for this mode are not installed")
	}
	file := func(id, name string) string { return filepath.Join(c.root, c.current[mode][id].Dir, name) }
	p := Paths{
		VAD: file(vad, "silero_vad.onnx"), Encoder: file(para, "encoder.int8.onnx"),
		Decoder: file(para, "decoder.int8.onnx"), Tokens: file(para, "tokens.txt"),
	}
	if mode == Accurate {
		p.SenseModel, p.SenseTokens = file(sense, "model.int8.onnx"), file(sense, "tokens.txt")
	}
	return p, nil
}

// No names from unknown resource kinds can become paths or download targets.
func offer(resources []Resource, id string) (Resource, bool) {
	var found Resource
	for _, r := range resources {
		if r.ID != id {
			continue
		}
		if found.ID != "" || r.Size <= 0 || r.Size > maxDownload || r.Version == "" ||
			!digest.MatchString(r.SHA256) || r.URL != "/api/desktop/resources/"+id+"?sha256="+r.SHA256 {
			return Resource{}, false
		}
		found = r
	}
	return found, found.ID != ""
}

type plan struct {
	reuse  selection
	need   []Resource
	total  int64
	change bool
}

// plan runs under mu. The two modes can share immutable files.
func (c *Cache) plan(mode string, resources []Resource) (plan, bool) {
	p := plan{reuse: selection{}}
	var version string
	for _, id := range parts[mode] {
		r, ok := offer(resources, id)
		if !ok || version != "" && version != r.Version {
			return plan{}, false
		}
		version = r.Version
		for _, set := range []selection{c.current[Standard], c.current[Accurate]} {
			if part := set[id]; part.SHA256 == r.SHA256 && c.ready(id, part) {
				p.reuse[id] = part
				break
			}
		}
		if _, reused := p.reuse[id]; !reused {
			p.need = append(p.need, r)
			p.total += r.Size
		}
		if p.reuse[id].Dir == "" || p.reuse[id].Dir != c.current[mode][id].Dir {
			p.change = true
		}
	}
	return p, len(parts[mode]) != 0
}

func (c *Cache) Status(resources []Resource, signedIn bool) Status {
	c.mu.Lock()
	defer c.mu.Unlock()
	if !signedIn {
		resources = nil
	}
	state := func(mode string) (ModeStatus, bool) {
		p, available := c.plan(mode, resources)
		s := ModeStatus{Installed: c.installed(mode), Bytes: p.total}
		s.Update = s.Installed && p.change
		if !available && !s.Installed {
			s.Bytes = -1
		}
		return s, available
	}
	st := Status{SignedIn: signedIn, Downloading: c.busy, Done: c.done, Total: c.total}
	st.Standard, st.Available = state(Standard)
	st.Accurate, _ = state(Accurate)
	return st
}

func (c *Cache) begin(mode string, client portalapi.Client, resources []Resource) (plan, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.busy {
		return plan{}, errors.New("a voice model download is already in progress")
	}
	if c.root == "" || len(parts[mode]) == 0 {
		return plan{}, errors.New("invalid voice model folder or mode")
	}
	p, ok := c.plan(mode, resources)
	if !ok || client.Token == "" {
		if c.installed(mode) {
			return plan{}, nil // usable offline
		}
		if client.Token == "" {
			return plan{}, portalapi.ErrSignedOut
		}
		return plan{}, errors.New("the Portal does not offer all the required voice models")
	}
	if !p.change {
		return plan{}, nil
	}
	c.busy, c.done, c.total = true, 0, p.total
	return p, nil
}

// Prepare installs a complete set, or leaves the previous selection untouched.
// Preparing accurate mode also makes the standard mode available.
func (c *Cache) Prepare(ctx context.Context, mode string, client portalapi.Client, resources []Resource, progress func(done, total int64)) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	p, err := c.begin(mode, client, resources)
	if err != nil || p.reuse == nil {
		return err
	}
	defer func() {
		c.mu.Lock()
		c.busy, c.done, c.total = false, 0, 0
		c.mu.Unlock()
	}()
	if err := os.MkdirAll(c.root, 0o700); err != nil {
		return err
	}
	var pending []string
	defer func() {
		for _, dir := range pending {
			_ = os.RemoveAll(dir)
		}
	}()
	var done int64
	var last time.Time
	report := func(n int64) {
		done = min(done+n, p.total)
		c.mu.Lock()
		c.done = done
		c.mu.Unlock()
		if progress != nil && (done == p.total || time.Since(last) >= 150*time.Millisecond) {
			last = time.Now()
			progress(done, p.total)
		}
	}
	report(0)
	for _, r := range p.need {
		dir, err := os.MkdirTemp(c.root, r.ID+"-")
		if err != nil {
			return err
		}
		pending = append(pending, dir)
		pack, err := download(ctx, client, r, dir, report)
		if err != nil {
			return fmt.Errorf("%s: %w", r.ID, err)
		}
		p.reuse[r.ID] = pack
	}
	if err := c.commit(ctx, mode, p.reuse); err != nil {
		return err
	}
	pending = nil
	return nil
}

func (c *Cache) commit(ctx context.Context, mode string, set selection) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	next := index{Standard: {vad: set[vad], para: set[para]}, Accurate: c.current[Accurate]}
	if mode == Accurate {
		next[Accurate] = set
	}
	data, err := json.Marshal(next)
	if err != nil {
		return err
	}
	f, err := os.CreateTemp(c.root, ".current-")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(data)
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if err := os.Rename(f.Name(), filepath.Join(c.root, "current.json")); err != nil {
		return err
	}
	c.current = next
	// Drop only our own unselected directories, including interrupted installs.
	keep := map[string]bool{}
	for _, mode := range next {
		for _, part := range mode {
			keep[part.Dir] = true
		}
	}
	entries, _ := os.ReadDir(c.root)
	for _, e := range entries {
		if e.IsDir() && folder.MatchString(e.Name()) && !keep[e.Name()] {
			_ = os.RemoveAll(filepath.Join(c.root, e.Name()))
		}
	}
	return nil
}
