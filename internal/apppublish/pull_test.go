package apppublish

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
)

func TestPullAppReadsOnlyTheChosenFolderAtOneCommit(t *testing.T) {
	manifest := []byte(`{"name":"Notes","type":"spark"}`)
	page := []byte("<h1>Notes</h1>\n")
	commit, tree := strings.Repeat("a", 40), strings.Repeat("b", 40)
	for _, tc := range []struct{ repo, ref, dir, wantRef, wantDir string }{
		{"alice/tools", "", "", "master", ""},
		{"https://GHE.example:8443/alice/tools.git/", "feature/preview", "./apps/notes/", "feature/preview", "apps/notes"},
		{"alice/tools.git", "v1.2", "notes", "v1.2", "notes"},
	} {
		t.Run(tc.wantRef, func(t *testing.T) {
			prefix := ""
			if tc.wantDir != "" {
				prefix = tc.wantDir + "/"
			}
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != "GET" || r.Header.Get("Authorization") != "Bearer member-token" {
					t.Errorf("unexpected method or credentials for %s", r.URL)
				}
				const repo = "/api/v3/repos/alice/tools"
				switch r.URL.RequestURI() {
				case repo:
					fmt.Fprint(w, `{"id":191,"full_name":"Alice/Tools","default_branch":"master"}`)
				case repo + "/commits/" + tc.wantRef:
					fmt.Fprintf(w, `{"sha":"%s","commit":{"tree":{"sha":"%s"}}}`, commit, tree)
				case repo + "/git/trees/" + tree + "?recursive=1":
					fmt.Fprintf(w, `{"tree":[
						{"path":"%sindex.html","type":"blob","mode":"100755","size":%d,"sha":"%s"},
						{"path":"%slink","type":"blob","mode":"120000"},
						{"path":"%ssubmodule","type":"commit","mode":"160000"},
						{"path":"%s.env","type":"blob","mode":"100644"},
						{"path":"%sdir/.git/config","type":"blob","mode":"100644"},
						{"path":"%sefp-app.json","type":"blob","mode":"100644","size":%d,"sha":"%s"}
						%s]}`, prefix, len(page), BlobSHA(page), prefix, prefix, prefix, prefix, prefix, len(manifest), BlobSHA(manifest),
						map[bool]string{true: `,{"path":"other/big","type":"blob","mode":"100644","size":99999999}`}[prefix != ""])
				case repo + "/git/blobs/" + BlobSHA(manifest), repo + "/git/blobs/" + BlobSHA(page):
					data := page
					if strings.HasSuffix(r.URL.Path, BlobSHA(manifest)) {
						data = manifest
					}
					fmt.Fprintf(w, `{"encoding":"base64","content":"%s\n"}`, base64.StdEncoding.EncodeToString(data))
				default:
					t.Errorf("unexpected request %s", r.URL)
					http.NotFound(w, r)
				}
			}))
			defer server.Close()
			g := &GitHub{Host: "ghe.example:8443", Token: "member-token", API: server.URL + "/api/v3", HTTP: server.Client()}
			got, err := g.PullApp(t.Context(), tc.repo, tc.ref, tc.dir)
			if err != nil {
				t.Fatal(err)
			}
			want := PulledApp{RepoID: 191, Repo: "Alice/Tools", Ref: tc.wantRef, Dir: tc.wantDir, Commit: commit,
				Files: []File{{"efp-app.json", manifest}, {"index.html", page}}}
			if !reflect.DeepEqual(got, want) {
				t.Fatalf("got %+v, want %+v", got, want)
			}
		})
	}
}

