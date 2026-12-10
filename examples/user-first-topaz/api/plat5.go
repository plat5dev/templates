package main

import (
	"bytes"
	"crypto/ed25519"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"reflect"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gofiber/fiber/v3"
	"github.com/oklog/ulid/v2"
)

const (
	fallbackValidation = "Invalid request parameters."
	defaultPageLimit   = 50
	maxPageLimit       = 100

	headerSignature     = "X-Plat5-Signature"
	headerContentDigest = "Content-Digest"
	maxSignatureSkewSec = int64(60)
	maxDigestBodyBytes  = 64 << 10

	auditDetailsHeader  = "X-Plat5-Audit-Details"
	auditCreatedHeader  = "X-Plat5-Audit-Created"
	auditResourceHeader = "X-Plat5-Audit-Resource"
	auditNodesHeader    = "X-Plat5-Audit-Nodes"
	auditMemberHeader   = "X-Plat5-Audit-Member"
	auditMaxBytes       = 4096
)

// apiError renders in Plat5's standard error envelope.
type apiError struct {
	Status    int
	Type      string
	Code      string
	Message   string
	Details   any
	errorType string
	cause     error
}

func (e *apiError) Error() string {
	if e.cause != nil {
		return e.Message + ": " + e.cause.Error()
	}
	return e.Message
}

func (e *apiError) Unwrap() error { return e.cause }

type fieldError struct {
	Path    string `json:"path"`
	Message string `json:"message"`
}

type fieldErrors []fieldError

func (f *fieldErrors) add(path, message string) {
	if message == "" {
		message = fallbackValidation
	}
	*f = append(*f, fieldError{Path: path, Message: message})
}

func (f fieldErrors) err() error {
	if len(f) == 0 {
		return nil
	}
	return errValidation(f...)
}

func errInvalidRequest() *apiError {
	return &apiError{
		Status:  fiber.StatusBadRequest,
		Type:    "invalid_request_error",
		Code:    "INVALID_REQUEST",
		Message: "Malformed request.",
	}
}

func errValidation(fields ...fieldError) *apiError {
	msg := fallbackValidation
	if len(fields) > 0 && fields[0].Message != "" {
		msg = fields[0].Message
	}
	if fields == nil {
		fields = []fieldError{}
	}
	return &apiError{
		Status:  fiber.StatusUnprocessableEntity,
		Type:    "invalid_request_error",
		Code:    "VALIDATION_ERROR",
		Message: msg,
		Details: map[string]any{"fields": fields},
	}
}

func errInvalid(path, message string) *apiError {
	if message == "" {
		message = fallbackValidation
	}
	return errValidation(fieldError{Path: path, Message: message})
}

func errNotFound(resource string, id any) *apiError {
	return &apiError{
		Status:  fiber.StatusNotFound,
		Type:    "invalid_request_error",
		Code:    "NOT_FOUND",
		Message: "Resource not found.",
		Details: struct {
			Resource string `json:"resource"`
			ID       any    `json:"id"`
		}{resource, id},
	}
}

func errInternal(errorType string, cause error) *apiError {
	return &apiError{
		Status:    fiber.StatusInternalServerError,
		Type:      "api_error",
		Code:      "INTERNAL_ERROR",
		Message:   "An unexpected error occurred.",
		errorType: errorType,
		cause:     cause,
	}
}

func errDB(cause error) *apiError { return errInternal("db", cause) }

func errUnauthorized(reason string) *apiError {
	return &apiError{
		Status:  fiber.StatusUnauthorized,
		Type:    "invalid_request_error",
		Code:    "UNAUTHORIZED",
		Message: "Authentication required.",
		Details: map[string]any{"reason": reason},
	}
}

func errForbidden(message string) *apiError {
	if message == "" {
		message = "You do not have permission to perform this action."
	}
	return &apiError{
		Status:  fiber.StatusForbidden,
		Type:    "invalid_request_error",
		Code:    "FORBIDDEN",
		Message: message,
	}
}

func errConflict(code, message string) *apiError {
	if code == "" {
		code = "CONFLICT"
	}
	return &apiError{
		Status:  fiber.StatusConflict,
		Type:    "invalid_request_error",
		Code:    code,
		Message: message,
	}
}

