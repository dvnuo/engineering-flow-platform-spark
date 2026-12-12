package apps

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"
)

func TestManifestRejectsDirectoryAsEntry(t *testing.T) {
	const manifest = `{"name":"Notes","type":"spark"}`
	files, err := Open(zipOf(t, map[string]string{
		"efp-app.json":         manifest,
		"index.html/page.html": "nested",
	}))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := ReadManifest(files); err == nil {
		t.Fatal("accepted an implicit zip directory as the entry page")
	}
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "efp-app.json"), []byte(manifest), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(dir, "index.html"), 0o700); err != nil {
		t.Fatal(err)
	}
	if _, err := ReadManifest(FolderFS(dir)); err == nil {
		t.Fatal("accepted a local directory as the entry page")
	}
}

func TestSourceRemovalPreservesGrantsOnWriteFailure(t *testing.T) {
	for _, file := range []string{"grants.json", "sources.json"} {
		t.Run(file, func(t *testing.T) {
			s := NewStore(t.TempDir())
			src := Source{ID: "folder-notes", Folder: t.TempDir()}
			if _, err := s.SaveSource(src, nil, false); err != nil {
				t.Fatal(err)
			}
			if err := s.Allow(src.ID, "me", []string{"files"}); err != nil {
				t.Fatal(err)
			}
			if _, err := s.AddFolder(src.ID, Folder{ID: "one", Path: t.TempDir()}); err != nil {
				t.Fatal(err)
			}
			if err := s.Allow("other", "Alice", []string{"browser"}); err != nil {
				t.Fatal(err)
			}
			before, err := os.ReadFile(s.grantsPath())
			if err != nil {
				t.Fatal(err)
			}
			// Block one temporary file without depending on platform-specific permissions.
			if err := os.Mkdir(filepath.Join(s.dir, file+".tmp"), 0o700); err != nil {
				t.Fatal(err)
			}
			if err := s.RemoveSource(src.ID); err == nil {
				t.Fatal("removal succeeded despite a failed write")
			}
			if list, err := s.Sources(); err != nil || len(list) != 1 || list[0].ID != src.ID {
				t.Fatalf("source lost: %+v, %v", list, err)
			}
			if after, err := os.ReadFile(s.grantsPath()); err != nil || !bytes.Equal(before, after) {
				t.Fatalf("grants changed: %s, %v", after, err)
			}
		})
	}
}

func TestInvalidGrantsAreNeverUsedOrOverwritten(t *testing.T) {
	s := NewStore(t.TempDir())
	src := Source{ID: "folder-notes", Folder: t.TempDir()}
	if _, err := s.SaveSource(src, nil, false); err != nil {
		t.Fatal(err)
	}
	for _, raw := range []string{`null`, `{`, `{"folder-notes":{"owner":"me"},"other":{"permissions":1}}`} {
		if err := os.WriteFile(s.grantsPath(), []byte(raw), 0o600); err != nil {
			t.Fatal(err)
		}
		if _, ok := s.Grant(src.ID); ok {
			t.Fatalf("used a partially read grant in %s", raw)
		}
		if s.Allow(src.ID, "me", nil) == nil || s.Forget(src.ID) == nil || s.RemoveSource(src.ID) == nil {
			t.Fatalf("accepted invalid grants: %s", raw)
		}
		if _, err := s.AddFolder(src.ID, Folder{ID: "one", Path: t.TempDir()}); err == nil {
			t.Fatal("added a folder to invalid grants")
		}
		if after, err := os.ReadFile(s.grantsPath()); err != nil || string(after) != raw {
			t.Fatalf("overwrote grants: %s, %v", after, err)
		}
	}
	if list, err := s.Sources(); err != nil || len(list) != 1 || list[0].ID != src.ID {
		t.Fatalf("source lost: %+v, %v", list, err)
	}
}
