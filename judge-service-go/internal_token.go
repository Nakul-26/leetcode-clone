package main

import (
	"crypto/subtle"
	"net/http"
	"os"
	"strings"
)

// internalTokenHeader carries JUDGE_INTERNAL_TOKEN on HTTP calls to the judge.
const internalTokenHeader = "X-Judge-Token"

// internalTokenGate puts a shared secret in front of the judge's HTTP endpoints (/run,
// /raw-run, /stats), which run code and have no login of their own: until now only the
// network (the port is not published) kept anyone else from calling them. With
// JUDGE_INTERNAL_TOKEN set, a request must carry the same value in X-Judge-Token (the API sends
// it when it has the variable too). Unset leaves the endpoints as they were, so judge and API
// can be deployed in either order. /health stays open for container health checks, and the
// RabbitMQ request/reply path does not go through HTTP, so it is unaffected.
func internalTokenGate(next http.Handler) http.Handler {
	token := strings.TrimSpace(os.Getenv("JUDGE_INTERNAL_TOKEN"))
	if token == "" {
		return next
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/health" {
			next.ServeHTTP(w, r)
			return
		}
		got := r.Header.Get(internalTokenHeader)
		if subtle.ConstantTimeCompare([]byte(got), []byte(token)) != 1 {
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}
		next.ServeHTTP(w, r)
	})
}