func errUnavailable(cause error) *apiError {
	return &apiError{
		Status:    fiber.StatusServiceUnavailable,
		Type:      "api_error",
		Code:      "SERVICE_UNAVAILABLE",
		Message:   "Service temporarily unavailable.",
		errorType: "network",
		cause:     cause,
	}
}

type errorEnvelope struct {
	Error struct {
		Type      string  `json:"type"`
		Code      string  `json:"code"`
		Message   string  `json:"message"`
		RequestID *string `json:"request_id"`
		Details   any     `json:"details"`
	} `json:"error"`
}

func errorHandler(c fiber.Ctx, err error) error {
	var e *apiError
	var fe *fiber.Error
	switch {
	case errors.As(err, &e):
	case errors.As(err, &fe) && fe.Code == fiber.StatusMethodNotAllowed:
		return fiber.DefaultErrorHandler(c, err)
	case errors.As(err, &fe) && fe.Code == fiber.StatusNotFound:
		e = errNotFound("resource", nil)
	case errors.As(err, &fe) && fe.Code == fiber.StatusRequestEntityTooLarge:
		e = &apiError{
			Status:  fiber.StatusRequestEntityTooLarge,
			Type:    "invalid_request_error",
			Code:    "PAYLOAD_TOO_LARGE",
			Message: "Request body is too large.",
		}
	default:
		e = errInternal("internal", err)
	}

	var body errorEnvelope
	body.Error.Type = e.Type
	body.Error.Code = e.Code
	body.Error.Message = e.Message
	body.Error.Details = e.Details
	if id := c.Get("X-Request-ID"); id != "" {
		body.Error.RequestID = &id
	}
	return c.Status(e.Status).JSON(body)
}

// optional distinguishes an omitted JSON field from an explicit null or value on PATCH.
type optional[T any] struct {
	Set     bool
	Invalid bool
	Value   *T
}

func (o *optional[T]) UnmarshalJSON(data []byte) error {
	o.Set = true
	if bytes.Equal(data, []byte("null")) {
		o.Value = nil
		return nil
	}
	var v T
	if err := json.Unmarshal(data, &v); err != nil {
		o.Invalid = true
		return nil
	}
	o.Value = &v
	return nil
}

// decodeJSON validates Content-Type and decodes a single JSON object into dst.
func decodeJSON(c fiber.Ctx, dst any) error {
	mediaType, _, _ := strings.Cut(c.Get(fiber.HeaderContentType), ";")
	if !strings.EqualFold(strings.TrimSpace(mediaType), fiber.MIMEApplicationJSON) {
		return errInvalidRequest()
	}
	body := bytes.TrimSpace(c.Body())
	if len(body) == 0 {
		return errInvalidRequest()
	}
	if body[0] != '{' {
		if json.Valid(body) {
			return errInvalid("body", "")
		}
		return errInvalidRequest()
	}

	dec := json.NewDecoder(bytes.NewReader(body))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		var ute *json.UnmarshalTypeError
		if errors.As(err, &ute) {
			path := "body"
			if ute.Field != "" {
				path = jsonFieldName(dst, ute.Field)
			}
			return errInvalid(path, "")
		}
		if name, ok := strings.CutPrefix(err.Error(), "json: unknown field "); ok {
			name = strings.Trim(name, `"`)
			return errInvalid(name, name+" isn't a field.")
		}
		return errInvalidRequest()
	}
	if err := dec.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		return errInvalidRequest()
	}
	return nil
}

func jsonFieldName(dst any, structField string) string {
	t := reflect.TypeOf(dst)
	if t.Kind() == reflect.Pointer {
		t = t.Elem()
	}
	if t.Kind() == reflect.Struct {
		if f, ok := t.FieldByName(structField); ok {
			if tag, _, _ := strings.Cut(f.Tag.Get("json"), ","); tag != "" {
				return tag
			}
		}
	}
	return structField
}

// IDs and timestamps.

func newID() string { return strings.ToLower(ulid.Make().String()) }

func isID(s string) bool {
	_, err := ulid.ParseStrict(s)
	return err == nil && s == strings.ToLower(s)
}

func timestamp(t time.Time) string { return t.UTC().Format("2006-01-02T15:04:05.000Z07:00") }

// List pagination.

type page struct {
	limit         int
	startingAfter string
}

