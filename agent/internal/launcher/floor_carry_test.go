package launcher

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/ZaidQamhieh/rfe/agent/internal/next/minclient"
)

// oldRestoreData stands for the previous version's rollback-data, which knows nothing of min-client.json: it
// replaces the data dir's contents, so the floor file is gone afterwards.
type oldRestoreData struct{ fakeData }

func (o *oldRestoreData) RestoreSnapshot(ctx context.Context, agentDir, dataDir string) error {
	if err := o.fakeData.RestoreSnapshot(ctx, agentDir, dataDir); err != nil {
		return err
	}
	return os.Remove(filepath.Join(dataDir, minclient.File))
}

func TestRollbackKeepsTheMinimumClientFloorThroughAnOldRestore(t *testing.T) {
	r := newRig(t, "v1=exit:0,v2=migrexit:3", "v1", "v2")
	r.setState(State{Current: "v1", Pending: "v2", Attempts: map[string]int{"v2": 1}, ExpectedCertFingerprint: fpA})
	clk, probe := newFakeClock(), &probeVar{fp: fpA}
	data := &oldRestoreData{fakeData{info: SchemaInfo{MinCompatible: 9, SupportedLevel: 3}}}
	cfg := r.trialCfg(clk, data, probe, nil)
	if _, err := minclient.Raise(cfg.DataDir, 4); err != nil {
		t.Fatal(err)
	}
	r.drive(cfg, clk, nil)
	if len(data.restores) != 1 {
		t.Fatalf("the snapshot should have been restored once: %v", data.restores)
	}
	if got, err := minclient.Read(cfg.DataDir); err != nil || got != 4 {
		t.Fatalf("floor after the old restore = %d, %v; want 4", got, err)
	}
}

func TestRollbackFloorCarriesWhenTheRestoreIsRetried(t *testing.T) {
	// A first rollback restored the data but the floor could not be written back; the retry sees a readable
	// database (pointer flip only) and must still raise the floor from the kept copy.
	r := newRig(t, "v1=exit:0,v2=migrexit:3", "v1", "v2")
	r.setState(State{Current: "v1", Pending: "v2", Attempts: map[string]int{"v2": 1}, ExpectedCertFingerprint: fpA})
	clk, probe := newFakeClock(), &probeVar{fp: fpA}
	data := &fakeData{info: SchemaInfo{MinCompatible: 1, SupportedLevel: 3}}
	cfg := r.trialCfg(clk, data, probe, nil)
	carry := filepath.Join(r.root, floorCarryDir)
	if err := os.MkdirAll(carry, 0o700); err != nil {
		t.Fatal(err)
	}
	if _, err := minclient.Raise(carry, 7); err != nil {
		t.Fatal(err)
	}
	r.drive(cfg, clk, nil)
	if got, err := minclient.Read(cfg.DataDir); err != nil || got != 7 {
		t.Fatalf("floor after the retried rollback = %d, %v; want 7", got, err)
	}
}

func TestRollbackFailsClosedWhenTheFloorCannotBeRead(t *testing.T) {
	r := newRig(t, "v1=exit:0,v2=migrexit:3", "v1", "v2")
	r.setState(State{Current: "v1", Pending: "v2", Attempts: map[string]int{"v2": 1}, ExpectedCertFingerprint: fpA})
	clk, probe := newFakeClock(), &probeVar{fp: fpA}
	data := &fakeData{info: SchemaInfo{MinCompatible: 9, SupportedLevel: 3}}
	cfg := r.trialCfg(clk, data, probe, nil)
	if err := os.WriteFile(filepath.Join(cfg.DataDir, minclient.File), []byte("not json"), 0o600); err != nil {
		t.Fatal(err)
	}
	res := r.drive(cfg, clk, nil)
	if res.err == nil || res.code != ExitLauncherError || r.started() != "v2" {
		t.Fatalf("%+v started %q", res, r.started())
	}
	if len(data.restores) != 0 {
		t.Fatalf("nothing may be restored over a data dir whose floor is unreadable: %v", data.restores)
	}
	if s := r.state(); s.IsBad("v2") || s.Pending != "v2" {
		t.Fatalf("the rollback must be retried next launch: %+v", s)
	}
}
