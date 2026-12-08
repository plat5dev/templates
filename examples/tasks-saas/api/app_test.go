package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/propagation"
)

const (
	testProject    = "01jd8x3k7q0000000000000000"
	testOtherProj  = "01jd8x3k7q0000000000000001"
	testMember     = "01jd8x3k7q00000000000000mm"
	testAssignee   = "01jd8x3k7q00000000000000aa"
	testUser       = "01jd8x3k7q00000000000000uu"
	testMissing    = "01jd8x3k7q00000000000000zz"
	testPermission = "tasks:assignable"

	tasksPath   = "/projects/" + testProject + "/tasks"
	profilePath = "/users/" + testUser + "/profile"
)

type fakeIdentity struct {
	mu      sync.Mutex
	status  int
	body    string
	calls   []string
	headers []http.Header
}

func (f *fakeIdentity) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if r.Method != http.MethodPost || r.URL.Path != "/access/v1/evaluation" {
		http.NotFound(w, r)
		return
	}
	b, _ := io.ReadAll(r.Body)
	f.calls = append(f.calls, string(b))
	f.headers = append(f.headers, r.Header.Clone())
	w.WriteHeader(f.status)
	_, _ = io.WriteString(w, f.body)
}

func (f *fakeIdentity) setAnswer(status int, body string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.status, f.body = status, body
}

func (f *fakeIdentity) recordedCalls() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.calls)
}

func (f *fakeIdentity) lastHeader() http.Header {
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.headers) == 0 {
		return nil
	}
	return f.headers[len(f.headers)-1]
}

type testApp struct {
	t        *testing.T
	db       *sql.DB
	identity *fakeIdentity
	logs     *bytes.Buffer
	send     func(*http.Request) *http.Response
}

