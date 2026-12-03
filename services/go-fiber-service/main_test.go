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

const testBasePath = "/[[.RootKind.Collection]]/org-1/[[.ServiceName]]"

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
	app := newApp("[[.ServiceName]]", "/[[.ServiceName]]", nil)

	// GET extracts typed X-Plat5-* headers.
	req := httptest.NewRequest(http.MethodGet, testBasePath, nil)
	req.Header.Set("X-Plat5-Member-Id", "mem-1")
	req.Header.Set("X-Plat5-Operator-Id", "op-1")
	req.Header.Set("X-Request-ID", "req-1")
	res, err := app.Test(req)
	if err != nil || res.StatusCode != http.StatusOK {
		t.Fatalf("GET: err=%v status=%d", err, res.StatusCode)
	}
	var got map[string]string
	if err := json.NewDecoder(res.Body).Decode(&got); err != nil {
		t.Fatal(err)
	}
	if got["member_id"] != "mem-1" || got["operator_id"] != "op-1" || got["request_id"] != "req-1" {
		t.Fatalf("unexpected context payload: %+v", got)
	}

	// POST validates body and sets audit headers.
	bad := httptest.NewRequest(http.MethodPost, testBasePath+"/items", strings.NewReader(`{"name":"  "}`))
	bad.Header.Set("Content-Type", "application/json")
	bad.Header.Set("X-Request-ID", "req-bad")
	res, err = app.Test(bad)
	if err != nil || res.StatusCode != http.StatusUnprocessableEntity {
		t.Fatalf("invalid POST: err=%v status=%d", err, res.StatusCode)
	}

	ok := httptest.NewRequest(http.MethodPost, testBasePath+"/items", strings.NewReader(`{"name":"Widget"}`))
	ok.Header.Set("Content-Type", "application/json")
	ok.Header.Set("X-Plat5-Member-Id", "mem-1")
	res, err = app.Test(ok)
	if err != nil || res.StatusCode != http.StatusCreated {
		t.Fatalf("POST item: err=%v status=%d", err, res.StatusCode)
	}
	var created map[string]string
	if err := json.NewDecoder(res.Body).Decode(&created); err != nil {
		t.Fatal(err)
	}
	if created["id"] == "" || created["name"] != "Widget" || created["created_by"] != "mem-1" {
		t.Fatalf("unexpected created item: %+v", created)
	}
	if res.Header.Get(headerAuditCreated) != created["id"] {
		t.Fatalf("X-Plat5-Audit-Created = %q, want %q", res.Header.Get(headerAuditCreated), created["id"])
	}
	if !strings.Contains(res.Header.Get(headerAuditDetails), `"name":"Widget"`) {
		t.Fatalf("X-Plat5-Audit-Details = %q", res.Header.Get(headerAuditDetails))
	}
}

