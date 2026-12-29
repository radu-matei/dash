package process

import "testing"

func TestBuildStatusFollowsChildOnCompletion(t *testing.T) {
	for _, final := range []Status{StatusStopped, StatusRunning, StatusError} {
		runner := New("", nil, nil, nil)
		if !runner.BeginBuild() || runner.BeginBuild() {
			t.Fatal("only one build can be in progress")
		}
		runner.status.Store(int32(final))
		if runner.Status().String() != "building" {
			t.Fatal("child status should not hide an ongoing build")
		}
		runner.EndBuild()
		if runner.Status() != final {
			t.Fatalf("got %s, expected %s after build", runner.Status(), final)
		}
	}
}