func readPage(c fiber.Ctx) (page, error) {
	p := page{limit: defaultPageLimit}
	var bad fieldErrors
	if raw := c.Query("limit"); raw != "" {
		n, err := strconv.Atoi(raw)
		if err != nil || n < 1 {
			bad.add("limit", "")
		} else {
			p.limit = min(n, maxPageLimit)
		}
	}
	if raw := c.Query("starting_after"); raw != "" {
		if !isID(raw) {
			bad.add("starting_after", "")
		} else {
			p.startingAfter = raw
		}
	}
	return p, bad.err()
}

func trimPage[T any](rows []T, p page) ([]T, bool) {
	if len(rows) > p.limit {
		return rows[:p.limit], true
	}
	return rows, false
}

// Audit response headers.

type auditDetails map[string]any

type auditChange struct {
	From any `json:"from"`
	To   any `json:"to"`
}

func (d auditDetails) changed(field, from, to string) {
	if from != to {
		d[field] = auditChange{From: from, To: to}
	}
}

func (d auditDetails) changedNullable(field string, from, to *string) {
	if (from == nil) != (to == nil) || (from != nil && *from != *to) {
		d[field] = auditChange{From: from, To: to}
	}
}

func setAuditDetails(c fiber.Ctx, d auditDetails) {
	if len(d) == 0 {
		return
	}
	encoded, err := encodeAuditDetails(d)
	if err != nil {
		slog.WarnContext(c.Context(), "audit details not sent", "request_id", c.Get("X-Request-ID"), "error_message", err.Error())
		return
	}
	c.Set(auditDetailsHeader, encoded)
}

func setAuditCreated(c fiber.Ctx, id string) { c.Set(auditCreatedHeader, id) }

func setAuditResource(c fiber.Ctx, resourceType, resourceID string) {
	c.Set(auditResourceHeader, resourceType+":"+resourceID)
}

// encodeAuditDetails encodes d as a single visible-ASCII JSON object (<= 4096 bytes).
// HTML characters (<, >, &) stay readable; only control and non-ASCII characters are \u-escaped.
func encodeAuditDetails(d auditDetails) (string, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(d); err != nil {
		return "", err
	}
	raw := bytes.TrimSuffix(buf.Bytes(), []byte("\n"))

	var b strings.Builder
	b.Grow(len(raw))
	for _, r := range string(raw) {
		switch {
		case r >= 0x20 && r < utf8.RuneSelf && r != 0x7f:
			b.WriteRune(r)
		case r > 0xFFFF:
			r -= 0x10000
			fmt.Fprintf(&b, `\u%04x\u%04x`, 0xD800+(r>>10), 0xDC00+(r&0x3FF))
		default:
			fmt.Fprintf(&b, `\u%04x`, r)
		}
	}
	if b.Len() > auditMaxBytes {
		return "", fmt.Errorf("audit details are %d bytes, over %d", b.Len(), auditMaxBytes)
	}
	return b.String(), nil
}

// Opt-in X-Plat5-Signature v2 Ed25519 verification middleware (S-2).

type signatureVerifier struct {
	customerKeys map[string]ed25519.PublicKey
	operatorKeys map[string]ed25519.PublicKey
	authorities  map[string]bool
	requireSig   bool
	now          func() time.Time
}

func newSignatureVerifierFromEnv(getenv func(string) string) (*signatureVerifier, error) {
	cust, err := parsePublicKeys(getenv("UPSTREAM_SIGNING_PUBLIC_KEYS"))
	if err != nil {
		return nil, fmt.Errorf("UPSTREAM_SIGNING_PUBLIC_KEYS: %w", err)
	}
	oper, err := parsePublicKeys(getenv("OPERATOR_SIGNING_PUBLIC_KEYS"))
	if err != nil {
		return nil, fmt.Errorf("OPERATOR_SIGNING_PUBLIC_KEYS: %w", err)
	}
	auths, err := parseAuthorities(getenv("UPSTREAM_SIGNING_AUTHORITIES"))
	if err != nil {
		return nil, fmt.Errorf("UPSTREAM_SIGNING_AUTHORITIES: %w", err)
	}
	reqRaw := strings.ToLower(strings.TrimSpace(getenv("REQUIRE_UPSTREAM_SIGNATURE")))
	requireSig := reqRaw == "true" || reqRaw == "1"
	if reqRaw != "" && !requireSig && reqRaw != "false" && reqRaw != "0" {
		return nil, fmt.Errorf("REQUIRE_UPSTREAM_SIGNATURE=%q: want true or false", reqRaw)
	}
	if requireSig && len(cust) == 0 && len(oper) == 0 {
		return nil, errors.New("REQUIRE_UPSTREAM_SIGNATURE=true requires UPSTREAM_SIGNING_PUBLIC_KEYS or OPERATOR_SIGNING_PUBLIC_KEYS")
	}
	return &signatureVerifier{
		customerKeys: cust,
		operatorKeys: oper,
		authorities:  auths,
		requireSig:   requireSig,
		now:          time.Now,
	}, nil
}

