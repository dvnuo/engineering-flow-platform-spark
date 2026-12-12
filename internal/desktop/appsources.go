package desktop

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io/fs"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"

	"engineering-flow-platform-spark/internal/apppublish"
	"engineering-flow-platform-spark/internal/apps"
)

// A folder, and each repository/ref/directory, has its own stable permissions
// and app data. No shared identity with a Portal app or an assistant's trial.
func sourceID(kind string, parts ...string) string {
	sum := sha256.Sum256([]byte(strings.Join(parts, "\x00")))
	return kind + "-" + hex.EncodeToString(sum[:16])
}

func sourceCard(store *apps.Store, src apps.Source, files fs.FS) (AppCard, apps.Manifest, error) {
	card := AppCard{ID: src.ID, Name: src.Name, Local: true, Mine: true, Owner: localOwner,
		Folder: src.Folder, Source: "folder", Version: "local", Permissions: []string{}}
	if src.Folder == "" {
		card.Source = "github"
		card.Repo = src.Host + "/" + src.Repo
		card.Ref, card.Dir = src.Ref, src.Dir
		card.Version = src.Commit[:min(12, len(src.Commit))]
	}
	var err error
	if files == nil {
		files, err = store.SourceFiles(src)
	}
	var m apps.Manifest
	if err == nil {
		m, err = apps.ReadManifest(files)
	}
	if err != nil {
		card.Problem = err.Error()
		return card, m, err
	}
	card.Name, card.Description, card.Permissions = m.Name, m.Description, m.Permissions
	grant, ok := store.Grant(src.ID)
	card.Allowed = !apps.MustAsk(grant, ok, card.Owner, m.Permissions)
	return card, m, nil
}

func findSource(store *apps.Store, id string) (apps.Source, error) {
	list, err := store.Sources()
	if err != nil {
		return apps.Source{}, err
	}
	for _, s := range list {
		if s.ID == id {
			return s, nil
		}
	}
	return apps.Source{}, apps.ErrSourceGone
}

// AppSources is separate from AppList: the Portal can be unreachable or
// signed out. A lost folder stays on the list so the member can remove it.
func (a *App) AppSources() ([]AppCard, error) {
	h, err := a.appsHost()
	if err != nil {
		return nil, err
	}
	store := a.dispatcher(h).Store
	list, err := store.Sources()
	if err != nil {
		return nil, err
	}
	cards := make([]AppCard, 0, len(list))
	for _, src := range list {
		card, _, _ := sourceCard(store, src, nil)
		cards = append(cards, card)
	}
	return cards, nil
}

// AppAddFolder remembers the folder in place. Cancel returns an empty card.
func (a *App) AppAddFolder() (AppCard, error) {
	folder, err := pickFolder(a.ctx, "efp-app.json", "")
	if err != nil || folder == "" {
		return AppCard{}, err
	}
	return a.addFolderSource(folder)
}

func (a *App) addFolderSource(folder string) (AppCard, error) {
	if !filepath.IsAbs(folder) {
		return AppCard{}, errors.New("choose the folder containing efp-app.json")
	}
	folder = filepath.Clean(folder)
	key := folder
	if runtime.GOOS == "windows" {
		key = strings.ToLower(key)
	}
	src := apps.Source{ID: sourceID("folder", key), Folder: folder}
	h, err := a.appsHost()
	if err != nil {
		return AppCard{}, err
	}
	store := a.dispatcher(h).Store
	card, _, err := sourceCard(store, src, apps.FolderFS(folder))
	if err != nil {
		return AppCard{}, err
	}
	src.Name = card.Name
	_, err = store.SaveSource(src, nil, false)
	return card, err
}

// AppPullGitHub uses the member's GitHub connection only. It neither writes
// to the repository nor registers the app or grants anyone access to it.
func (a *App) AppPullGitHub(repository, ref, dir string) (AppCard, error) {
	return a.pullSource(apps.Source{Repo: repository, Ref: ref, Dir: dir})
}

