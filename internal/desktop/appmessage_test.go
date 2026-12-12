package desktop

import (
	"strings"
	"testing"
	"time"

	"engineering-flow-platform-spark/internal/apppublish"
)

func TestAppMessageKeepsOnlyTheMembersRequestInTheConversation(t *testing.T) {
	a := scheduleApp(t)
	h := connected(t, a, "demo")
	s, err := h.CreateSession()
	if err != nil {
		t.Fatal(err)
	}
	const request = "把测试截图按用例分组。"
	d, err := a.AppNew("demo", "Screenshots", request)
	if err != nil {
		t.Fatal(err)
	}
	instructions := appInstructions(d.Path)
	for _, want := range []string{"/workspace/apps/screenshots", "/workspace/.spark/spark-apps.md", "/workspace/.spark/example-app", "efp app check"} {
		if !strings.Contains(instructions, want) {
			t.Errorf("missing %q in app instructions", want)
		}
	}
	if err := a.SendAppMessage(d.ID, "demo", s.ID, request, "", "", "unknown"); err == nil {
		t.Fatal("sent with an invalid permission level")
	}
	if got, err := a.drafts().Get(d.ID); err != nil || got.Session != "" {
		t.Fatalf("failed send changed the conversation: %+v, %v", got, err)
	}
	if err := a.SendAppMessage(d.ID, "demo", s.ID, request, "", "", "ask"); err != nil {
		t.Fatal(err)
	}
	if got, err := a.drafts().Get(d.ID); err != nil || got.Session != s.ID {
		t.Fatalf("missing app conversation: %+v, %v", got, err)
	}
	deadline := time.Now().Add(30 * time.Second)
	for {
		shown := said(t, a, "demo", s.ID)
		if shown == request+"\n" {
			break
		}
		if shown != "" || time.Now().After(deadline) {
			t.Fatalf("member's message: %q", shown)
		}
		time.Sleep(50 * time.Millisecond)
	}
}

func TestAppMessageChecksTheAssistantAndItsFolder(t *testing.T) {
	a := scheduleApp(t)
	d, err := a.AppNew("demo", "Screenshots", "")
	if err != nil {
		t.Fatal(err)
	}
	if err := a.SendAppMessage(d.ID, "other", "s", "make it", "", "", ""); err == nil || !strings.Contains(err.Error(), "different assistant") {
		t.Fatalf("wrong assistant: %v", err)
	}
	outside := t.TempDir()
	if err := a.drafts().Update(d.ID, func(d *apppublish.Draft) { d.Folder = outside }, nil); err != nil {
		t.Fatal(err)
	}
	if err := a.SendAppMessage(d.ID, "demo", "s", "make it", "", "", ""); err == nil || !strings.Contains(err.Error(), "not inside") {
		t.Fatalf("folder outside the project: %v", err)
	}
}

func TestAppMessageRecoversAfterDeletingItsConversation(t *testing.T) {
	a := scheduleApp(t)
	h := connected(t, a, "demo")
	old, err := h.CreateSession()
	if err != nil {
		t.Fatal(err)
	}
	next, err := h.CreateSession()
	if err != nil {
		t.Fatal(err)
	}
	var ids []string
	for _, session := range []string{old.ID, old.ID, next.ID} {
		d, err := a.AppNew("demo", "Notes", "Keep my notes")
		if err != nil {
			t.Fatal(err)
		}
		if err := a.drafts().Update(d.ID, func(item *apppublish.Draft) { item.Session = session }, nil); err != nil {
			t.Fatal(err)
		}
		ids = append(ids, d.ID)
	}
	if err := a.DeleteSession("demo", old.ID); err != nil {
		t.Fatal(err)
	}
	for i, want := range []string{"", "", next.ID} {
		d, err := a.drafts().Get(ids[i])
		if err != nil || d.Session != want || a.draftView(d).Problem != "" {
			t.Fatalf("draft %d after deletion: %+v, %v", i, d, err)
		}
	}
	recovered, err := h.CreateSession()
	if err != nil {
		t.Fatal(err)
	}
	if err := a.SendAppMessage(ids[0], "demo", recovered.ID, "Add a title", "", "", "ask"); err != nil {
		t.Fatal(err)
	}
	if d, err := a.drafts().Get(ids[0]); err != nil || d.Session != recovered.ID {
		t.Fatalf("recovered: %+v, %v", d, err)
	}
}
