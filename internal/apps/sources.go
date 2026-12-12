package apps

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

// Source is an app the member added on this computer. A folder is read in
// place. A GitHub snapshot is kept separately from bundles pruned by the
// Portal. Never keep a connector credential or an arbitrary download URL.
type Source struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Folder string `json:"folder,omitempty"`
	Host   string `json:"host,omitempty"`
	Repo   string `json:"repo,omitempty"`
	RepoID int64  `json:"repoId,omitempty"`
	Ref    string `json:"ref,omitempty"`
	Dir    string `json:"dir,omitempty"`
	Commit string `json:"commit,omitempty"`
	Digest string `json:"digest,omitempty"`
}

func (s *Store) sourceIndex() string { return filepath.Join(s.dir, "sources.json") }
func (s *Store) snapshot(src Source) string {
	return filepath.Join(s.dir, "sources", src.ID+"-"+src.Digest+".zip")
}

func (s *Store) readSources() ([]Source, error) {
	data, err := os.ReadFile(s.sourceIndex())
	if errors.Is(err, os.ErrNotExist) {
		return []Source{}, nil
	}
	if err != nil {
		return nil, err
	}
	var list []Source
	if err := json.Unmarshal(data, &list); err != nil {
		return nil, err
	}
	for _, src := range list {
		if !ValidID(src.ID) || (src.Folder == "" && (!strings.HasPrefix(src.ID, "github-") || !shaPattern.MatchString(src.Digest))) ||
			(src.Folder != "" && (!strings.HasPrefix(src.ID, "folder-") || !filepath.IsAbs(src.Folder) || src.Digest != "")) {
			return nil, errors.New("invalid entry in Spark's list of apps on this computer")
		}
	}
	return list, nil
}

func (s *Store) Sources() ([]Source, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.readSources()
}

var ErrSourceGone = errors.New("this app is no longer on this computer")

// SourceFiles opens the version selected by the index, even when offline.
func (s *Store) SourceFiles(src Source) (fs.FS, error) {
	if src.Folder != "" {
		return FolderFS(src.Folder), nil
	}
	if !ValidID(src.ID) || !shaPattern.MatchString(src.Digest) {
		return nil, ErrSourceGone
	}
	data, err := os.ReadFile(s.snapshot(src))
	if err != nil {
		return nil, errors.New("the saved copy is missing; pull this app again from GitHub")
	}
	hash := sha256.Sum256(data)
	if hex.EncodeToString(hash[:]) != src.Digest {
		return nil, errors.New("the saved copy has changed; pull this app again from GitHub")
	}
	return Open(data)
}

// SaveSource switches to a verified snapshot only after both writes succeed.
// A failed pull, invalid app or failed index write leaves the old one usable.
func (s *Store) SaveSource(src Source, data []byte, updating bool) (Source, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	list, err := s.readSources()
	if err != nil {
		return Source{}, err
	}
	index := slices.IndexFunc(list, func(a Source) bool { return a.ID == src.ID })
	if index < 0 && updating {
		return Source{}, ErrSourceGone
	}
	if !ValidID(src.ID) {
		return Source{}, errors.New("invalid app identifier")
	}
	var old Source
	if index >= 0 {
		old = list[index]
		list = slices.Delete(list, index, index+1)
	}
	if src.Folder == "" {
		hash := sha256.Sum256(data)
		src.Digest = hex.EncodeToString(hash[:])
		if err := writeBytes(s.snapshot(src), data); err != nil {
			return Source{}, err
		}
	}
	if err := writeJSON(s.sourceIndex(), append([]Source{src}, list...)); err != nil {
		if src.Digest != "" && old.Digest != src.Digest {
			_ = os.Remove(s.snapshot(src))
		}
		return Source{}, err
	}
	if old.Digest != "" && old.Digest != src.Digest {
		_ = os.Remove(s.snapshot(old))
	}
	return src, nil
}

// RemoveSource unlinks the source and drops only Spark's own downloaded
// copy. The member's files, the remote repository and app data stay.
func (s *Store) RemoveSource(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	list, err := s.readSources()
	if err != nil {
		return err
	}
	i := slices.IndexFunc(list, func(a Source) bool { return a.ID == id })
	if i < 0 {
		return ErrSourceGone
	}
	src := list[i]
	grants, err := s.readGrants()
	if err != nil {
		return err
	}
	// Revoke before unlinking so a crash cannot leave a grant behind for
	// the next import. Restore it if the index write fails.
	previous, granted := grants[id]
	if granted {
		delete(grants, id)
		if err := s.writeGrants(grants); err != nil {
			return err
		}
	}
	if err := writeJSON(s.sourceIndex(), slices.Delete(list, i, i+1)); err != nil {
		if granted {
			grants[id] = previous
			return errors.Join(err, s.writeGrants(grants))
		}
		return err
	}
	if src.Digest != "" {
		_ = os.Remove(s.snapshot(src))
	}
	return nil
}