func newTestApp(t *testing.T) *testApp {
	t.Helper()
	sqlDB, err := openDB(context.Background(), filepath.Join(t.TempDir(), "app.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { sqlDB.Close() })

	id := &fakeIdentity{status: http.StatusOK, body: `{"decision":true}`}
	srv := httptest.NewServer(id)
	t.Cleanup(srv.Close)

	logs := &bytes.Buffer{}
	prev := slog.Default()
	slog.SetDefault(newLogger(logs))
	otel.SetTextMapPropagator(propagation.TraceContext{})
	t.Cleanup(func() { slog.SetDefault(prev) })

	// Include a trailing slash to verify accessClient trims it.
	app := newApp(
		newTaskHandler(newTaskStore(sqlDB), newAccessClient(srv.URL+"/"), testPermission),
		newProfileHandler(newProfileStore(sqlDB)),
		nil,
	)
	return &testApp{
		t:        t,
		db:       sqlDB,
		identity: id,
		logs:     logs,
		send: func(req *http.Request) *http.Response {
			t.Helper()
			res, err := app.Test(req)
			if err != nil {
				t.Fatal(err)
			}
			return res
		},
	}
}

type reqOpt func(*http.Request)

func withHeader(k, v string) reqOpt { return func(r *http.Request) { r.Header.Set(k, v) } }
func withoutHeader(k string) reqOpt { return func(r *http.Request) { r.Header.Del(k) } }

func (a *testApp) do(method, path, body string, opts ...reqOpt) *http.Response {
	a.t.Helper()
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Plat5-Member-Id", testMember)
	req.Header.Set("X-Plat5-Project-Id", testProject)
	for _, o := range opts {
		o(req)
	}
	return a.send(req)
}

func decodeBody[T any](t *testing.T, res *http.Response) T {
	t.Helper()
	defer res.Body.Close()
	var v T
	if err := json.NewDecoder(res.Body).Decode(&v); err != nil {
		t.Fatalf("decode status %d: %v", res.StatusCode, err)
	}
	return v
}

type errorBody struct {
	Error struct {
		Type      string  `json:"type"`
		Code      string  `json:"code"`
		Message   string  `json:"message"`
		RequestID *string `json:"request_id"`
		Details   struct {
			Fields   []fieldError `json:"fields"`
			Resource string       `json:"resource"`
			ID       any          `json:"id"`
		} `json:"details"`
	} `json:"error"`
}

func (a *testApp) requestLogs() []map[string]any {
	a.t.Helper()
	var out []map[string]any
	for sc := bufio.NewScanner(bytes.NewReader(a.logs.Bytes())); sc.Scan(); {
		var line map[string]any
		if err := json.Unmarshal(sc.Bytes(), &line); err != nil {
			a.t.Fatalf("invalid JSON log line: %q", sc.Text())
		}
		if line["message"] == "request completed" {
			out = append(out, line)
		}
	}
	return out
}

func TestValidationErrorZeroFieldsDoesNotPanic(t *testing.T) {
	e := errValidation()
	if e.Status != http.StatusUnprocessableEntity || e.Code != "VALIDATION_ERROR" || e.Message != fallbackValidation {
		t.Fatalf("unexpected error: %+v", e)
	}
}

func TestNotFoundAndMethodNotAllowed(t *testing.T) {
	a := newTestApp(t)

	// Unknown path -> Plat5 404 envelope with request_id.
	res := a.do("GET", "/unknown", "", withHeader("X-Request-ID", "req-404"))
	body := decodeBody[errorBody](t, res)
	if res.StatusCode != http.StatusNotFound || body.Error.Code != "NOT_FOUND" || body.Error.RequestID == nil || *body.Error.RequestID != "req-404" {
		t.Fatalf("404: status=%d body=%+v", res.StatusCode, body.Error)
	}

	// Known path with unsupported method -> Fiber handles 405 naturally (not rewritten to 404).
	res = a.do("DELETE", tasksPath, "")
	if res.StatusCode != http.StatusMethodNotAllowed {
		t.Fatalf("405: got status %d, want 405", res.StatusCode)
	}
	if res.Header.Get("Allow") == "" {
		t.Fatal("405: expected Allow header")
	}
}

func TestErrorEnvelopeRequestID(t *testing.T) {
	a := newTestApp(t)

	res := a.do("GET", tasksPath+"/"+testMissing, "", withoutHeader("X-Request-ID"))
	body := decodeBody[errorBody](t, res)
	if res.StatusCode != http.StatusNotFound || body.Error.RequestID != nil {
		t.Fatalf("expected nil request_id, got %+v", body.Error)
	}

	res = a.do("GET", tasksPath+"/"+testMissing, "", withHeader("X-Request-ID", "req-1"))
	body = decodeBody[errorBody](t, res)
	if body.Error.RequestID == nil || *body.Error.RequestID != "req-1" || body.Error.Details.Resource != "task" || body.Error.Details.ID != testMissing {
		t.Fatalf("unexpected 404 body: %+v", body.Error)
	}
}

func TestTelemetryLogsAndCorrelation(t *testing.T) {
	a := newTestApp(t)
	const traceparent = "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01"

	a.do("GET", tasksPath, "", withHeader("X-Request-ID", "req-ok"), withHeader("traceparent", traceparent))
	a.do("GET", tasksPath+"/"+testMissing, "", withHeader("X-Request-ID", "req-404"))
	a.do("GET", profilePath, "", withoutHeader("X-Plat5-Member-Id"), withoutHeader("X-Plat5-Project-Id"), withHeader("X-Plat5-User-Id", testUser))

	logs := a.requestLogs()
	if len(logs) != 3 {
		t.Fatalf("got %d logs, want 3", len(logs))
	}

	ok := logs[0]
	if ok["level"] != "info" || ok["route"] != "/projects/:project_id/tasks" || ok["request_id"] != "req-ok" ||
		ok["node_id"] != testProject || ok["member_id"] != testMember || ok["trace_id"] != "0af7651916cd43dd8448eb211c80319c" ||
		ok["span_id"] == nil || ok["timestamp"] == nil || ok["duration_ms"] == nil {
		t.Fatalf("unexpected ok log: %v", ok)
	}
	if logs[1]["level"] != "warn" || logs[1]["status"] != 404.0 {
		t.Fatalf("unexpected 404 log: %v", logs[1])
	}
	if logs[2]["user_id"] != testUser || logs[2]["node_id"] != nil {
		t.Fatalf("unexpected profile log: %v", logs[2])
	}
}

func TestInternalHealthAndMetrics(t *testing.T) {
	a := newTestApp(t)
	a.do("GET", tasksPath, "")

	h := newInternalHandler(a.db)

	// /health/live -> 200
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest("GET", "/health/live", nil))
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"healthy"`) {
		t.Fatalf("live: %d %s", rec.Code, rec.Body.String())
	}

	// /health/ready -> 200 while DB open
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest("GET", "/health/ready", nil))
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"healthy"`) {
		t.Fatalf("ready: %d %s", rec.Code, rec.Body.String())
	}

	// /metrics -> Prometheus metrics including HTTP & Go/process series
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest("GET", "/metrics", nil))
	body := rec.Body.String()
	for _, metric := range []string{"http_requests_total", "http_request_duration_seconds", "go_goroutines"} {
		if rec.Code != http.StatusOK || !strings.Contains(body, metric) {
			t.Fatalf("metrics missing %s (status %d)", metric, rec.Code)
		}
	}

	// /health/ready -> 503 when DB is closed
	a.db.Close()
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest("GET", "/health/ready", nil))
	if rec.Code != http.StatusServiceUnavailable || !strings.Contains(rec.Body.String(), `"unhealthy"`) {
		t.Fatalf("ready after close: %d %s", rec.Code, rec.Body.String())
	}
}

