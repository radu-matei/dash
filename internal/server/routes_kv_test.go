package server

import (
	"bytes"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
)

type kvTestRunner string

func (r kvTestRunner) ListenAddr() string { return string(r) }

func TestKVProxyPreservesKeyAndValue(t *testing.T) {
	const base = "/api/kv/stores/my-store/keys"
	const upstream = "/internal/kv-explorer/api/stores/my-store"
	payload := []byte{0, 255, 1, 42}
	for _, tc := range []struct {
		method, path, wantMethod, wantPath string
	}{
		{"GET", "", "GET", ""},
		{"GET", "/", "GET", ""},
		{"GET", "/a%3Fb%23c%25%3A%2Fd", "GET", "/keys/a%3Fb%23c%25:%2Fd"},
		{"PUT", "/%25FF%252F%2F", "POST", "/keys/%25FF%252F%2F"},
		{"DELETE", "/space%20%2B+", "DELETE", "/keys/space%20%2B%2B"},
		{"GET", "/dir/keys/sub", "GET", "/keys/dir%2Fkeys%2Fsub"},
		{"PUT", "/..%2F..%2Fkeys%2F%2F", "POST", "/keys/..%2F..%2Fkeys%2F%2F"},
		{"GET", "?key=.", "GET", "/keys/%2E"},
		{"PUT", "?key=..", "POST", "/keys/%2E%2E"},
		{"DELETE", "?key=", "DELETE", "/keys/"},
		{"GET", "?key=" + url.QueryEscape("é/🚀 +"), "GET", "/keys/%C3%A9%2F%F0%9F%9A%80%20%2B"},
	} {
		t.Run(tc.method+tc.path, func(t *testing.T) {
			spin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != tc.wantMethod || r.RequestURI != upstream+tc.wantPath {
					t.Errorf("got %s %s, want %s %s", r.Method, r.RequestURI, tc.wantMethod, upstream+tc.wantPath)
				}
				if r.Method == http.MethodPost {
					data, err := io.ReadAll(r.Body)
					if err != nil || !bytes.Equal(data, payload) || r.Header.Get("Content-Type") != "application/octet-stream" {
						t.Errorf("raw body changed: %v, %v", data, err)
					}
				}
				w.Header().Set("X-Kv-Size", "4")
				w.Write(payload)
			}))
			defer spin.Close()
			mux := http.NewServeMux()
			mux.HandleFunc("/api/kv/stores/", kvProxyHandler(kvTestRunner(spin.URL+"/")))
			req := httptest.NewRequest(tc.method, base+tc.path, nil)
			if tc.method == http.MethodPut {
				req = httptest.NewRequest(tc.method, base+tc.path, bytes.NewReader(payload))
				req.Header.Set("Content-Type", "application/octet-stream")
			}
			rec := httptest.NewRecorder()
			mux.ServeHTTP(rec, req)
			if rec.Code != 200 || !bytes.Equal(rec.Body.Bytes(), payload) || rec.Header().Get("X-Kv-Size") != "4" {
				t.Fatalf("response: %d %v", rec.Code, rec.Body)
			}
		})
	}
}

func TestKVProxyRejectsAmbiguousPaths(t *testing.T) {
	handler := kvProxyHandler(kvTestRunner("http://unused.invalid"))
	for _, route := range []string{
		"default/keys-extra/item", "default/other/keys/item", "default%2Fkeys%2Fother/keys/a",
		"%2E%2E/keys/test", "default/keys/%FF", "default/keys?key=%FF",
		"default/keys?key=a&key=b", "default/keys/a?key=b", "default/keys?other=a",
	} {
		rec := httptest.NewRecorder()
		handler(rec, httptest.NewRequest(http.MethodDelete, "/api/kv/stores/"+route, nil))
		if rec.Code != http.StatusBadRequest {
			t.Errorf("%s: got HTTP %d", route, rec.Code)
		}
	}
}
