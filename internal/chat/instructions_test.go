package chat

import (
	"context"
	"testing"
)

func TestInstructionsGoOnlyWithTheRequestedMessage(t *testing.T) {
	f := setup(t)
	s, err := f.hub.CreateSession()
	if err != nil {
		t.Fatal(err)
	}
	const request, guide = "Make a report.", "Use the guide in this project."
	if err := f.hub.SendWithInstructions(s.ID, request, guide, "", "", "ask"); err != nil {
		t.Fatal(err)
	}
	_, next := f.rec.wait(t, 0, "the app turn to end", idle(s.ID))
	if err := f.hub.Send(s.ID, "hello again", "", ""); err != nil {
		t.Fatal(err)
	}
	f.rec.wait(t, next, "the next turn to end", idle(s.ID))
	// Read the unfiltered messages from the stand-in, before ParsePart.
	type message struct {
		Info  struct{ Role string }
		Parts []struct {
			Text      string
			Synthetic bool
		}
	}
	var raw, users []message
	if err := f.hub.oc.Do(context.Background(), "GET", "/session/"+s.ID+"/message", nil, &raw); err != nil {
		t.Fatal(err)
	}
	for _, m := range raw {
		if m.Info.Role == "user" {
			users = append(users, m)
		}
	}
	if len(users) != 2 || len(users[0].Parts) != 2 || users[0].Parts[0].Text != request || users[0].Parts[0].Synthetic ||
		users[0].Parts[1].Text != guide || !users[0].Parts[1].Synthetic || len(users[1].Parts) != 1 || users[1].Parts[0].Text != "hello again" {
		t.Fatalf("unexpected user messages: %+v", users)
	}
}
