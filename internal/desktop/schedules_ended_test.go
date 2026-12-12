package desktop

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"engineering-flow-platform-spark/internal/schedule"
)

func TestMainFollowUpsLeaveTheReplyInTheConversation(t *testing.T) {
	a, _, _ := mainApp(t)
	if _, err := a.SetMainAssistant("lead", ""); err != nil {
		t.Fatal(err)
	}
	main, err := a.mainConversation(connected(t, a, "lead"), "lead")
	if err != nil {
		t.Fatal(err)
	}
	for _, kind := range []string{schedule.Once, schedule.Watch, "retry"} {
		now := time.Now()
		s := schedule.Schedule{
			ID: kind, Agent: "lead", Chat: true, Origin: main.ID, Session: main.ID,
			Name: kind, Prompt: "Check it again now: is build 483 done? Reply [DONE] or [WAITING].",
			Rule: schedule.Rule{Kind: kind}, On: true, Last: now.Add(-time.Minute), Notify: true,
		}
		if kind == "retry" {
			due := now.Add(-time.Minute).Truncate(time.Minute)
			s.Rule = schedule.Rule{Kind: schedule.Once, At: due.In(schedule.Zone).Format("2006-01-02T15:04")}
			s.Last = due
			s.End(schedule.EndedOnce, due)
			s.Add(schedule.Run{ID: "failed", Due: due, Started: due, Ended: now, Outcome: schedule.Failed})
		} else if kind == schedule.Once {
			s.Rule.At = now.In(schedule.Zone).Format("2006-01-02T15:04")
		}
		s, err = schedule.Clean(s)
		if err != nil {
			t.Fatal(err)
		}
		if err := a.data().PutSchedule(s); err != nil {
			t.Fatal(err)
		}
		if kind == schedule.Once {
			a.checkSchedules(now)
		} else if err := a.RunScheduleNow(s.ID); err != nil {
			t.Fatal(err)
		}
		deadline := time.Now().Add(90 * time.Second)
		for {
			got, ok := a.data().Schedule(s.ID)
			if !ok {
				break
			}
			if time.Now().After(deadline) {
				t.Fatalf("%s stayed after its run: %+v", kind, got)
			}
			time.Sleep(100 * time.Millisecond)
		}
	}
	if got := replies(t, a, "lead", main.ID); strings.Count(got, "Build #483 passed") != 3 {
		t.Fatalf("expected all three replies in the main conversation, got %q", got)
	}
}

func TestOnlyCompletedMainFollowUpsGoAtTheNextSweep(t *testing.T) {
	a, st := plainApp(t)
	if ok, err := st.SetMain("demo", "main"); err != nil || !ok {
		t.Fatalf("set main: %v, %v", ok, err)
	}
	now := time.Now()
	due := now.Add(-time.Hour).Truncate(time.Minute)
	cases := []struct {
		name   string
		gone   bool
		change func(*schedule.Schedule)
	}{
		{"once", true, func(s *schedule.Schedule) {}},
		{"legacy", true, func(s *schedule.Schedule) { s.Unend() }},
		{"watch", true, func(s *schedule.Schedule) {
			s.Rule = schedule.Rule{Kind: schedule.Watch}
			s.EndedWhy, s.Runs[0].Checks, s.Runs[0].Due = schedule.EndedDone, 1, time.Time{}
		}},
		{"member", false, func(s *schedule.Schedule) { s.Chat = false }},
		{"other", false, func(s *schedule.Schedule) { s.Agent = "other" }},
		{"other conversation", false, func(s *schedule.Schedule) { s.Origin = "other" }},
		{"app", false, func(s *schedule.Schedule) { s.App = "app" }},
		{"daily", false, func(s *schedule.Schedule) { s.Rule.Kind = schedule.Daily }},
		{"on", false, func(s *schedule.Schedule) { s.On = true }},
		{"pending", false, func(s *schedule.Schedule) { s.Proposed = true }},
		{"manual", false, func(s *schedule.Schedule) { s.Runs[0].Due = time.Time{} }},
		{"tried early", false, func(s *schedule.Schedule) {
			s.Last = due.Add(-time.Hour)
			s.Runs[0].Started = due.Add(-time.Minute)
			s.Runs[0].Due = time.Time{}
		}},
		{"rescheduled", false, func(s *schedule.Schedule) {
			s.Rule.At = now.Add(time.Hour).In(schedule.Zone).Format("2006-01-02T15:04")
		}},
		{"running", false, func(s *schedule.Schedule) { s.Runs[0].Outcome = schedule.Running }},
		{"waiting", false, func(s *schedule.Schedule) { s.Runs[0].Outcome = schedule.Waiting }},
		{"failed", false, func(s *schedule.Schedule) { s.Runs[0].Outcome = schedule.Failed }},
		{"skipped", false, func(s *schedule.Schedule) { s.Runs[0].Outcome = schedule.Skipped }},
		{"missed", false, func(s *schedule.Schedule) { s.Runs[0].Outcome = schedule.Missed }},
		{"stopped", false, func(s *schedule.Schedule) { s.Runs[0].Outcome = schedule.Stopped }},
		{"expired", false, func(s *schedule.Schedule) {
			s.Rule = schedule.Rule{Kind: schedule.Watch}
			s.EndedWhy, s.Runs[0].Outcome = schedule.EndedLimit, schedule.Stopped
		}},
	}
	for _, test := range cases {
		s := schedule.Schedule{
			ID: test.name, Agent: "demo", Chat: true, Origin: "main", Last: due,
			Rule:  schedule.Rule{Kind: schedule.Once, At: due.In(schedule.Zone).Format("2006-01-02T15:04")},
			Ended: due, EndedWhy: schedule.EndedOnce,
			Runs: []schedule.Run{{ID: "run", Session: "main", Due: due, Started: due, Ended: now, Outcome: schedule.Done}},
		}
		test.change(&s)
		if err := st.PutSchedule(s); err != nil {
			t.Fatal(err)
		}
	}
	a.sweepEnded(now)
	for _, test := range cases {
		if _, ok := st.Schedule(test.name); ok == test.gone {
			t.Errorf("%s: present=%v, want %v", test.name, ok, !test.gone)
		}
	}
}

