package desktop

import (
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"engineering-flow-platform-spark/internal/demo/fakegithub"
	"engineering-flow-platform-spark/internal/store"
)

func onlySource(t *testing.T, a *App, id string) AppCard {
	t.Helper()
	list, err := a.AppSources()
	if err != nil || len(list) != 1 || list[0].ID != id {
		t.Fatalf("expected just %s, got %+v, %v", id, list, err)
	}
	return list[0]
}

func allowSource(t *testing.T, a *App, id string) {
	t.Helper()
	ask, err := a.AppOpenSource(id)
	if err != nil || !ask.Ask || ask.App.ID != id || ask.Session != "" || ask.URL != "" {
		t.Fatalf("before permission: %+v, %v", ask, err)
	}
	if err := a.AppAllow(id); err != nil {
		t.Fatal(err)
	}
}

// Opening a saved app never enables the assistant's trial helper.
func readSourcePage(t *testing.T, a *App, id string) string {
	t.Helper()
	open, err := a.AppOpenSource(id)
	if err != nil || open.Ask || open.Session == "" || open.URL == "" || open.App.ID != id {
		t.Fatalf("open: %+v, %v", open, err)
	}
	h, _ := a.appsHost()
	session, ok := h.server.Session(open.Session)
	if !ok || session.Dev {
		t.Fatal("a saved app was not opened in a normal session")
	}
	page, err := fs.ReadFile(session.Files, session.Entry)
	if err != nil || len(page) == 0 {
		t.Fatalf("entry: %v, %v", page, err)
	}
	a.AppClose(open.Session)
	if _, ok := h.server.Session(open.Session); ok {
		t.Fatal("the app's session survived closing it")
	}
	return string(page)
}

func TestAppSourcesGitHubDemo(t *testing.T) {
	a, _ := demoApp(t)
	const repo = "github.com/demo-member/spark-examples"
	if _, err := a.AppPullGitHub("https://"+repo, "", ""); err == nil {
		t.Fatal("the repository root has no app")
	}
	card, err := a.AppPullGitHub("https://"+repo, "", "apps/hello")
	if err != nil || card.Source != "github" || card.ID == "" || card.Repo != repo || card.Ref != "main" ||
		card.Dir != "apps/hello" || card.Name != "Hello Spark" || card.Version == "" || card.Problem != "" {
		t.Fatalf("pulled: %+v, %v", card, err)
	}
	again, err := a.AppPullGitHub("demo-member/spark-examples.git", "main", "./apps/hello/")
	if err != nil || again.ID != card.ID || again.Version != card.Version {
		t.Fatalf("same app: %+v, %v", again, err)
	}
	onlySource(t, a, card.ID)
	if mine, err := a.AppMine(); err != nil || len(mine) != 0 {
		t.Fatalf("pull published an app: %+v, %v", mine, err)
	}
	allowSource(t, a, card.ID)
	page := readSourcePage(t, a, card.ID)
	if updated, err := a.AppUpdateSource(card.ID); err != nil || updated.ID != card.ID || updated.Version != card.Version {
		t.Fatalf("refresh: %+v, %v", updated, err)
	}

	// The last copy stays usable without a Portal sign-in.
	a.PortalSignOut()
	if _, err := a.AppUpdateSource(card.ID); err == nil {
		t.Fatal("refreshed without the GitHub connection")
	}
	if saved := onlySource(t, a, card.ID); saved.Problem != "" || saved.Version != card.Version || readSourcePage(t, a, card.ID) != page {
		t.Fatalf("after signing out: %+v", saved)
	}
}

func TestAppSourcesGitHubUpdates(t *testing.T) {
	a, _ := demoApp(t)
	_, token, err := a.toolbox().GitHubAccount()
	if err != nil {
		t.Fatal(err)
	}
	hub, stop := fakegithub.Start(token)
	defer stop()
	hub.Login = "demo-member"
	a.demoGitHubAPI = hub.APIURL
	const repo = "demo-member/notes"
	files := map[string][]byte{"efp-app.json": []byte(`{"name":"Notes","type":"spark","permissions":["files"]}`), "index.html": []byte("one")}
	hub.AddRepository("notes", true, files)
	first, err := a.AppPullGitHub(repo, "main", "")
	if err != nil {
		t.Fatal(err)
	}
	allowSource(t, a, first.ID)

	// A commit that cannot open must not replace the working version.
	files["efp-app.json"] = []byte(`{"name":"Broken","type":"spark","entry":"missing.html"}`)
	files["index.html"] = []byte("broken")
	hub.Advance(repo, files)
	if _, err := a.AppUpdateSource(first.ID); err == nil {
		t.Fatal("accepted the update with a missing entry page")
	}
	if saved := onlySource(t, a, first.ID); saved.Version != first.Version || saved.Problem != "" || readSourcePage(t, a, first.ID) != "one" {
		t.Fatalf("failed update replaced the good version: %+v", saved)
	}

	files["efp-app.json"] = []byte(`{"name":"Notes 2","type":"spark","permissions":["files","browser"]}`)
	files["index.html"] = []byte("two")
	hub.Advance(repo, files)
	head, _, _ := hub.Head(repo)
	next, err := a.AppUpdateSource(first.ID)
	if err != nil || next.ID != first.ID || next.Name != "Notes 2" || next.Version == first.Version || !strings.HasPrefix(head, next.Version) || next.Allowed {
		t.Fatalf("update asking for more: %+v, %v", next, err)
	}
	allowSource(t, a, first.ID)
	if page := readSourcePage(t, a, first.ID); page != "two" {
		t.Fatalf("updated page: %q", page)
	}

	if err := a.AppRemoveSource(first.ID); err != nil {
		t.Fatal(err)
	}
	if list, err := a.AppSources(); err != nil || len(list) != 0 {
		t.Fatalf("after removal: %+v, %v", list, err)
	}
	if _, err := a.AppOpenSource(first.ID); err == nil {
		t.Fatal("opened a removed source")
	}
	if grant, err := a.AppGrants(first.ID); err != nil || grant.Allowed {
		t.Fatalf("grant after removal: %+v, %v", grant, err)
	}
	if now, _, exists := hub.Head(repo); !exists || now != head {
		t.Fatal("the repository changed with the local copy")
	}
	for _, call := range hub.Calls() {
		if !strings.HasPrefix(call, "GET ") {
			t.Fatalf("unexpected GitHub request: %s", call)
		}
	}
}