func TestPullAppRejectsUnsafeInputBeforeConnecting(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Errorf("unexpected request %s", r.URL)
	}))
	defer server.Close()
	g := &GitHub{Host: "github.com", API: server.URL, Token: "member-token"}
	for _, tc := range [][3]string{
		{"https://elsewhere.example/a/b", "", ""},
		{"https://alice:secret@github.com/a/b", "", ""},
		{"https://github.com/a/b?token=secret", "", ""},
		{"http://github.com/a/b", "", ""},
		{"https://github.com/a/b/tree/main", "", ""},
		{"../b", "", ""}, {"owner/..", "", ""}, {"a/b/c", "", ""},
		{"a/b", "../foo", ""}, {"a/b", "branch/../other", ""}, {"a/b", "branch/x?ref", ""},
		{"a/b", "", "dir/../other"}, {"a/b", "", "/absolute"}, {"a/b", "", `..\dir`},
	} {
		_, err := g.PullApp(t.Context(), tc[0], tc[1], tc[2])
		if err == nil || strings.Contains(err.Error(), "secret") {
			t.Errorf("input %q: %v", tc, err)
		}
	}
}

func TestPullDoesNotFollowRedirectsOrEchoTheToken(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/repos/a/redirect":
			http.Redirect(w, r, "/redirected", http.StatusFound)
		case "/repos/a/bad":
			w.WriteHeader(http.StatusForbidden)
			_ = json.NewEncoder(w).Encode(map[string]string{"message": r.Header.Get("Authorization")})
		case "/repos/a/token":
			w.WriteHeader(http.StatusUnauthorized)
		default:
			t.Error("followed a redirect")
		}
	}))
	defer server.Close()
	g := &GitHub{Host: "github.com", API: server.URL, Token: "member-token", HTTP: server.Client()}
	for _, repo := range []string{"a/redirect", "a/bad", "a/token"} {
		_, err := g.PullApp(t.Context(), repo, "", "")
		if err == nil || strings.Contains(err.Error(), g.Token) || (repo == "a/token" && !errors.Is(err, ErrToken)) {
			t.Errorf("pull %s: %v", repo, err)
		}
	}
	if g.HTTP.CheckRedirect != nil {
		t.Error("changed the shared HTTP client")
	}
}

func TestAppEntriesRejectsBadNamesAndOversizeApps(t *testing.T) {
	file := func(path string, size int64) pullEntry {
		return pullEntry{Path: path, Type: "blob", Mode: "100644", Size: size, SHA: strings.Repeat("a", 40)}
	}
	manifest := file("efp-app.json", 25)
	for _, bad := range []pullEntry{
		file("../sibling", 0), file("a/../x", 0), file("a//x", 0), file("/x", 0), file(`x\y`, 0),
		file("CON.txt", 0), file("bad:stream", 0), file("space ", 0), file("EFP-APP.JSON", 0),
		file("huge", MaxBytes), file("huge", 1<<63-1), file("negative", -1),
		{Path: "file", Type: "blob", Mode: "100644", SHA: "../bad"},
	} {
		if _, err := appEntries([]pullEntry{manifest, bad}, ""); err == nil {
			t.Errorf("accepted %+v", bad)
		}
	}
	if _, err := appEntries([]pullEntry{manifest}, "other"); err == nil {
		t.Error("accepted an app without efp-app.json")
	}
	entries := []pullEntry{manifest}
	for n := range MaxFiles {
		entries = append(entries, file(fmt.Sprint(n), 0))
	}
	if _, err := appEntries(entries, ""); err == nil {
		t.Error("accepted too many files")
	}
}

func TestPullFilesVerifiesEveryBlob(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `{"encoding":"base64","content":"YWJj"}`)
	}))
	defer server.Close()
	g := &GitHub{Host: "github.com", API: server.URL, Token: "member-token"}
	for _, e := range []pullEntry{
		{SHA: BlobSHA([]byte("xyz")), Size: 3},
		{SHA: BlobSHA([]byte("abc")), Size: 2},
	} {
		files, err := g.pullFiles(t.Context(), "/repos/a/b", []pullEntry{e})
		if files != nil || err == nil {
			t.Fatalf("accepted inconsistent content: %v, %v", files, err)
		}
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := g.pullFiles(ctx, "/repos/a/b", []pullEntry{{}}); !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled: %v", err)
	}
}