func (v *signatureVerifier) enabled() bool {
	return v != nil && (len(v.customerKeys) > 0 || len(v.operatorKeys) > 0)
}

func (v *signatureVerifier) middleware() fiber.Handler {
	return func(c fiber.Ctx) error {
		if v == nil || strings.HasPrefix(c.Path(), "/health/") {
			return c.Next()
		}
		if !v.enabled() {
			if v.requireSig {
				return errUnauthorized("invalid_upstream_signature")
			}
			return c.Next()
		}
		if err := v.verifyFiber(c); err != nil {
			return errUnauthorized("invalid_upstream_signature")
		}
		return c.Next()
	}
}

func (v *signatureVerifier) verifyFiber(c fiber.Ctx) error {
	type hdr struct{ k, v string }
	var p5 []hdr
	var sigCount, digestCount, reqIDCount int
	var sigRaw, digestRaw, reqID string
	for k, vals := range c.GetReqHeaders() {
		low := strings.ToLower(k)
		switch {
		case low == "x-plat5-signature":
			for _, val := range vals {
				sigCount++
				sigRaw = val
			}
		case low == "content-digest":
			for _, val := range vals {
				digestCount++
				digestRaw = val
			}
		case low == "x-request-id":
			for _, val := range vals {
				reqIDCount++
				reqID = val
			}
		case strings.HasPrefix(low, "x-plat5-"):
			for _, val := range vals {
				p5 = append(p5, hdr{low, val})
			}
		}
	}
	if sigCount == 0 && !v.requireSig {
		return nil
	}
	if sigCount != 1 || digestCount > 1 || reqIDCount > 1 {
		return errors.New("missing or duplicate signature-bound header")
	}
	plane, kid, ts, sig, err := parseSignatureV2(sigRaw)
	if err != nil {
		return err
	}
	var pub ed25519.PublicKey
	if plane == "customer" {
		pub = v.customerKeys[kid]
	} else {
		pub = v.operatorKeys[kid]
	}
	if len(pub) != ed25519.PublicKeySize {
		return errors.New("unknown key or wrong plane")
	}
	diff := v.now().UTC().Unix() - ts
	if diff < -maxSignatureSkewSec || diff > maxSignatureSkewSec {
		return errors.New("signature expired")
	}
	auth := strings.ToLower(strings.TrimSpace(c.Host()))
	if auth == "" {
		return errors.New("missing authority")
	}
	if len(v.authorities) > 0 && !v.authorities[auth] {
		return errors.New("authority not allowed")
	}
	body := c.Body()
	digest := strings.TrimSpace(digestRaw)
	if digest != "" {
		sum := sha256.Sum256(body)
		expected := "sha-256=:" + base64.StdEncoding.EncodeToString(sum[:]) + ":"
		if subtle.ConstantTimeCompare([]byte(digest), []byte(expected)) != 1 {
			return errors.New("content digest mismatch")
		}
	} else if len(body) <= maxDigestBodyBytes {
		return errors.New("missing content digest")
	}
	sort.Slice(p5, func(i, j int) bool {
		if p5[i].k != p5[j].k {
			return p5[i].k < p5[j].k
		}
		return p5[i].v < p5[j].v
	})
	var b strings.Builder
	fmt.Fprintf(&b, "v2\n%s\n%s\n%d\n%s\n%s\n%s\n%s\n%s\n",
		plane, kid, ts, auth, strings.ToUpper(c.Method()), string(c.Request().RequestURI()), reqID, digest)
	for _, h := range p5 {
		b.WriteString(h.k + ":" + h.v + "\n")
	}
	if !ed25519.Verify(pub, []byte(b.String()), sig) {
		return errors.New("invalid signature")
	}
	return nil
}