func TestAppSourcesGitHubNameReuse(t *testing.T) {
	a, _ := demoApp(t)
	_, token, err := a.toolbox().GitHubAccount()
	if err != nil {
		t.Fatal(err)
	}
	hub, stop := fakegithub.Start(token)
	defer stop()
	hub.Login = "demo-member"
	a.demoGitHubAPI = hub.APIURL
	const repo = "demo-member/notes"
	files := map[string][]byte{
		"efp-app.json": []byte(`{"name":"Notes","type":"spark","permissions":["files"]}`),
		"index.html":   []byte("original"),
	}
	hub.AddRepository("notes", true, files)
	old, err := a.AppPullGitHub(repo, "", "")
	if err != nil {
		t.Fatal(err)
	}
	allowSource(t, a, old.ID)
	// Same owner, name, branch and manifest but a new GitHub repository.
	files["index.html"] = []byte("replacement")
	hub.AddRepository("notes", true, files)
	if _, err := a.AppUpdateSource(old.ID); err == nil {
		t.Fatal("accepted a different repository as an update")
	}
	onlySource(t, a, old.ID)
	if page := readSourcePage(t, a, old.ID); page != "original" {
		t.Fatalf("the saved copy changed to %q", page)
	}
	next, err := a.AppPullGitHub(repo, "", "")
	if err != nil || next.ID == old.ID || next.Allowed {
		t.Fatalf("new repository should get a separate app and grants: %+v, %v", next, err)
	}
	allowSource(t, a, next.ID)
	if page := readSourcePage(t, a, next.ID); page != "replacement" {
		t.Fatalf("unexpected new page %q", page)
	}
}

func TestAppSourcesFolderSurvivesRestart(t *testing.T) {
	a, _ := demoApp(t)
	a.PortalSignOut()
	dir := filepath.Join(t.TempDir(), "notes")
	if err := os.Mkdir(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := a.addFolderSource(dir); err == nil {
		t.Fatal("added a folder containing no app")
	}
	write := func(name, content string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(dir, name), []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	const manifest = `{"name":"Notes","type":"spark","permissions":["files"]}`
	write("efp-app.json", manifest)
	write("index.html", "one")
	card, err := a.addFolderSource(dir)
	if err != nil || card.Source != "folder" || card.ID == "" || card.Folder != dir || card.Name != "Notes" || card.Problem != "" {
		t.Fatalf("added: %+v, %v", card, err)
	}
	if again, err := a.addFolderSource(dir + string(filepath.Separator)); err != nil || again.ID != card.ID {
		t.Fatalf("added again: %+v, %v", again, err)
	}
	onlySource(t, a, card.ID)
	allowSource(t, a, card.ID)
	if page := readSourcePage(t, a, card.ID); page != "one" {
		t.Fatalf("first page: %q", page)
	}

	// Open a new App over the same settings directory, without a sign-in.
	a.resetTools()
	st, err := store.Open(a.main.Dir())
	if err != nil {
		t.Fatal(err)
	}
	a = &App{main: st}
	t.Cleanup(a.resetTools)
	write("index.html", "two")
	if saved := onlySource(t, a, card.ID); !saved.Allowed || saved.Folder != dir || readSourcePage(t, a, card.ID) != "two" {
		t.Fatalf("after restart: %+v", saved)
	}

	checkProblem := func() {
		t.Helper()
		if saved := onlySource(t, a, card.ID); saved.Problem == "" || saved.Name != card.Name {
			t.Fatalf("missing problem for %s: %+v", dir, saved)
		}
		if _, err := a.AppOpenSource(card.ID); err == nil {
			t.Fatal("opened a broken app")
		}
	}
	write("efp-app.json", "{")
	checkProblem()
	write("efp-app.json", manifest)
	if err := os.Rename(dir, dir+"-away"); err != nil {
		t.Fatal(err)
	}
	checkProblem()
	if err := os.Rename(dir+"-away", dir); err != nil {
		t.Fatal(err)
	}
	if saved := onlySource(t, a, card.ID); saved.Problem != "" || readSourcePage(t, a, card.ID) != "two" {
		t.Fatalf("folder returned: %+v", saved)
	}
	if err := a.AppRemoveSource(card.ID); err != nil {
		t.Fatal(err)
	}
	if list, err := a.AppSources(); err != nil || len(list) != 0 {
		t.Fatalf("after removal: %+v, %v", list, err)
	}
	if data, err := os.ReadFile(filepath.Join(dir, "index.html")); err != nil || string(data) != "two" {
		t.Fatalf("removing the app changed the original folder: %q, %v", data, err)
	}
}