func TestSignatureVerificationV2(t *testing.T) {
	// Fail-closed at startup when REQUIRE_UPSTREAM_SIGNATURE=true with no keys.
	if _, err := newSignatureVerifierFromEnv(func(k string) string {
		if k == "REQUIRE_UPSTREAM_SIGNATURE" {
			return "true"
		}
		return ""
	}); err == nil {
		t.Fatal("expected fail-closed error when REQUIRE_UPSTREAM_SIGNATURE=true without keys")
	}

	custPriv := ed25519.NewKeyFromSeed(bytes.Repeat([]byte{7}, ed25519.SeedSize))
	custPub := custPriv.Public().(ed25519.PublicKey)
	opPriv := ed25519.NewKeyFromSeed(bytes.Repeat([]byte{9}, ed25519.SeedSize))
	opPub := opPriv.Public().(ed25519.PublicKey)

	now := time.Unix(1700000000, 0).UTC()
	verifier, err := newSignatureVerifierFromEnv(func(k string) string {
		switch k {
		case "UPSTREAM_SIGNING_PUBLIC_KEYS":
			return "cust1=" + base64.RawURLEncoding.EncodeToString(custPub)
		case "OPERATOR_SIGNING_PUBLIC_KEYS":
			return "op1=" + base64.RawURLEncoding.EncodeToString(opPub)
		default:
			return ""
		}
	})
	if err != nil {
		t.Fatal(err)
	}
	verifier.now = func() time.Time { return now }
	app := newApp("[[.ServiceName]]", "/[[.ServiceName]]", verifier)

	signReq := func(priv ed25519.PrivateKey, plane, kid string, ts int64, method, path string, body []byte, p5Headers map[string]string, reqID string) *http.Request {
		req := httptest.NewRequest(method, "http://svc.internal:3000"+path, bytes.NewReader(body))
		req.Host = "svc.internal:3000"
		if len(body) > 0 {
			req.Header.Set("Content-Type", "application/json")
		}
		if reqID != "" {
			req.Header.Set("X-Request-ID", reqID)
		}
		digest := ""
		if len(body) > 0 {
			sum := sha256.Sum256(body)
			digest = "sha-256=:" + base64.StdEncoding.EncodeToString(sum[:]) + ":"
			req.Header.Set(headerContentDigest, digest)
		}
		type kv struct{ k, v string }
		var sorted []kv
		for k, v := range p5Headers {
			req.Header.Set(k, v)
			sorted = append(sorted, kv{strings.ToLower(k), v})
		}
		sort.Slice(sorted, func(i, j int) bool { return sorted[i].k < sorted[j].k })
		var payload strings.Builder
		fmt.Fprintf(&payload, "v2\n%s\n%s\n%d\nsvc.internal:3000\n%s\n%s\n%s\n%s\n",
			plane, kid, ts, strings.ToUpper(method), path, reqID, digest)
		for _, h := range sorted {
			payload.WriteString(h.k + ":" + h.v + "\n")
		}
		sig := ed25519.Sign(priv, []byte(payload.String()))
		req.Header.Set(headerSignature, fmt.Sprintf("v2,plane=%s,kid=%s,t=%d,sig=%s",
			plane, kid, ts, base64.RawURLEncoding.EncodeToString(sig)))
		return req
	}

	// 1. Valid customer-signed POST passes.
	body := []byte(`{"name":"Signed Item"}`)
	req := signReq(custPriv, "customer", "cust1", now.Unix(), http.MethodPost, testBasePath+"/items", body, map[string]string{"X-Plat5-Member-Id": "mem-1"}, "req-sig-1")
	res, err := app.Test(req)
	if err != nil || res.StatusCode != http.StatusCreated {
		t.Fatalf("valid signed POST: err=%v status=%d", err, res.StatusCode)
	}

	// 2. Valid operator-signed GET passes.
	req = signReq(opPriv, "operator", "op1", now.Unix(), http.MethodGet, testBasePath, nil, map[string]string{"X-Plat5-Operator-Id": "op-1"}, "req-op-1")
	res, err = app.Test(req)
	if err != nil || res.StatusCode != http.StatusOK {
		t.Fatalf("valid operator GET: err=%v status=%d", err, res.StatusCode)
	}

	// 3. Tampered X-Plat5 header returns 401 envelope.
	req = signReq(custPriv, "customer", "cust1", now.Unix(), http.MethodGet, testBasePath, nil, map[string]string{"X-Plat5-Member-Id": "mem-1"}, "req-tamper")
	req.Header.Set("X-Plat5-Member-Id", "mem-evil")
	res, err = app.Test(req)
	if err != nil || res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("tampered header: err=%v status=%d, want 401", err, res.StatusCode)
	}

	// 4. Tampered body with stale Content-Digest returns 401.
	req = signReq(custPriv, "customer", "cust1", now.Unix(), http.MethodPost, testBasePath+"/items", body, map[string]string{"X-Plat5-Member-Id": "mem-1"}, "req-body")
	req.Body = http.NoBody
	req2 := httptest.NewRequest(http.MethodPost, "http://svc.internal:3000"+testBasePath+"/items", strings.NewReader(`{"name":"Tampered"}`))
	req2.Host = req.Host
	req2.Header = req.Header.Clone()
	res, err = app.Test(req2)
	if err != nil || res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("tampered body: err=%v status=%d, want 401", err, res.StatusCode)
	}

	// 5. Wrong plane (customer key signing plane=operator) returns 401.
	req = signReq(custPriv, "operator", "cust1", now.Unix(), http.MethodGet, testBasePath, nil, map[string]string{"X-Plat5-Member-Id": "mem-1"}, "req-plane")
	res, err = app.Test(req)
	if err != nil || res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("wrong plane: err=%v status=%d, want 401", err, res.StatusCode)
	}
}