func (a *App) AppUpdateSource(id string) (AppCard, error) {
	h, err := a.appsHost()
	if err != nil {
		return AppCard{}, err
	}
	src, err := findSource(a.dispatcher(h).Store, id)
	if err != nil {
		return AppCard{}, err
	}
	if src.Folder != "" {
		return AppCard{}, errors.New("open the app to see the current files in its folder")
	}
	return a.pullSource(src)
}

func (a *App) pullSource(src apps.Source) (AppCard, error) {
	h, err := a.appsHost()
	if err != nil {
		return AppCard{}, err
	}
	store := a.dispatcher(h).Store
	tools := a.toolbox()
	host, token, err := tools.GitHubAccount()
	if err != nil {
		return AppCard{}, err
	}
	if src.Host != "" && !strings.EqualFold(src.Host, host) {
		return AppCard{}, errors.New("the GitHub connector now points to a different host")
	}
	g := apppublish.GitHub{Host: host, Token: token, API: a.githubAPI(host), HTTP: connectorClient(tools)}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	pulled, err := g.PullApp(ctx, src.Repo, src.Ref, src.Dir)
	if err != nil {
		return AppCard{}, err
	}
	// A repository name may be reused. Scope grants, app data and snapshots
	// to the immutable repository as well as the member's chosen path.
	id := sourceID("github", strings.ToLower(host+"/"+pulled.Repo), strconv.FormatInt(pulled.RepoID, 10), pulled.Ref, pulled.Dir)
	updating := src.ID != ""
	if updating && (src.ID != id || src.RepoID != pulled.RepoID) {
		return AppCard{}, errors.New("the GitHub source changed; add it separately")
	}
	src = apps.Source{ID: id, Host: host, Repo: pulled.Repo, RepoID: pulled.RepoID, Ref: pulled.Ref, Dir: pulled.Dir, Commit: pulled.Commit}

	// Serve the archive as-is. Never extract an untrusted path to disk.
	var buf bytes.Buffer
	z := zip.NewWriter(&buf)
	for _, file := range pulled.Files {
		w, err := z.Create(file.Path)
		if err != nil {
			return AppCard{}, err
		}
		if _, err = w.Write(file.Data); err != nil {
			return AppCard{}, err
		}
	}
	if err = z.Close(); err != nil {
		return AppCard{}, err
	}
	files, err := apps.Open(buf.Bytes())
	if err != nil {
		return AppCard{}, err
	}
	card, _, err := sourceCard(store, src, files)
	if err != nil {
		return AppCard{}, err
	}
	src.Name = card.Name
	if tools != a.toolbox() {
		return AppCard{}, errors.New("the active Spark profile changed; try again")
	}
	_, err = store.SaveSource(src, buf.Bytes(), updating)
	return card, err
}

func (a *App) AppOpenSource(id string) (AppOpening, error) {
	h, err := a.appsHost()
	if err != nil {
		return AppOpening{}, err
	}
	d := a.dispatcher(h)
	src, err := findSource(d.Store, id)
	if err != nil {
		return AppOpening{}, err
	}
	files, err := d.Store.SourceFiles(src)
	if err != nil {
		return AppOpening{}, err
	}
	card, m, err := sourceCard(d.Store, src, files)
	if err != nil {
		return AppOpening{}, err
	}
	if !card.Allowed {
		h.mu.Lock()
		if a.localApps == nil {
			a.localApps = map[string]localApp{}
		}
		a.localApps[id] = localApp{folder: src.Folder, manifest: m}
		h.mu.Unlock()
		return AppOpening{Ask: true, App: card}, nil
	}
	grant, _ := d.Store.Grant(id)
	return a.openSession(h, d, card, files, m.Entry, apps.InForce(m.Permissions, grant.Permissions), false), nil
}

func (a *App) AppRemoveSource(id string) error {
	h, err := a.appsHost()
	if err != nil {
		return err
	}
	if err := a.dispatcher(h).Store.RemoveSource(id); err != nil {
		return err
	}
	h.mu.Lock()
	delete(a.localApps, id)
	h.mu.Unlock()
	h.server.EndApp(id)
	return nil
}
