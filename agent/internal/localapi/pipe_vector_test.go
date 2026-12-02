package localapi

import "testing"

// TestPipeNameVector pins one pipe name, character for character. The desktop app derives the same name in Rust
// (desktop/src-tauri/src/pipe_identity.rs, test pipe_name_matches_the_agents_name) from the same inputs, so if
// either side changes how the name is built, one of the two tests fails. Spellings of one folder give one name.
func TestPipeNameVector(t *testing.T) {
	const sid = "S-1-5-21-1-2-3-1001"
	const want = `\\.\pipe\rfe-local-S-1-5-21-1-2-3-1001-dc098556a6c8a35f`
	for _, dir := range []string{`C:\Users\Alice\.rfe`, `C:/Users/Alice/.rfe`, `c:\USERS\alice\.RFE`} {
		if got := PipeName(sid, dir); got != want {
			t.Errorf("PipeName(%q, %q) = %q, want %q", sid, dir, got, want)
		}
	}
}