func TestMainFollowUpEditedWhileWorkingSurvivesCompletion(t *testing.T) {
	a, st := plainApp(t)
	if ok, err := st.SetMain("demo", "main"); err != nil || !ok {
		t.Fatalf("set main: %v, %v", ok, err)
	}
	due := time.Now().Add(-time.Minute).Truncate(time.Minute)
	s := schedule.Schedule{
		ID: "once", Agent: "demo", Chat: true, Origin: "main", Prompt: "check",
		Rule: schedule.Rule{Kind: schedule.Once, At: due.In(schedule.Zone).Format("2006-01-02T15:04")},
		Last: due, Ended: due, EndedWhy: schedule.EndedOnce,
		Runs: []schedule.Run{{ID: "run", Due: due, Started: due, Session: "main", Outcome: schedule.Running}},
	}
	if err := st.PutSchedule(s); err != nil {
		t.Fatal(err)
	}
	a.markLive("run")
	defer a.unmarkLive("run")
	r := &scheduleRun{a: a, st: st, s: s, id: "run"}
	s.Prompt = "keep this edit"
	if _, err := a.SaveSchedule(s); err != nil {
		t.Fatal(err)
	}
	r.end(schedule.Done, "", "")
	a.sweepEnded(time.Now())
	got, ok := st.Schedule(s.ID)
	if !ok || got.Prompt != s.Prompt || got.Runs[0].Outcome != schedule.Done {
		t.Fatalf("edited while working: %+v", got)
	}
	got.Rule = schedule.Rule{Kind: schedule.Daily, At: "10:00"}
	saved, err := a.SaveSchedule(got)
	if err != nil || saved.EndedWhy != "" || !saved.Ended.IsZero() {
		t.Fatalf("changed to daily: %+v, %v", saved, err)
	}
}

func TestBusyScheduleCannotBecomeAnEnabledWatch(t *testing.T) {
	a, st := plainApp(t)
	s := schedule.Schedule{
		ID: "daily", Agent: "demo", Prompt: "check", On: true,
		Rule: schedule.Rule{Kind: schedule.Daily, At: "10:00"},
		Runs: []schedule.Run{{ID: "run", Started: time.Now(), Outcome: schedule.Running}},
	}
	if err := st.PutSchedule(s); err != nil {
		t.Fatal(err)
	}
	a.markLive("run")
	defer a.unmarkLive("run")
	watch := s
	watch.Rule = schedule.Rule{Kind: schedule.Watch, Every: 10, For: 12}
	if _, err := a.SaveSchedule(watch); err == nil || err.Error() != "its run before is still going" {
		t.Fatalf("changing a running schedule to an enabled watch: %v", err)
	}
	if got, ok := st.Schedule(s.ID); !ok || !got.On || got.Rule.Kind != schedule.Daily || !got.Busy() {
		t.Fatalf("original schedule changed: %+v", got)
	}
	// Saving the new rule paused is safe. Enabling it still needs to wait.
	watch.On = false
	if _, err := a.SaveSchedule(watch); err != nil {
		t.Fatal(err)
	}
	watch.On = true
	if _, err := a.SaveSchedule(watch); err == nil {
		t.Fatal("enabled a watch while the previous daily run was busy")
	}
	r := &scheduleRun{a: a, st: st, s: s, id: "run"}
	r.end(schedule.Done, "", "")
	if got, ok := st.Schedule(s.ID); !ok || got.On || got.Rule.Kind != schedule.Watch || got.EndedWhy != "" || got.Busy() {
		t.Fatalf("daily run finished against the new rule: %+v", got)
	}
}