func parseSignatureV2(raw string) (plane, kid string, ts int64, sig []byte, err error) {
	parts := strings.Split(strings.TrimSpace(raw), ",")
	if len(parts) != 5 || parts[0] != "v2" {
		return "", "", 0, nil, errors.New("malformed signature header")
	}
	seen := map[string]bool{}
	for _, part := range parts[1:] {
		k, val, ok := strings.Cut(part, "=")
		if !ok || seen[k] {
			return "", "", 0, nil, errors.New("malformed signature field")
		}
		seen[k] = true
		switch k {
		case "plane":
			if val != "customer" && val != "operator" {
				return "", "", 0, nil, errors.New("invalid plane")
			}
			plane = val
		case "kid":
			if !validKID(val) {
				return "", "", 0, nil, errors.New("invalid kid")
			}
			kid = val
		case "t":
			if !isStrictPosInt(val) {
				return "", "", 0, nil, errors.New("invalid timestamp")
			}
			n, perr := strconv.ParseInt(val, 10, 64)
			if perr != nil || n <= 0 {
				return "", "", 0, nil, errors.New("invalid timestamp")
			}
			ts = n
		case "sig":
			if strings.ContainsAny(val, "\r\n") {
				return "", "", 0, nil, errors.New("invalid sig")
			}
			dec, derr := base64.RawURLEncoding.Strict().DecodeString(val)
			if derr != nil || len(dec) != ed25519.SignatureSize {
				return "", "", 0, nil, errors.New("invalid sig")
			}
			sig = dec
		default:
			return "", "", 0, nil, errors.New("unknown signature field")
		}
	}
	if !seen["plane"] || !seen["kid"] || !seen["t"] || !seen["sig"] {
		return "", "", 0, nil, errors.New("incomplete signature header")
	}
	return plane, kid, ts, sig, nil
}

func isStrictPosInt(s string) bool {
	if len(s) == 0 || s[0] < '1' || s[0] > '9' {
		return false
	}
	for i := 1; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return false
		}
	}
	return true
}

func parseAuthorities(raw string) (map[string]bool, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, nil
	}
	out := map[string]bool{}
	for _, item := range strings.Split(raw, ",") {
		a := strings.ToLower(strings.TrimSpace(item))
		if a == "" {
			continue
		}
		for i := 0; i < len(a); i++ {
			b := a[i]
			if b <= 0x20 || b >= 0x7f || b == '/' || b == '?' || b == '#' || b == '@' {
				return nil, fmt.Errorf("invalid authority %q: want host[:port] without scheme, path, or whitespace", item)
			}
		}
		out[a] = true
	}
	return out, nil
}

func parsePublicKeys(raw string) (map[string]ed25519.PublicKey, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, nil
	}
	out := map[string]ed25519.PublicKey{}
	for _, item := range strings.Split(raw, ",") {
		item = strings.TrimSpace(item)
		if item == "" {
			continue
		}
		kid, b64, hasEq := strings.Cut(item, "=")
		if hasEq {
			kid, b64 = strings.TrimSpace(kid), strings.TrimSpace(b64)
			if !validKID(kid) {
				return nil, fmt.Errorf("invalid kid %q", kid)
			}
		} else {
			kid, b64 = "", item
		}
		if strings.ContainsAny(b64, "\r\n") {
			return nil, errors.New("public key must be base64url-encoded 32-byte Ed25519 key")
		}
		pub, err := base64.RawURLEncoding.Strict().DecodeString(b64)
		if err != nil || len(pub) != ed25519.PublicKeySize {
			return nil, errors.New("public key must be base64url-encoded 32-byte Ed25519 key")
		}
		if kid == "" {
			sum := sha256.Sum256(pub)
			kid = hex.EncodeToString(sum[:8])
		}
		if _, dup := out[kid]; dup {
			return nil, fmt.Errorf("duplicate kid %q", kid)
		}
		out[kid] = ed25519.PublicKey(pub)
	}
	return out, nil
}

func validKID(s string) bool {
	if len(s) == 0 || len(s) > 64 {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		if !((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '.' || c == '_' || c == '-') {
			return false
		}
	}
	return true
}