func TestSetupTelemetryOTLPTraces(t *testing.T) {
	paths := make(chan string, 4)
	collector := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		paths <- r.URL.Path
		w.WriteHeader(http.StatusOK)
	}))
	defer collector.Close()

	t.Setenv("OTEL_SDK_DISABLED", "")
	t.Setenv("OTEL_EXPORTER_OTLP_ENDPOINT", collector.URL)
	t.Setenv("OTEL_TRACES_EXPORTER", "")
	t.Setenv("OTEL_METRICS_EXPORTER", "prometheus")

	prevTP := otel.GetTracerProvider()
	t.Cleanup(func() { otel.SetTracerProvider(prevTP) })

	shutdown, err := setupTelemetry(context.Background(), "v1.0.0")
	if err != nil {
		t.Fatal(err)
	}
	_, span := otel.Tracer("test").Start(context.Background(), "op")
	span.End()
	if err := shutdown(context.Background()); err != nil {
		t.Fatal(err)
	}
	if got := <-paths; got != "/v1/traces" {
		t.Fatalf("exported to %q, want /v1/traces", got)
	}
}

func TestOpenDBWALAndSpecialPathChars(t *testing.T) {
	// Path containing '?' and '#' must open cleanly without breaking the SQLite URI.
	dir := filepath.Join(t.TempDir(), "dir?with#chars")
	path := filepath.Join(dir, "app.db")

	sqlDB, err := openDB(context.Background(), path)
	if err != nil {
		t.Fatalf("openDB(%q): %v", path, err)
	}
	defer sqlDB.Close()

	var mode string
	if err := sqlDB.QueryRow(`PRAGMA journal_mode`).Scan(&mode); err != nil {
		t.Fatal(err)
	}
	if !strings.EqualFold(mode, "wal") {
		t.Fatalf("journal_mode = %q, want wal", mode)
	}
}

