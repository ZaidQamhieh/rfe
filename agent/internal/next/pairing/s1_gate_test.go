package pairing

import "testing"

// openDialog opens the owner's pairing dialog (a live QR secret), which the S1 gate needs before a request is taken.
func openDialog(t *testing.T, e *env) {
	t.Helper()
	if _, err := e.svc.Generate(PC, GenerateRequest{}, nil); err != nil {
		t.Fatal(err)
	}
}
