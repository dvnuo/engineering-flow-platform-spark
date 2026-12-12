package apppublish

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"net/url"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
)

// PulledApp is one app directory at a fixed commit. Ref remembers the
// branch, tag or revision to look up the next time the member asks.
type PulledApp struct {
	RepoID int64  // immutable even when the name is reused by a different repository
	Repo   string // owner/name on the connector's host
	Ref    string
	Dir    string // relative to the repository root, "" for the root itself
	Commit string
	Files  []File
}

var (
	repositoryName = regexp.MustCompile(`^[a-zA-Z0-9_.-]+/[a-zA-Z0-9_.-]+$`)
	gitObjectID    = regexp.MustCompile(`^[0-9a-f]{40}$`)
)

// Only names are taken from a pasted URL. The destination and credentials
// always come from the connector. Never echo a possibly credentialed URL.
func (g *GitHub) pullRepository(repository string) (string, error) {
	name := strings.TrimSpace(repository)
	bad := fmt.Errorf("enter owner/repository or an HTTPS repository URL on %s, without credentials or a branch", g.Host)
	if strings.Contains(name, "://") {
		u, err := url.Parse(name)
		if err != nil || u.Scheme != "https" || u.User != nil || !strings.EqualFold(u.Host, g.Host) ||
			u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || u.RawPath != "" {
			return "", bad
		}
		name = strings.TrimPrefix(u.Path, "/")
	}
	name = strings.TrimSuffix(strings.TrimSuffix(name, "/"), ".git")
	if !repositoryName.MatchString(name) || !fs.ValidPath(name) {
		return "", bad
	}
	return name, nil
}

