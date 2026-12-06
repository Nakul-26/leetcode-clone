package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestInternalTokenGate(t *testing.T) {
	ok := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusOK) })
	call := func(h http.Handler, path, token string) int {
		req := httptest.NewRequest(http.MethodPost, path, nil)
		if token != "" {
			req.Header.Set(internalTokenHeader, token)
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec.Code
	}

	t.Setenv("JUDGE_INTERNAL_TOKEN", "")
	if got := call(internalTokenGate(ok), "/run", ""); got != http.StatusOK {
		t.Errorf("unset token must leave the endpoints open, got %d", got)
	}

	t.Setenv("JUDGE_INTERNAL_TOKEN", "s3cret")
	h := internalTokenGate(ok)
	for _, path := range []string{"/run", "/raw-run", "/stats"} {
		if got := call(h, path, ""); got != http.StatusUnauthorized {
			t.Errorf("%s without a token: got %d, want 401", path, got)
		}
		if got := call(h, path, "wrong"); got != http.StatusUnauthorized {
			t.Errorf("%s with a wrong token: got %d, want 401", path, got)
		}
		if got := call(h, path, "s3cret"); got != http.StatusOK {
			t.Errorf("%s with the token: got %d, want 200", path, got)
		}
	}
	if got := call(h, "/health", ""); got != http.StatusOK {
		t.Errorf("/health must stay open for health checks, got %d", got)
	}
}
