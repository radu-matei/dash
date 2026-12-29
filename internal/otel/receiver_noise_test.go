package otel

import "testing"

func TestIsNoiseSpan(t *testing.T) {
	cases := []struct {
		name string
		span Span
		want bool
	}{
		{"parentless connect", Span{Name: "connect"}, true},
		{"Spin setup", Span{Name: "connect", Scope: "spin"}, true},
		{"guest root", Span{Name: "connect", Scope: "my.app"}, false},
		{"guest SQLite root", Span{Name: "spin_sqlite.execute", Scope: "my.app"}, false},
		{"parentless connect with detail", Span{Name: "connect sqlite"}, true},
		{"parented connect kept", Span{Name: "connect", ParentID: "abc"}, false},
		{"parentless sqlite open", Span{Name: "spin_sqlite.open"}, true},
		{"parentless sqlite execute", Span{Name: "spin_sqlite.execute"}, true},
		{"detached client sqlite execute", Span{Name: "spin_sqlite.execute", Kind: "client"}, false},
		{"parented sqlite kept", Span{Name: "spin_sqlite.execute", ParentID: "abc"}, false},
		{"sql-named span via db.system.name", Span{Name: "SELECT * FROM todos", Attrs: map[string]string{"db.system.name": "sqlite"}}, true},
		{"sql-named span via db.system", Span{Name: "INSERT INTO t VALUES (?)", Attrs: map[string]string{"db.system": "sqlite"}}, true},
		{"parented sql span kept", Span{Name: "SELECT 1", ParentID: "abc", Attrs: map[string]string{"db.system.name": "sqlite"}}, false},
		{"parentless request kept", Span{Name: "POST /...", Attrs: map[string]string{"http.request.method": "POST"}}, false},
		{"execute_wasm kept", Span{Name: "execute_wasm_component todo"}, false},
	}
	for _, c := range cases {
		if got := isNoiseSpan(c.span); got != c.want {
			t.Errorf("%s: isNoiseSpan = %v, want %v", c.name, got, c.want)
		}
	}
}
