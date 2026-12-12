package hosttools

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"regexp"
	"slices"

	"engineering-flow-platform-spark/internal/portalapi"
	"engineering-flow-platform-spark/internal/voicemodels"
)

// Profile is what the Portal tells a signed-in desktop: the member's
// connectors as the tools want them configured, and where to fetch the tools.
type Profile struct {
	// User is the member: what they are called, their account name in the
	// company's systems, and their login on GitHub where the Portal says it
	// (a Portal that does not sends none). Assistants are told (MemberNote).
	User struct {
		Username    string `json:"username"`
		Name        string `json:"name"`
		GitHubLogin string `json:"github_login"`
	} `json:"user"`
	// SettingsURL is the Portal page where the member sets connectors up.
	SettingsURL string      `json:"settings_url"`
	Connectors  []Connector `json:"connectors"`
	Tools       []Tool      `json:"tools"`
	// Certificates is the list of certificate authorities the tools are to
	// trust (certs.go); a Portal that has none, or is from before it had one,
	// sends none.
	Certificates *Download `json:"certificates"`
	// Resources are optional data packages. Refreshing a profile never downloads them.
	Resources  []voicemodels.Resource `json:"resources,omitempty"`
	VoiceTerms []VoiceTerm            `json:"voice_terms,omitempty"`
	// AssistantTypes are the presets an agent can be started from; a Portal
	// from before the app knew of them sends none.
	AssistantTypes []AssistantType `json:"assistant_types"`
}

// VoiceTerm is one spelling and its common transcriptions, configured on
// the Portal. It is unrelated to the version of the installed models.
type VoiceTerm struct {
	Term    string   `json:"term"`
	Aliases []string `json:"aliases"`
}

type VoiceVocabulary struct {
	Scope string      `json:"scope"`
	Terms []VoiceTerm `json:"terms"`
}

// The local dictionary belongs to a Portal and member, including a separate
// signed-out profile. Refreshing the login token must not lose settings.
func (m *Manager) VoiceVocabulary() VoiceVocabulary {
	m.mu.Lock()
	defer m.mu.Unlock()
	user := ""
	if m.sess.Token != "" {
		user = m.sess.User
	}
	v := VoiceVocabulary{Scope: fmt.Sprintf("%x", sha256.Sum256([]byte(m.portal+"\x00"+user)))}
	if user == "" || m.outdated {
		v.Terms = []VoiceTerm{}
	} else if m.profile != nil {
		// [] clears cached entries. null means the profile is still offline.
		v.Terms = make([]VoiceTerm, 0, min(len(m.profile.VoiceTerms), 256))
		for _, t := range m.profile.VoiceTerms {
			if len(t.Term) > 256 || len(t.Aliases) > 8 {
				continue
			}
			v.Terms = append(v.Terms, VoiceTerm{Term: t.Term, Aliases: append([]string{}, t.Aliases...)})
			if len(v.Terms) == 256 {
				break
			}
		}
	}
	return v
}

// VoiceResources snapshots the sign-in and its catalogue together. Only the
// desktop uses the client. The UI gets sizes and progress, never the token.
func (m *Manager) VoiceResources() (portalapi.Client, []voicemodels.Resource, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	client := m.portalFor(m.sess)
	client.Ended = m.ended
	signedIn := m.sess.Token != ""
	if !signedIn {
		// The local model cache belongs to the configured Portal and is
		// available offline, even after the sign-in has ended.
		client.Portal = m.portal
		return client, nil, false
	}
	if m.profile == nil || m.outdated {
		return client, nil, signedIn
	}
	return client, slices.Clone(m.profile.Resources), true
}

// Connector is one system the member's tools can reach.
type Connector struct {
	ID    string `json:"id"`
	Title string `json:"title"`
	About string `json:"about"`
	// Configured says the Portal holds everything the tools need. Source says
	// whose settings they are: the member's own, their group's or the platform's.
	Configured bool     `json:"configured"`
	Source     string   `json:"source"`
	Tools      []string `json:"tools"`
	Hosts      []string `json:"hosts"` // the addresses it talks to, for the proxy choice
	// Config is the tools' configuration file for this connector. Where a
	// credential belongs it says ${NAME}, and Secrets holds the value: the
	// file on disk never contains one.
	Config  json.RawMessage   `json:"config"`
	Secrets map[string]string `json:"secrets"`
}

// secretName is what a credential's variable may be called. The prefix keeps
// the Portal from setting any variable that means something to Windows or to
// a tool, such as PATH.
var secretName = regexp.MustCompile(`^EFPD_[A-Z0-9_]{1,56}$`)
