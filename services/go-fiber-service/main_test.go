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

[[if .RootKind.Name]]const testBasePath = "/[[.RootKind.Collection]]/org-1/[[.ServiceName]]"
[[else]]const testBasePath = "/users/usr-1/[[.ServiceName]]"
[[end]]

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
[[if .RootKind.Name]]	req.Header.Set("X-Plat5-Member-Id", "mem-1")
[[else]]	req.Header.Set("X-Plat5-User-Id", "usr-1")
[[end]]	req.Header.Set("X-Plat5-Operator-Id", "op-1")
	req.Header.Set("X-Request-ID", "req-1")
	res, err := app.Test(req)
	if err != nil || res.StatusCode != http.StatusOK {
		t.Fatalf("GET: err=%v status=%d", err, res.StatusCode)
	}
	var got map[string]string
	if err := json.NewDecoder(res.Body).Decode(&got); err != nil {
		t.Fatal(err)
	}
[[if .RootKind.Name]]	if got["member_id"] != "mem-1" || got["operator_id"] != "op-1" || got["request_id"] != "req-1" {
[[else]]	if got["user_id"] != "usr-1" || got["operator_id"] != "op-1" || got["request_id"] != "req-1" {
[[end]]		t.Fatalf("unexpected context payload: %+v", got)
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
[[if .RootKind.Name]]	ok.Header.Set("X-Plat5-Member-Id", "mem-1")
[[else]]	ok.Header.Set("X-Plat5-User-Id", "usr-1")
[[end]]	res, err = app.Test(ok)
	if err != nil || res.StatusCode != http.StatusCreated {
		t.Fatalf("POST item: err=%v status=%d", err, res.StatusCode)
	}
	var created map[string]string
	if err := json.NewDecoder(res.Body).Decode(&created); err != nil {
		t.Fatal(err)
	}
[[if .RootKind.Name]]	if created["id"] == "" || created["name"] != "Widget" || created["created_by"] != "mem-1" {
[[else]]	if created["id"] == "" || created["name"] != "Widget" || created["created_by"] != "usr-1" {
[[end]]		t.Fatalf("unexpected created item: %+v", created)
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
		case "REQUIRE_UPSTREAM_SIGNATURE":
			return "true"
		case "UPSTREAM_SIGNING_AUTHORITIES":
			return "svc.internal:3000"
		default:
			return ""
		}
	})
	if err != nil {
		t.Fatal(err)
	}
	verifier.now = func() time.Time { return now }
	app := newApp("[[.ServiceName]]", "/[[.ServiceName]]", verifier)

	signReqHost := func(priv ed25519.PrivateKey, plane, kid string, ts int64, host, method, path string, body []byte, digest string, p5Headers map[string]string, reqID string) *http.Request {
		req := httptest.NewRequest(method, "http://"+host+path, bytes.NewReader(body))
		req.Host = host
		if len(body) > 0 {
			req.Header.Set("Content-Type", "application/json")
		}
		if reqID != "" {
			req.Header.Set("X-Request-ID", reqID)
		}
		if digest != "" {
			req.Header.Set(headerContentDigest, digest)
		}
		type kv struct{ k, v string }
		var sorted []kv
		for k, v := range p5Headers {
			req.Header.Set(k, v)
			sorted = append(sorted, kv{strings.ToLower(k), v})
		}
		sort.Slice(sorted, func(i, j int) bool {
			if sorted[i].k != sorted[j].k {
				return sorted[i].k < sorted[j].k
			}
			return sorted[i].v < sorted[j].v
		})
		var payload strings.Builder
		fmt.Fprintf(&payload, "v2\n%s\n%s\n%d\n%s\n%s\n%s\n%s\n%s\n",
			plane, kid, ts, strings.ToLower(host), strings.ToUpper(method), path, reqID, digest)
		for _, h := range sorted {
			payload.WriteString(h.k + ":" + h.v + "\n")
		}
		sig := ed25519.Sign(priv, []byte(payload.String()))
		req.Header.Set(headerSignature, fmt.Sprintf("v2,plane=%s,kid=%s,t=%d,sig=%s",
			plane, kid, ts, base64.RawURLEncoding.EncodeToString(sig)))
		return req
	}

	signReqWithDigest := func(priv ed25519.PrivateKey, plane, kid string, ts int64, method, path string, body []byte, digest string, p5Headers map[string]string, reqID string) *http.Request {
		return signReqHost(priv, plane, kid, ts, "svc.internal:3000", method, path, body, digest, p5Headers, reqID)
	}

	signReq := func(priv ed25519.PrivateKey, plane, kid string, ts int64, method, path string, body []byte, p5Headers map[string]string, reqID string) *http.Request {
		digest := ""
		if len(body) <= maxDigestBodyBytes {
			sum := sha256.Sum256(body)
			digest = "sha-256=:" + base64.StdEncoding.EncodeToString(sum[:]) + ":"
		}
		return signReqWithDigest(priv, plane, kid, ts, method, path, body, digest, p5Headers, reqID)
	}

	// 1. Valid customer-signed POST passes.
	body := []byte(`{"name":"Signed Item"}`)
	req := signReq(custPriv, "customer", "cust1", now.Unix(), http.MethodPost, testBasePath+"/items", body, map[string]string{"X-Plat5-Member-Id": "mem-1"}, "req-sig-1")
	res, err := app.Test(req)
	if err != nil || res.StatusCode != http.StatusCreated {
		t.Fatalf("valid signed POST: err=%v status=%d", err, res.StatusCode)
	}

	// 2. Valid operator-signed GET with empty-body Content-Digest passes.
	req = signReq(opPriv, "operator", "op1", now.Unix(), http.MethodGet, testBasePath, nil, map[string]string{"X-Plat5-Operator-Id": "op-1"}, "req-op-1")
	if got := req.Header.Get(headerContentDigest); got != "sha-256=:47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=:" {
		t.Fatalf("empty body digest = %q", got)
	}
	res, err = app.Test(req)
	if err != nil || res.StatusCode != http.StatusOK {
		t.Fatalf("valid operator GET: err=%v status=%d", err, res.StatusCode)
	}

	// 2b. Empty body signed without Content-Digest returns 401.
	req = signReqWithDigest(custPriv, "customer", "cust1", now.Unix(), http.MethodGet, testBasePath, nil, "", map[string]string{"X-Plat5-Member-Id": "mem-1"}, "req-empty-nodigest")
	res, err = app.Test(req)
	if err != nil || res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("missing Content-Digest on empty body: err=%v status=%d, want 401", err, res.StatusCode)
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

	// 5. Non-empty body (<= 64 KiB) signed without Content-Digest returns 401.
	req = signReqWithDigest(custPriv, "customer", "cust1", now.Unix(), http.MethodPost, testBasePath+"/items", body, "", map[string]string{"X-Plat5-Member-Id": "mem-1"}, "req-no-digest")
	res, err = app.Test(req)
	if err != nil || res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("missing Content-Digest on non-empty body: err=%v status=%d, want 401", err, res.StatusCode)
	}

	// 6. Body > 64 KiB: omitted Content-Digest passes signature verification (reaches handler -> 422),
	//    while present-but-wrong Content-Digest still fails with 401.
	largeBody := []byte(`{"name":"` + strings.Repeat("a", maxDigestBodyBytes+16) + `"}`)
	req = signReqWithDigest(custPriv, "customer", "cust1", now.Unix(), http.MethodPost, testBasePath+"/items", largeBody, "", map[string]string{"X-Plat5-Member-Id": "mem-1"}, "req-large-nodigest")
	res, err = app.Test(req)
	if err != nil || res.StatusCode != http.StatusUnprocessableEntity {
		t.Fatalf("large body without Content-Digest: err=%v status=%d, want 422 (passed signature check)", err, res.StatusCode)
	}
	wrongLargeDigest := "sha-256=:47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=:"
	req = signReqWithDigest(custPriv, "customer", "cust1", now.Unix(), http.MethodPost, testBasePath+"/items", largeBody, wrongLargeDigest, map[string]string{"X-Plat5-Member-Id": "mem-1"}, "req-large-baddigest")
	res, err = app.Test(req)
	if err != nil || res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("large body with wrong Content-Digest: err=%v status=%d, want 401", err, res.StatusCode)
	}

	// 7. Wrong plane (customer key signing plane=operator) returns 401.
	req = signReq(custPriv, "operator", "cust1", now.Unix(), http.MethodGet, testBasePath, nil, map[string]string{"X-Plat5-Member-Id": "mem-1"}, "req-plane")
	res, err = app.Test(req)
	if err != nil || res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("wrong plane: err=%v status=%d, want 401", err, res.StatusCode)
	}

	// 8. Duplicate X-Plat5-Signature, Content-Digest, or X-Request-ID headers return 401.
	req = signReq(custPriv, "customer", "cust1", now.Unix(), http.MethodGet, testBasePath, nil, map[string]string{"X-Plat5-Member-Id": "mem-1"}, "req-dup-sig")
	req.Header.Add(headerSignature, req.Header.Get(headerSignature))
	if res, err = app.Test(req); err != nil || res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("duplicate X-Plat5-Signature: err=%v status=%d, want 401", err, res.StatusCode)
	}
	req = signReq(custPriv, "customer", "cust1", now.Unix(), http.MethodGet, testBasePath, nil, map[string]string{"X-Plat5-Member-Id": "mem-1"}, "req-dup-digest")
	req.Header.Add(headerContentDigest, req.Header.Get(headerContentDigest))
	if res, err = app.Test(req); err != nil || res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("duplicate Content-Digest: err=%v status=%d, want 401", err, res.StatusCode)
	}
	req = signReq(custPriv, "customer", "cust1", now.Unix(), http.MethodGet, testBasePath, nil, map[string]string{"X-Plat5-Member-Id": "mem-1"}, "req-dup-reqid")
	req.Header.Add("X-Request-ID", "req-dup-reqid-2")
	if res, err = app.Test(req); err != nil || res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("duplicate X-Request-ID: err=%v status=%d, want 401", err, res.StatusCode)
	}

	// 9. Strict signature parser rejects leading +/-/0 timestamps, non-canonical base64url bits, and embedded CR/LF.
	validSigB64 := base64.RawURLEncoding.EncodeToString(make([]byte, ed25519.SignatureSize))
	for _, badHdr := range []string{
		fmt.Sprintf("v2,plane=customer,kid=cust1,t=+1700000000,sig=%s", validSigB64),
		fmt.Sprintf("v2,plane=customer,kid=cust1,t=01700000000,sig=%s", validSigB64),
		fmt.Sprintf("v2,plane=customer,kid=cust1,t=1700000000,sig=%sB", validSigB64[:len(validSigB64)-1]),
		fmt.Sprintf("v2,plane=customer,kid=cust1,t=1700000000,sig=%s\n%s", validSigB64[:10], validSigB64[10:]),
	} {
		if _, _, _, _, perr := parseSignatureV2(badHdr); perr == nil {
			t.Fatalf("parseSignatureV2(%q): expected error, got nil", badHdr)
		}
	}

	// 10. UPSTREAM_SIGNING_AUTHORITIES rejects mismatched authority (even when cryptographically valid) and invalid config.
	if _, err := newSignatureVerifierFromEnv(func(k string) string {
		if k == "UPSTREAM_SIGNING_AUTHORITIES" {
			return "http://svc.internal:3000"
		}
		return ""
	}); err == nil {
		t.Fatal("expected error for invalid UPSTREAM_SIGNING_AUTHORITIES")
	}
	emptyDigest := "sha-256=:47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=:"
	req = signReqHost(custPriv, "customer", "cust1", now.Unix(), "evil.internal:3000", http.MethodGet, testBasePath, nil, emptyDigest, map[string]string{"X-Plat5-Member-Id": "mem-1"}, "req-bad-auth")
	if res, err = app.Test(req); err != nil || res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("disallowed authority: err=%v status=%d, want 401", err, res.StatusCode)
	}

	// 11. Staged rollout: REQUIRE_UPSTREAM_SIGNATURE=true rejects unsigned requests;
	//     REQUIRE_UPSTREAM_SIGNATURE=false allows unsigned requests while still rejecting invalid or duplicate signatures.
	unsignedReq := httptest.NewRequest(http.MethodGet, "http://svc.internal:3000"+testBasePath, nil)
	unsignedReq.Host = "svc.internal:3000"
	if res, err = app.Test(unsignedReq); err != nil || res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("unsigned request with REQUIRE_UPSTREAM_SIGNATURE=true: err=%v status=%d, want 401", err, res.StatusCode)
	}

	stagedVerifier, err := newSignatureVerifierFromEnv(func(k string) string {
		switch k {
		case "UPSTREAM_SIGNING_PUBLIC_KEYS":
			return "cust1=" + base64.RawURLEncoding.EncodeToString(custPub)
		case "REQUIRE_UPSTREAM_SIGNATURE":
			return "false"
		default:
			return ""
		}
	})
	if err != nil {
		t.Fatal(err)
	}
	stagedVerifier.now = func() time.Time { return now }
	stagedApp := newApp("[[.ServiceName]]", "/[[.ServiceName]]", stagedVerifier)

	unsignedReq = httptest.NewRequest(http.MethodGet, "http://svc.internal:3000"+testBasePath, nil)
	unsignedReq.Host = "svc.internal:3000"
	if res, err = stagedApp.Test(unsignedReq); err != nil || res.StatusCode != http.StatusOK {
		t.Fatalf("unsigned request with REQUIRE_UPSTREAM_SIGNATURE=false: err=%v status=%d, want 200", err, res.StatusCode)
	}
	badSigReq := httptest.NewRequest(http.MethodGet, "http://svc.internal:3000"+testBasePath, nil)
	badSigReq.Host = "svc.internal:3000"
	badSigReq.Header.Set(headerSignature, "v2,plane=customer,kid=cust1,t=1700000000,sig="+validSigB64)
	if res, err = stagedApp.Test(badSigReq); err != nil || res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("invalid signature with REQUIRE_UPSTREAM_SIGNATURE=false: err=%v status=%d, want 401", err, res.StatusCode)
	}
	dupSigStaged := signReq(custPriv, "customer", "cust1", now.Unix(), http.MethodGet, testBasePath, nil, map[string]string{"X-Plat5-Member-Id": "mem-1"}, "req-staged-dup")
	dupSigStaged.Header.Add(headerSignature, dupSigStaged.Header.Get(headerSignature))
	if res, err = stagedApp.Test(dupSigStaged); err != nil || res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("duplicate signature with REQUIRE_UPSTREAM_SIGNATURE=false: err=%v status=%d, want 401", err, res.StatusCode)
	}
}
