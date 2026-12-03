package main

import (
	"bytes"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sort"
	"strings"
	"testing"
	"time"
)

func TestHealthEndpoints(t *testing.T) {
	h := newInternalHandler()
	for _, path := range []string{"/health/live", "/health/ready"} {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"healthy"`) {
			t.Fatalf("GET %s: status=%d body=%s", path, rec.Code, rec.Body.String())
		}
	}
}

func TestContextExtractionAndCreateItem(t *testing.T) {
	app := newApp("service", "/service", nil)

	req := httptest.NewRequest(http.MethodGet, "/orgs/org-1/service", nil)
	req.Header.Set("X-Plat5-Member-Id", "mem-1")
	req.Header.Set("X-Plat5-Operator-Id", "op-1")
	req.Header.Set("X-Request-ID", "req-1")
	res, err := app.Test(req)
	if err != nil || res.StatusCode != http.StatusOK {
		t.Fatalf("GET: err=%v status=%d", err, res.StatusCode)
	}
	var got map[string]string
	_ = json.NewDecoder(res.Body).Decode(&got)
	if got["member_id"] != "mem-1" || got["operator_id"] != "op-1" {
		t.Fatalf("unexpected payload: %+v", got)
	}

	ok := httptest.NewRequest(http.MethodPost, "/orgs/org-1/service/items", strings.NewReader(`{"name":"SSO Item"}`))
	ok.Header.Set("Content-Type", "application/json")
	ok.Header.Set("X-Plat5-Member-Id", "mem-1")
	res, err = app.Test(ok)
	if err != nil || res.StatusCode != http.StatusCreated {
		t.Fatalf("POST item: err=%v status=%d", err, res.StatusCode)
	}
	var created map[string]string
	_ = json.NewDecoder(res.Body).Decode(&created)
	if res.Header.Get(headerAuditCreated) != created["id"] {
		t.Fatalf("missing audit created header")
	}
}

func TestSignatureVerificationV2(t *testing.T) {
	if _, err := newSignatureVerifierFromEnv(func(k string) string {
		if k == "REQUIRE_UPSTREAM_SIGNATURE" {
			return "true"
		}
		return ""
	}); err == nil {
		t.Fatal("expected fail-closed error")
	}

	custPriv := ed25519.NewKeyFromSeed(bytes.Repeat([]byte{2}, ed25519.SeedSize))
	custPub := custPriv.Public().(ed25519.PublicKey)
	now := time.Unix(1700000000, 0).UTC()
	verifier, err := newSignatureVerifierFromEnv(func(k string) string {
		if k == "UPSTREAM_SIGNING_PUBLIC_KEYS" {
			return "k1=" + base64.RawURLEncoding.EncodeToString(custPub)
		}
		return ""
	})
	if err != nil {
		t.Fatal(err)
	}
	verifier.now = func() time.Time { return now }
	app := newApp("service", "/service", verifier)

	sign := func(plane, method, path string, body []byte, p5 map[string]string) *http.Request {
		req := httptest.NewRequest(method, "http://service:3000"+path, bytes.NewReader(body))
		req.Host = "service:3000"
		req.Header.Set("X-Request-ID", "req-1")
		digest := ""
		if len(body) > 0 {
			req.Header.Set("Content-Type", "application/json")
			sum := sha256.Sum256(body)
			digest = "sha-256=:" + base64.StdEncoding.EncodeToString(sum[:]) + ":"
			req.Header.Set(headerContentDigest, digest)
		}
		type kv struct{ k, v string }
		var sorted []kv
		for k, v := range p5 {
			req.Header.Set(k, v)
			sorted = append(sorted, kv{strings.ToLower(k), v})
		}
		sort.Slice(sorted, func(i, j int) bool { return sorted[i].k < sorted[j].k })
		var b strings.Builder
		fmt.Fprintf(&b, "v2\n%s\nk1\n%d\nservice:3000\n%s\n%s\nreq-1\n%s\n", plane, now.Unix(), method, path, digest)
		for _, h := range sorted {
			b.WriteString(h.k + ":" + h.v + "\n")
		}
		sig := ed25519.Sign(custPriv, []byte(b.String()))
		req.Header.Set(headerSignature, fmt.Sprintf("v2,plane=%s,kid=k1,t=%d,sig=%s", plane, now.Unix(), base64.RawURLEncoding.EncodeToString(sig)))
		return req
	}

	res, err := app.Test(sign("customer", http.MethodGet, "/orgs/org-1/service", nil, map[string]string{"X-Plat5-Member-Id": "mem-1"}))
	if err != nil || res.StatusCode != http.StatusOK {
		t.Fatalf("valid signed GET: %v %d", err, res.StatusCode)
	}
	res, err = app.Test(sign("operator", http.MethodGet, "/orgs/org-1/service", nil, map[string]string{"X-Plat5-Member-Id": "mem-1"}))
	if err != nil || res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("wrong plane: %v %d, want 401", err, res.StatusCode)
	}
}