func validRef(ref string) bool {
	if !fs.ValidPath(ref) || ref == "." || strings.ContainsAny(ref, ` ~^:?*[\`) ||
		strings.Contains(ref, "..") || strings.Contains(ref, "@{") {
		return false
	}
	for _, c := range ref {
		if c < 32 || c == 127 {
			return false
		}
	}
	for part := range strings.SplitSeq(ref, "/") {
		if strings.HasPrefix(part, ".") || strings.HasSuffix(part, ".lock") || strings.HasSuffix(part, ".") {
			return false
		}
	}
	return true
}

// PullApp reads only Git data from the connector's API, never a repository
// archive or a download URL. Resolve the ref once so an update while pulling
// cannot mix files from different versions. The caller checks the manifest
// and its entry page before making the new version available.
func (g *GitHub) PullApp(ctx context.Context, repository, ref, dir string) (PulledApp, error) {
	name, err := g.pullRepository(repository)
	if err != nil {
		return PulledApp{}, err
	}
	ref = strings.TrimSpace(ref)
	if ref != "" && !validRef(ref) {
		return PulledApp{}, errors.New("enter a branch, tag or commit, or leave it empty for the default branch")
	}
	dir = strings.TrimSuffix(strings.TrimPrefix(strings.TrimSpace(dir), "./"), "/")
	if dir == "." {
		dir = ""
	}
	if dir != "" && (!fs.ValidPath(dir) || strings.ContainsAny(dir, "\\\x00")) {
		return PulledApp{}, errors.New("enter the folder containing efp-app.json relative to the repository, or leave it empty for the root")
	}

	// Never carry the token through a redirect, even to a subdomain.
	client := *g.client()
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	reader := *g
	reader.HTTP = &client
	owner, repo, _ := strings.Cut(name, "/")
	meta, found, err := reader.Repository(ctx, owner, repo)
	if err != nil {
		return PulledApp{}, err
	}
	if !found {
		return PulledApp{}, fmt.Errorf("the GitHub connector could not find or read %s", name)
	}
	if meta.ID <= 0 || !strings.EqualFold(meta.FullName, name) {
		return PulledApp{}, errors.New("GitHub did not confirm the repository identity")
	}
	name = meta.FullName
	if ref == "" {
		ref = meta.DefaultBranch
		if !validRef(ref) {
			return PulledApp{}, errors.New("GitHub did not name a default branch for the repository")
		}
	}
	path := repoPath(owner, repo)
	var resolved struct {
		SHA    string
		Commit struct{ Tree object }
	}
	err = reader.call(ctx, http.MethodGet, path+"/commits/"+branchPath(ref), nil, &resolved)
	if status(err) == http.StatusNotFound || status(err) == http.StatusUnprocessableEntity {
		return PulledApp{}, fmt.Errorf("the repository %s has no branch, tag or commit %s", name, ref)
	}
	if err != nil {
		return PulledApp{}, err
	}
	if !gitObjectID.MatchString(resolved.SHA) || !gitObjectID.MatchString(resolved.Commit.Tree.SHA) {
		return PulledApp{}, errors.New("GitHub returned an invalid commit or tree")
	}
	var tree struct {
		Tree      []pullEntry
		Truncated bool
	}
	if err := reader.call(ctx, http.MethodGet, path+"/git/trees/"+resolved.Commit.Tree.SHA+"?recursive=1", nil, &tree); err != nil {
		return PulledApp{}, err
	}
	if tree.Truncated {
		return PulledApp{}, errors.New("GitHub returned an incomplete file list for this repository; open the app from a local folder instead")
	}
	entries, err := appEntries(tree.Tree, dir)
	if err != nil {
		return PulledApp{}, err
	}
	files, err := reader.pullFiles(ctx, path, entries)
	if err != nil {
		return PulledApp{}, err
	}
	// All requests used a name. Check it still denotes the same repository
	// before associating the downloaded files with existing app permissions.
	current, found, err := reader.Repository(ctx, owner, repo)
	if err != nil {
		return PulledApp{}, err
	}
	if !found || current.ID != meta.ID || !strings.EqualFold(current.FullName, name) {
		return PulledApp{}, errors.New("the GitHub repository changed during download; try again")
	}
	return PulledApp{RepoID: meta.ID, Repo: name, Ref: ref, Dir: dir, Commit: resolved.SHA, Files: files}, nil
}

type pullEntry struct {
	Path, Mode, Type, SHA string
	Size                  int64
}

// Apply the same limits as ReadFolder before fetching any blobs. A symlink's
// content in Git is the path it names; it must never become an app file.
func appEntries(tree []pullEntry, dir string) ([]pullEntry, error) {
	prefix := ""
	if dir != "" {
		prefix = dir + "/"
	}
	var entries []pullEntry
	var total int64
	manifest := false
	names := make(map[string]bool)
next:
	for _, e := range tree {
		if !strings.HasPrefix(e.Path, prefix) || e.Type != "blob" || (e.Mode != "100644" && e.Mode != "100755") {
			continue
		}
		e.Path = strings.TrimPrefix(e.Path, prefix)
		if !fs.ValidPath(e.Path) || !filepath.IsLocal(e.Path) {
			return nil, fmt.Errorf("the repository contains an invalid file path %q", e.Path)
		}
		for part := range strings.SplitSeq(e.Path, "/") {
			if strings.HasPrefix(part, ".") {
				continue next
			}
			if !portable(part) {
				return nil, fmt.Errorf("%q has a name that cannot be written on every computer", e.Path)
			}
		}
		key := strings.ToUpper(e.Path)
		if names[key] {
			return nil, fmt.Errorf("the app has more than one file named %q, ignoring case", e.Path)
		}
		names[key] = true
		if !gitObjectID.MatchString(e.SHA) || e.Size < 0 {
			return nil, fmt.Errorf("GitHub returned an invalid file record for %q", e.Path)
		}
		if len(entries) >= MaxFiles || e.Size > MaxBytes-total {
			return nil, fmt.Errorf("an app may hold at most %d files and %d MB; this folder holds more", MaxFiles, MaxBytes>>20)
		}
		total += e.Size
		manifest = manifest || e.Path == "efp-app.json"
		entries = append(entries, e)
	}
	if !manifest {
		return nil, errors.New("no efp-app.json in this folder; choose the folder containing the Spark app")
	}
	sort.Slice(entries, func(i, j int) bool { return entries[i].Path < entries[j].Path })
	return entries, nil
}

func (g *GitHub) pullFiles(ctx context.Context, path string, entries []pullEntry) ([]File, error) {
	ctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	files := make([]File, len(entries))
	var jobs sync.WaitGroup
	// Keep a small number of GETs in flight, even for a large app.
	const parallel = 4
	for first := range min(parallel, len(entries)) {
		jobs.Go(func() {
			for i := first; i < len(entries) && ctx.Err() == nil; i += parallel {
				e := entries[i]
				var blob struct{ Content, Encoding string }
				if err := g.call(ctx, http.MethodGet, path+"/git/blobs/"+e.SHA, nil, &blob); err != nil {
					cancel(fmt.Errorf("could not download %s: %w", e.Path, err))
					return
				}
				data, err := base64.StdEncoding.DecodeString(blob.Content)
				if err != nil || blob.Encoding != "base64" || int64(len(data)) != e.Size || BlobSHA(data) != e.SHA {
					cancel(fmt.Errorf("the content GitHub returned for %s does not match the commit", e.Path))
					return
				}
				files[i] = File{Path: e.Path, Data: data}
			}
		})
	}
	jobs.Wait()
	if err := context.Cause(ctx); err != nil {
		return nil, err
	}
	return files, nil
}