func TestSchedulesSayWhyTheyEnded(t *testing.T) {
	a, st := plainApp(t)
	at, _ := time.ParseInLocation("2006-01-02 15:04", "2026-12-07 09:30", schedule.Zone)
	watch := schedule.Rule{Kind: schedule.Watch, Every: 10, For: 12}
	running := func(id string) []schedule.Run {
		return []schedule.Run{{ID: id, Started: at.Add(-time.Hour), Outcome: schedule.Running}}
	}
	put := func(s schedule.Schedule) {
		t.Helper()
		if s.Agent == "" {
			s.Agent, s.Prompt = "demo", "x"
		}
		if err := st.PutSchedule(s); err != nil {
			t.Fatal(err)
		}
	}
	got := func(id string) schedule.Schedule {
		t.Helper()
		s, ok := st.Schedule(id)
		if !ok {
			t.Fatalf("%s is gone", id)
		}
		return s
	}

	// A watch ends when its check says it is over, or its hours run out; it
	// is paused when it fails, the member switches it off, or Spark closed.
	for _, c := range []struct{ id, outcome, why, ended string }{
		{"done", schedule.Done, "", schedule.EndedDone},
		{"gaveup", schedule.Stopped, schedule.WhyGaveUp, schedule.EndedLimit},
		{"failed", schedule.Failed, "", ""},
		{"off", schedule.Stopped, schedule.WhyOff, ""},
		{"limit", schedule.Stopped, schedule.WhyLimit, ""},
	} {
		put(schedule.Schedule{ID: c.id, Rule: watch, On: true, Runs: running("r-" + c.id)})
		a.markLive("r-" + c.id)
		r := &scheduleRun{a: a, st: st, s: got(c.id), id: "r-" + c.id}
		r.end(c.outcome, c.why, "")
		s := got(c.id)
		if s.On || s.EndedWhy != c.ended || s.Ended.IsZero() != (c.ended == "") {
			t.Fatalf("%s: on=%v ended %q at %v", c.id, s.On, s.EndedWhy, s.Ended)
		}
	}

	// A watch whose run Spark left behind is paused, not ended.
	put(schedule.Schedule{ID: "left", Rule: watch, On: true, Runs: running("r-left")})
	a.closeLeftRuns(st)
	if s := got("left"); s.On || s.EndedWhy != "" || !s.Ended.IsZero() {
		t.Fatalf("left: on=%v ended %q", s.On, s.EndedWhy)
	}

	// A schedule for once ends with its one time.
	put(schedule.Schedule{ID: "once", Rule: schedule.Rule{Kind: schedule.Once, At: "2026-12-07T09:10"}, On: true, Missed: schedule.MissedSkip, Last: at.Add(-time.Hour)})
	a.checkSchedules(at)
	if s := got("once"); s.On || s.EndedWhy != schedule.EndedOnce || !s.Ended.Equal(at) {
		t.Fatalf("once: on=%v ended %q at %v", s.On, s.EndedWhy, s.Ended)
	}

	// Saved off, it stays ended; switched on, it is not; paused, it is not ended.
	future := schedule.Rule{Kind: schedule.Once, At: time.Now().Add(48 * time.Hour).In(schedule.Zone).Format("2006-01-02T15:04")}
	put(schedule.Schedule{ID: "again", Rule: future, Ended: at, EndedWhy: schedule.EndedOnce})
	off := got("again")
	off.Name = "renamed"
	if _, err := a.SaveSchedule(off); err != nil {
		t.Fatal(err)
	}
	if s := got("again"); s.EndedWhy != schedule.EndedOnce || !s.Ended.Equal(at) {
		t.Fatalf("saved off: ended %q at %v", s.EndedWhy, s.Ended)
	}
	on := got("again")
	on.On = true
	if _, err := a.SaveSchedule(on); err != nil {
		t.Fatal(err)
	}
	if s := got("again"); !s.On || s.EndedWhy != "" || !s.Ended.IsZero() {
		t.Fatalf("switched on: ended %q at %v", s.EndedWhy, s.Ended)
	}
	paused := got("again")
	paused.On = false
	if _, err := a.SaveSchedule(paused); err != nil {
		t.Fatal(err)
	}
	if s := got("again"); s.On || s.EndedWhy != "" || !s.Ended.IsZero() {
		t.Fatalf("paused: ended %q at %v", s.EndedWhy, s.Ended)
	}

	// efp schedule resume makes it a proposal again, which has not ended.
	put(schedule.Schedule{ID: "resumed", Rule: watch, Origin: "ses_1", Chat: true, Ended: at, EndedWhy: schedule.EndedDone})
	if _, err := a.proposeAgain("demo", got("resumed")); err != nil {
		t.Fatal(err)
	}
	if s := got("resumed"); !s.Proposed || s.EndedWhy != "" || !s.Ended.IsZero() {
		t.Fatalf("resumed: proposed=%v ended %q", s.Proposed, s.EndedWhy)
	}

	// One saved before Spark said why loads as not ended.
	var old schedule.Schedule
	if err := json.Unmarshal([]byte(`{"id":"x","on":false,"rule":{"kind":"once","at":"2026-12-01T09:00"}}`), &old); err != nil {
		t.Fatal(err)
	}
	if old.EndedWhy != "" || !old.Ended.IsZero() {
		t.Fatalf("old: ended %q at %v", old.EndedWhy, old.Ended)
	}
}

