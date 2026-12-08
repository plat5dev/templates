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
		switch k {
		case "UPSTREAM_SIGNING_PUBLIC_KEYS":
			return "k1=" + base64.RawURLEncoding.EncodeToString(custPub)
		case "REQUIRE_UPSTREAM_SIGNATURE":
			return "true"
		case "UPSTREAM_SIGNING_AUTHORITIES":
			return "service:3000"
		default:
			return ""
		}
	})
	if err != nil {
		t.Fatal(err)
	}
	verifier.now = func() time.Time { return now }
	app := newApp("service", "/service", verifier)

	signHost := func(plane, host, method, path string, body []byte, digest string, p5 map[string]string) *http.Request {
		req := httptest.NewRequest(method, "http://"+host+path, bytes.NewReader(body))
		req.Host = host
		req.Header.Set("X-Request-ID", "req-1")
		if len(body) > 0 {
			req.Header.Set("Content-Type", "application/json")
		}
		if digest != "" {
			req.Header.Set(headerContentDigest, digest)
		}
		type kv struct{ k, v string }
		var sorted []kv
		for k, v := range p5 {
			req.Header.Set(k, v)
			sorted = append(sorted, kv{strings.ToLower(k), v})
		}
		sort.Slice(sorted, func(i, j int) bool {
			if sorted[i].k != sorted[j].k {
				return sorted[i].k < sorted[j].k
			}
			return sorted[i].v < sorted[j].v
		})
		var b strings.Builder
		fmt.Fprintf(&b, "v2\n%s\nk1\n%d\n%s\n%s\n%s\nreq-1\n%s\n", plane, now.Unix(), strings.ToLower(host), method, path, digest)
		for _, h := range sorted {
			b.WriteString(h.k + ":" + h.v + "\n")
		}
		sig := ed25519.Sign(custPriv, []byte(b.String()))
		req.Header.Set(headerSignature, fmt.Sprintf("v2,plane=%s,kid=k1,t=%d,sig=%s", plane, now.Unix(), base64.RawURLEncoding.EncodeToString(sig)))
		return req
	}

	signWithDigest := func(plane, method, path string, body []byte, digest string, p5 map[string]string) *http.Request {
		return signHost(plane, "service:3000", method, path, body, digest, p5)
	}

	sign := func(plane, method, path string, body []byte, p5 map[string]string) *http.Request {
		digest := ""
		if len(body) <= maxDigestBodyBytes {
			sum := sha256.Sum256(body)
			digest = "sha-256=:" + base64.StdEncoding.EncodeToString(sum[:]) + ":"
		}
		return signWithDigest(plane, method, path, body, digest, p5)
	}

	res, err := app.Test(sign("customer", http.MethodGet, "/orgs/org-1/service", nil, map[string]string{"X-Plat5-Member-Id": "mem-1"}))
	if err != nil || res.StatusCode != http.StatusOK {
		t.Fatalf("valid signed GET: %v %d", err, res.StatusCode)
	}
	// Empty body without Content-Digest returns 401.
	res, err = app.Test(signWithDigest("customer", http.MethodGet, "/orgs/org-1/service", nil, "", map[string]string{"X-Plat5-Member-Id": "mem-1"}))
	if err != nil || res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("missing Content-Digest on empty body: %v %d, want 401", err, res.StatusCode)
	}
	postBody := []byte(`{"name":"Signed SSO Item"}`)
	res, err = app.Test(sign("customer", http.MethodPost, "/orgs/org-1/service/items", postBody, map[string]string{"X-Plat5-Member-Id": "mem-1"}))
	if err != nil || res.StatusCode != http.StatusCreated {
		t.Fatalf("valid signed POST: %v %d", err, res.StatusCode)
	}
	// Non-empty body (<= 64 KiB) without Content-Digest returns 401.
	res, err = app.Test(signWithDigest("customer", http.MethodPost, "/orgs/org-1/service/items", postBody, "", map[string]string{"X-Plat5-Member-Id": "mem-1"}))
	if err != nil || res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("missing Content-Digest on non-empty body: %v %d, want 401", err, res.StatusCode)
	}
	// Body > 64 KiB: omitted Content-Digest passes signature verification (reaches handler -> 422),
	// while present-but-wrong Content-Digest returns 401.
	largeBody := []byte(`{"name":"` + strings.Repeat("a", maxDigestBodyBytes+16) + `"}`)
	res, err = app.Test(signWithDigest("customer", http.MethodPost, "/orgs/org-1/service/items", largeBody, "", map[string]string{"X-Plat5-Member-Id": "mem-1"}))
	if err != nil || res.StatusCode != http.StatusUnprocessableEntity {
		t.Fatalf("large body without Content-Digest: %v %d, want 422", err, res.StatusCode)
	}
	emptyDigest := "sha-256=:47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=:"
	res, err = app.Test(signWithDigest("customer", http.MethodPost, "/orgs/org-1/service/items", largeBody, emptyDigest, map[string]string{"X-Plat5-Member-Id": "mem-1"}))
	if err != nil || res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("large body with wrong Content-Digest: %v %d, want 401", err, res.StatusCode)
	}
	res, err = app.Test(sign("operator", http.MethodGet, "/orgs/org-1/service", nil, map[string]string{"X-Plat5-Member-Id": "mem-1"}))
	if err != nil || res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("wrong plane: %v %d, want 401", err, res.StatusCode)
	}

	// Duplicate X-Plat5-Signature, Content-Digest, or X-Request-ID headers return 401.
	dupSig := sign("customer", http.MethodGet, "/orgs/org-1/service", nil, map[string]string{"X-Plat5-Member-Id": "mem-1"})
	dupSig.Header.Add(headerSignature, dupSig.Header.Get(headerSignature))
	if res, err = app.Test(dupSig); err != nil || res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("duplicate X-Plat5-Signature: %v %d, want 401", err, res.StatusCode)
	}
	dupDigest := sign("customer", http.MethodGet, "/orgs/org-1/service", nil, map[string]string{"X-Plat5-Member-Id": "mem-1"})
	dupDigest.Header.Add(headerContentDigest, dupDigest.Header.Get(headerContentDigest))
	if res, err = app.Test(dupDigest); err != nil || res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("duplicate Content-Digest: %v %d, want 401", err, res.StatusCode)
	}
	dupReqID := sign("customer", http.MethodGet, "/orgs/org-1/service", nil, map[string]string{"X-Plat5-Member-Id": "mem-1"})
	dupReqID.Header.Add("X-Request-ID", "req-2")
	if res, err = app.Test(dupReqID); err != nil || res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("duplicate X-Request-ID: %v %d, want 401", err, res.StatusCode)
	}

	// Strict parser rejects leading +/0 timestamps, non-canonical base64url bits, and CR/LF in sig.
	zeroSigB64 := base64.RawURLEncoding.EncodeToString(make([]byte, ed25519.SignatureSize))
	for _, badHdr := range []string{
		fmt.Sprintf("v2,plane=customer,kid=k1,t=+1700000000,sig=%s", zeroSigB64),
		fmt.Sprintf("v2,plane=customer,kid=k1,t=01700000000,sig=%s", zeroSigB64),
		fmt.Sprintf("v2,plane=customer,kid=k1,t=1700000000,sig=%sB", zeroSigB64[:len(zeroSigB64)-1]),
		fmt.Sprintf("v2,plane=customer,kid=k1,t=1700000000,sig=%s\n%s", zeroSigB64[:10], zeroSigB64[10:]),
	} {
		if _, _, _, _, perr := parseSignatureV2(badHdr); perr == nil {
			t.Fatalf("parseSignatureV2(%q): expected error", badHdr)
		}
	}

	// UPSTREAM_SIGNING_AUTHORITIES rejects mismatched authority.
	res, err = app.Test(signHost("customer", "evil:3000", http.MethodGet, "/orgs/org-1/service", nil, emptyDigest, map[string]string{"X-Plat5-Member-Id": "mem-1"}))
	if err != nil || res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("disallowed authority: %v %d, want 401", err, res.StatusCode)
	}

	// Staged rollout: REQUIRE_UPSTREAM_SIGNATURE=true rejects unsigned requests;
	// REQUIRE_UPSTREAM_SIGNATURE=false allows unsigned requests while still rejecting invalid/duplicate signatures.
	unsigned := httptest.NewRequest(http.MethodGet, "http://service:3000/orgs/org-1/service", nil)
	unsigned.Host = "service:3000"
	if res, err = app.Test(unsigned); err != nil || res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("unsigned with REQUIRE_UPSTREAM_SIGNATURE=true: %v %d, want 401", err, res.StatusCode)
	}

	stagedVerifier, err := newSignatureVerifierFromEnv(func(k string) string {
		switch k {
		case "UPSTREAM_SIGNING_PUBLIC_KEYS":
			return "k1=" + base64.RawURLEncoding.EncodeToString(custPub)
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
	stagedApp := newApp("service", "/service", stagedVerifier)

	unsigned = httptest.NewRequest(http.MethodGet, "http://service:3000/orgs/org-1/service", nil)
	unsigned.Host = "service:3000"
	if res, err = stagedApp.Test(unsigned); err != nil || res.StatusCode != http.StatusOK {
		t.Fatalf("unsigned with REQUIRE_UPSTREAM_SIGNATURE=false: %v %d, want 200", err, res.StatusCode)
	}
	badSig := httptest.NewRequest(http.MethodGet, "http://service:3000/orgs/org-1/service", nil)
	badSig.Host = "service:3000"
	badSig.Header.Set(headerSignature, "v2,plane=customer,kid=k1,t=1700000000,sig="+zeroSigB64)
	if res, err = stagedApp.Test(badSig); err != nil || res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("invalid sig with REQUIRE_UPSTREAM_SIGNATURE=false: %v %d, want 401", err, res.StatusCode)
	}
	dupStaged := sign("customer", http.MethodGet, "/orgs/org-1/service", nil, map[string]string{"X-Plat5-Member-Id": "mem-1"})
	dupStaged.Header.Add(headerSignature, dupStaged.Header.Get(headerSignature))
	if res, err = stagedApp.Test(dupStaged); err != nil || res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("duplicate sig with REQUIRE_UPSTREAM_SIGNATURE=false: %v %d, want 401", err, res.StatusCode)
	}
}