func TestSignatureVerificationV2AndBodyLimit(t *testing.T) {
	if _, err := newSignatureVerifierFromEnv(func(k string) string {
		if k == "REQUIRE_UPSTREAM_SIGNATURE" {
			return "true"
		}
		return ""
	}); err == nil {
		t.Fatal("expected error when REQUIRE_UPSTREAM_SIGNATURE=true without keys")
	}

	custPriv := ed25519.NewKeyFromSeed(bytes.Repeat([]byte{5}, ed25519.SeedSize))
	custPub := custPriv.Public().(ed25519.PublicKey)
	now := time.Unix(1700000000, 0).UTC()
	verifier, err := newSignatureVerifierFromEnv(func(k string) string {
		switch k {
		case "UPSTREAM_SIGNING_PUBLIC_KEYS":
			return "k1=" + base64.RawURLEncoding.EncodeToString(custPub)
		case "REQUIRE_UPSTREAM_SIGNATURE":
			return "true"
		case "UPSTREAM_SIGNING_AUTHORITIES":
			return "api:3000"
		default:
			return ""
		}
	})
	if err != nil {
		t.Fatal(err)
	}
	verifier.now = func() time.Time { return now }

	sqlDB, err := openDB(context.Background(), filepath.Join(t.TempDir(), "sig.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer sqlDB.Close()

	app := newApp(
		newTaskHandler(newTaskStore(sqlDB), newAccessClient("http://unused"), testPermission),
		newProfileHandler(newProfileStore(sqlDB)),
		verifier,
	)

	signHost := func(plane, host, method, path string, body []byte, digest string, p5 map[string]string) *http.Request {
		req := httptest.NewRequest(method, "http://"+host+path, bytes.NewReader(body))
		req.Host = host
		req.Header.Set("X-Request-ID", "req-sig")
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
		fmt.Fprintf(&b, "v2\n%s\nk1\n%d\n%s\n%s\n%s\nreq-sig\n%s\n", plane, now.Unix(), strings.ToLower(host), method, path, digest)
		for _, h := range sorted {
			b.WriteString(h.k + ":" + h.v + "\n")
		}
		sig := ed25519.Sign(custPriv, []byte(b.String()))
		req.Header.Set(headerSignature, fmt.Sprintf("v2,plane=%s,kid=k1,t=%d,sig=%s", plane, now.Unix(), base64.RawURLEncoding.EncodeToString(sig)))
		return req
	}

	signWithDigest := func(plane, method, path string, body []byte, digest string, p5 map[string]string) *http.Request {
		return signHost(plane, "api:3000", method, path, body, digest, p5)
	}

	sign := func(plane, method, path string, body []byte, p5 map[string]string) *http.Request {
		digest := ""
		if len(body) <= maxDigestBodyBytes {
			sum := sha256.Sum256(body)
			digest = "sha-256=:" + base64.StdEncoding.EncodeToString(sum[:]) + ":"
		}
		return signWithDigest(plane, method, path, body, digest, p5)
	}

	body := []byte(`{"title":"Signed task"}`)
	res, err := app.Test(sign("customer", http.MethodPost, tasksPath, body, map[string]string{"X-Plat5-Member-Id": testMember}))
	if err != nil || res.StatusCode != http.StatusCreated {
		t.Fatalf("valid signed POST: %v %d", err, res.StatusCode)
	}
	// Valid signed GET with empty-body Content-Digest succeeds.
	res, err = app.Test(sign("customer", http.MethodGet, tasksPath, nil, map[string]string{"X-Plat5-Member-Id": testMember}))
	if err != nil || res.StatusCode != http.StatusOK {
		t.Fatalf("valid signed GET: %v %d", err, res.StatusCode)
	}
	// Empty body without Content-Digest returns 401.
	res, err = app.Test(signWithDigest("customer", http.MethodGet, tasksPath, nil, "", map[string]string{"X-Plat5-Member-Id": testMember}))
	if err != nil || res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("missing Content-Digest on empty body: %v %d, want 401", err, res.StatusCode)
	}
	// Non-empty body (<= 64 KiB) without Content-Digest returns 401 even if signature matches empty digest line.
	res, err = app.Test(signWithDigest("customer", http.MethodPost, tasksPath, body, "", map[string]string{"X-Plat5-Member-Id": testMember}))
	if err != nil || res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("missing Content-Digest on non-empty body: %v %d, want 401", err, res.StatusCode)
	}
	// Body > 64 KiB: omitted Content-Digest passes signature verification (reaches handler -> 422),
	// while present-but-wrong Content-Digest returns 401.
	largeBody := []byte(`{"bio":"` + strings.Repeat("a", maxDigestBodyBytes+16) + `"}`)
	res, err = app.Test(signWithDigest("customer", http.MethodPut, profilePath, largeBody, "", map[string]string{"X-Plat5-User-Id": testUser}))
	if err != nil || res.StatusCode != http.StatusUnprocessableEntity {
		t.Fatalf("large body without Content-Digest: %v %d, want 422", err, res.StatusCode)
	}
	emptyDigest := "sha-256=:47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=:"
	res, err = app.Test(signWithDigest("customer", http.MethodPut, profilePath, largeBody, emptyDigest, map[string]string{"X-Plat5-User-Id": testUser}))
	if err != nil || res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("large body with wrong Content-Digest: %v %d, want 401", err, res.StatusCode)
	}
	res, err = app.Test(sign("operator", http.MethodGet, tasksPath, nil, map[string]string{"X-Plat5-Member-Id": testMember}))
	if err != nil || res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("wrong plane: %v %d, want 401", err, res.StatusCode)
	}

	// Duplicate X-Plat5-Signature, Content-Digest, or X-Request-ID headers return 401.
	dupSig := sign("customer", http.MethodGet, tasksPath, nil, map[string]string{"X-Plat5-Member-Id": testMember})
	dupSig.Header.Add(headerSignature, dupSig.Header.Get(headerSignature))
	if res, err = app.Test(dupSig); err != nil || res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("duplicate X-Plat5-Signature: %v %d, want 401", err, res.StatusCode)
	}
	dupDigest := sign("customer", http.MethodGet, tasksPath, nil, map[string]string{"X-Plat5-Member-Id": testMember})
	dupDigest.Header.Add(headerContentDigest, dupDigest.Header.Get(headerContentDigest))
	if res, err = app.Test(dupDigest); err != nil || res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("duplicate Content-Digest: %v %d, want 401", err, res.StatusCode)
	}
	dupReqID := sign("customer", http.MethodGet, tasksPath, nil, map[string]string{"X-Plat5-Member-Id": testMember})
	dupReqID.Header.Add("X-Request-ID", "req-sig-2")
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
	res, err = app.Test(signHost("customer", "evil:3000", http.MethodGet, tasksPath, nil, emptyDigest, map[string]string{"X-Plat5-Member-Id": testMember}))
	if err != nil || res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("disallowed authority: %v %d, want 401", err, res.StatusCode)
	}

	// Staged rollout: REQUIRE_UPSTREAM_SIGNATURE=true rejects unsigned requests;
	// REQUIRE_UPSTREAM_SIGNATURE=false allows unsigned requests while still rejecting invalid/duplicate signatures.
	unsigned := httptest.NewRequest(http.MethodGet, "http://api:3000"+tasksPath, nil)
	unsigned.Host = "api:3000"
	unsigned.Header.Set("X-Plat5-Member-Id", testMember)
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
	stagedApp := newApp(
		newTaskHandler(newTaskStore(sqlDB), newAccessClient("http://unused"), testPermission),
		newProfileHandler(newProfileStore(sqlDB)),
		stagedVerifier,
	)
	unsigned = httptest.NewRequest(http.MethodGet, "http://api:3000"+tasksPath, nil)
	unsigned.Host = "api:3000"
	unsigned.Header.Set("X-Plat5-Member-Id", testMember)
	if res, err = stagedApp.Test(unsigned); err != nil || res.StatusCode != http.StatusOK {
		t.Fatalf("unsigned with REQUIRE_UPSTREAM_SIGNATURE=false: %v %d, want 200", err, res.StatusCode)
	}
	badSig := httptest.NewRequest(http.MethodGet, "http://api:3000"+tasksPath, nil)
	badSig.Host = "api:3000"
	badSig.Header.Set(headerSignature, "v2,plane=customer,kid=k1,t=1700000000,sig="+zeroSigB64)
	if res, err = stagedApp.Test(badSig); err != nil || res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("invalid sig with REQUIRE_UPSTREAM_SIGNATURE=false: %v %d, want 401", err, res.StatusCode)
	}
	dupStaged := sign("customer", http.MethodGet, tasksPath, nil, map[string]string{"X-Plat5-Member-Id": testMember})
	dupStaged.Header.Add(headerSignature, dupStaged.Header.Get(headerSignature))
	if res, err = stagedApp.Test(dupStaged); err != nil || res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("duplicate sig with REQUIRE_UPSTREAM_SIGNATURE=false: %v %d, want 401", err, res.StatusCode)
	}

	// BodyLimit enforced (1 MiB): fasthttp rejects oversized bodies before reaching handlers.
	oversized := `{"bio":"` + strings.Repeat("a", maxBodyBytes+64) + `"}`
	bigReq := httptest.NewRequest(http.MethodPut, profilePath, strings.NewReader(oversized))
	bigReq.Header.Set("Content-Type", "application/json")
	bigReq.Header.Set("X-Plat5-User-Id", testUser)
	bigApp := newApp(
		newTaskHandler(newTaskStore(sqlDB), newAccessClient("http://unused"), testPermission),
		newProfileHandler(newProfileStore(sqlDB)),
		nil,
	)
	if bigRes, bigErr := bigApp.Test(bigReq); bigErr == nil && bigRes.StatusCode != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversized body: got status %d, err=%v; want rejection", bigRes.StatusCode, bigErr)
	}
}
