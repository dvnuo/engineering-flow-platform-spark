package fakegithub

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

// A branch can move between looking it up and downloading the app. Both
// the original tree and its blobs must stay readable by their IDs.
func TestReadAppAtResolvedCommit(t *testing.T) {
	g := New("token")
	data := []byte{0x00, 0xff, 0x7f}
	g.AddRepository("sample", true, map[string][]byte{"app/icon.png": data})
	const repo = "member/sample"
	head, _, _ := g.Head(repo)
	get := func(path string, status int, dst any) {
		t.Helper()
		req := httptest.NewRequest(http.MethodGet, "/repos/"+repo+"/"+path, nil)
		req.Header.Set("Authorization", "Bearer "+g.Token)
		res := httptest.NewRecorder()
		g.API().ServeHTTP(res, req)
		if res.Code != status {
			t.Fatalf("%s: %d %s", path, res.Code, res.Body)
		}
		if dst != nil {
			if err := json.NewDecoder(res.Body).Decode(dst); err != nil {
				t.Fatal(err)
			}
		}
	}
	var rev struct {
		SHA    string
		Commit struct{ Tree struct{ SHA string } }
	}
	get("commits/main", http.StatusOK, &rev)
	if rev.SHA != head || rev.Commit.Tree.SHA == "" {
		t.Fatalf("unexpected commit: %+v", rev)
	}
	g.Advance(repo, map[string][]byte{"app/icon.png": []byte("updated")})
	get("commits/"+head, http.StatusOK, nil)
	var tree struct{ Tree []entry }
	get("git/trees/"+rev.Commit.Tree.SHA+"?recursive=1", http.StatusOK, &tree)
	if len(tree.Tree) != 1 || tree.Tree[0].Path != "app/icon.png" || tree.Tree[0].Size != len(data) {
		t.Fatalf("unexpected tree: %+v", tree)
	}
	var blob struct {
		SHA, Encoding string
		Content       []byte
	}
	get("git/blobs/"+tree.Tree[0].SHA, http.StatusOK, &blob)
	if blob.Encoding != "base64" || blob.SHA != blobSHA(data) || !bytes.Equal(blob.Content, data) {
		t.Fatalf("unexpected blob: %+v", blob)
	}
	get("commits/not-found", http.StatusUnprocessableEntity, nil)
	get("git/blobs/not-found", http.StatusNotFound, nil)
}