func TestEndedChatSchedulesGoAfterAWeek(t *testing.T) {
	a, st := plainApp(t)
	now, _ := time.ParseInLocation("2006-01-02 15:04", "2026-12-10 12:00", schedule.Zone)
	long := now.Add(-endedKeep - time.Minute)
	rule := schedule.Rule{Kind: schedule.Once, At: "2026-11-01T09:00"}
	for _, s := range []schedule.Schedule{
		{ID: "old", Chat: true, Ended: long, EndedWhy: schedule.EndedDone},
		{ID: "recent", Chat: true, Ended: now.Add(-endedKeep + 10*time.Minute), EndedWhy: schedule.EndedOnce},
		{ID: "members", Ended: long, EndedWhy: schedule.EndedOnce},
		{ID: "paused", Chat: true, Last: long},
		{ID: "proposed", Chat: true, Proposed: true, Ended: long, EndedWhy: schedule.EndedDone},
	} {
		s.Agent, s.Prompt, s.Rule = "demo", "x", rule
		if err := st.PutSchedule(s); err != nil {
			t.Fatal(err)
		}
	}
	left := func() (ids []string) {
		for _, s := range st.Schedules() {
			ids = append(ids, s.ID)
		}
		return ids
	}
	a.checkSchedules(now)
	if ids := left(); len(ids) != 4 || ids[0] != "recent" {
		t.Fatalf("after the first sweep: %v", ids)
	}
	// Looked for at most once an hour: "recent" is past its week at +30m,
	// and goes at the next look, an hour after the first.
	a.checkSchedules(now.Add(30 * time.Minute))
	if ids := left(); len(ids) != 4 {
		t.Fatalf("swept again within the hour: %v", ids)
	}
	a.checkSchedules(now.Add(sweepEvery))
	if ids := left(); len(ids) != 3 || ids[0] != "members" {
		t.Fatalf("after the hour: %v", ids)
	}
}

func TestAOnceScheduleThatRanBeforeLoadsAsEnded(t *testing.T) {
	a, st := plainApp(t)
	ran := time.Now().Add(-48 * time.Hour)
	past := schedule.Rule{Kind: schedule.Once, At: ran.In(schedule.Zone).Format("2006-01-02T15:04")}
	future := schedule.Rule{Kind: schedule.Once, At: time.Now().Add(48 * time.Hour).In(schedule.Zone).Format("2006-01-02T15:04")}
	runs := []schedule.Run{{ID: "r", Started: ran, Ended: ran, Outcome: schedule.Done}}
	for _, s := range []schedule.Schedule{
		{ID: "ran", Rule: past, Runs: runs},
		{ID: "never", Rule: past},               // paused before its time came: nothing ran
		{ID: "ahead", Rule: future, Runs: runs}, // tried by hand, its time still to come
		{ID: "daily", Rule: schedule.Rule{Kind: schedule.Daily, At: "09:00"}, Runs: runs},
	} {
		s.Agent, s.Prompt = "demo", "x"
		if err := st.PutSchedule(s); err != nil {
			t.Fatal(err)
		}
	}
	got := map[string]schedule.Schedule{}
	for _, s := range a.ListSchedules().Schedules {
		got[s.ID] = s.Schedule
	}
	if s := got["ran"]; s.EndedWhy != schedule.EndedOnce || !s.Ended.Equal(ran) {
		t.Fatalf("ran: ended %q at %v", s.EndedWhy, s.Ended)
	}
	for _, id := range []string{"never", "ahead", "daily"} {
		if s := got[id]; s.EndedWhy != "" {
			t.Fatalf("%s: ended %q", id, s.EndedWhy)
		}
	}
}
