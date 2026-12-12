package desktop

import (
	"errors"
	"fmt"
	"strings"

	"engineering-flow-platform-spark/internal/apppublish"
)

// SendAppMessage is SendMessage for the app editor. Only the member's
// request belongs in the transcript. Spark supplies the checked project
// path and the instructions to the assistant in a separate synthetic part.
func (a *App) SendAppMessage(draftID, agent, sessionID, text, model, effort, level string) error {
	if strings.TrimSpace(text) == "" {
		return errors.New("the message is empty")
	}
	if strings.TrimSpace(sessionID) == "" {
		return errors.New("choose a conversation for this app")
	}
	drafts := a.drafts()
	draft, err := drafts.Get(draftID)
	if err != nil {
		return err
	}
	if draft.Agent != agent {
		return errors.New("this app belongs to a different assistant")
	}
	info, ok := a.data().Agent(agent)
	if !ok {
		return fmt.Errorf("no assistant named %q", agent)
	}
	if err := apppublish.Within(info.Workspace, draft.Folder); err != nil {
		return err
	}
	path := apppublish.SandboxPath(info.Workspace, draft.Folder)
	h, err := a.hub(agent)
	if err != nil {
		return err
	}
	if info.Main && model == "" {
		model = a.modelFor(info)
	}
	if err := h.SendWithInstructions(sessionID, text, appInstructions(path), model, effort, level); err != nil {
		return err
	}
	if draft.Session != sessionID {
		if err := drafts.Update(draftID, func(d *apppublish.Draft) { d.Session = sessionID }, nil); err != nil {
			return fmt.Errorf("the message was sent but the app's conversation could not be saved: %w", err)
		}
	}
	return nil
}

func appInstructions(path string) string {
	return fmt.Sprintf(`Work on the Spark app in %q as requested by the member. Inspect the existing app before editing it and preserve unrelated changes.
Read /workspace/.spark/spark-apps.md first. A complete example is in /workspace/.spark/example-app. Keep "type": "spark" in efp-app.json and request only the permissions the app needs. Use the Spark kit for layout as described in "Laying out a page".
Test the app with efp app as you work (see efp app --help). Open it, inspect the page and errors, try its controls and look at a screenshot. Run efp app check and fix layout issues until it reports none. When it is ready, tell the member what to try beside this conversation. Reply in the member's language.`, path)
}
