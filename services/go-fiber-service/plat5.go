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
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gofiber/fiber/v3"
)

const (
	headerSignature     = "X-Plat5-Signature"
	headerContentDigest = "Content-Digest"
	headerAuditDetails  = "X-Plat5-Audit-Details"
	headerAuditCreated  = "X-Plat5-Audit-Created"
	maxSignatureSkewSec = int64(60)
	maxDigestBodyBytes  = 64 << 10
	maxAuditBytes       = 4096
)

// plat5Context carries the trusted X-Plat5-* identity headers injected by Plat5 gateways.
type plat5Context struct {
	UserID     string
	MemberID   string
	OrgID      string
	ProjectID  string
	OperatorID string
	RequestID  string
}

func extractPlat5Context(c fiber.Ctx) plat5Context {
	return plat5Context{
		UserID:     strings.TrimSpace(c.Get("X-Plat5-User-Id")),
		MemberID:   strings.TrimSpace(c.Get("X-Plat5-Member-Id")),
		OrgID:      strings.TrimSpace(c.Get("X-Plat5-Organization-Id")),
		ProjectID:  strings.TrimSpace(c.Get("X-Plat5-Project-Id")),
		OperatorID: strings.TrimSpace(c.Get("X-Plat5-Operator-Id")),
		RequestID:  strings.TrimSpace(c.Get("X-Request-ID")),
	}
}

type apiError struct {
	Status  int
	Type    string
	Code    string
	Message string
	Details any
}

func (e *apiError) Error() string { return e.Message }

func errInvalidRequest(msg string) *apiError {
	if msg == "" {
		msg = "Malformed request."
	}
	return &apiError{Status: fiber.StatusBadRequest, Type: "invalid_request_error", Code: "INVALID_REQUEST", Message: msg}
}

func errValidation(path, msg string) *apiError {
	if msg == "" {
		msg = "Invalid request parameters."
	}
	return &apiError{
		Status: fiber.StatusUnprocessableEntity, Type: "invalid_request_error", Code: "VALIDATION_ERROR", Message: msg,
		Details: map[string]any{"fields": []map[string]string{{"path": path, "message": msg}}},
	}
}

func errUnauthorized(reason string) *apiError {
	return &apiError{
		Status: fiber.StatusUnauthorized, Type: "invalid_request_error", Code: "UNAUTHORIZED",
		Message: "Authentication required.", Details: map[string]any{"reason": reason},
	}
}

func plat5ErrorHandler(c fiber.Ctx, err error) error {
	var e *apiError
	var fe *fiber.Error
	switch {
	case errors.As(err, &e):
	case errors.As(err, &fe) && fe.Code == fiber.StatusMethodNotAllowed:
		return fiber.DefaultErrorHandler(c, err)
	case errors.As(err, &fe) && fe.Code == fiber.StatusNotFound:
		e = &apiError{Status: fiber.StatusNotFound, Type: "invalid_request_error", Code: "NOT_FOUND", Message: "Resource not found."}
	case errors.As(err, &fe) && fe.Code == fiber.StatusRequestEntityTooLarge:
		e = &apiError{Status: fiber.StatusRequestEntityTooLarge, Type: "invalid_request_error", Code: "PAYLOAD_TOO_LARGE", Message: "Request body is too large."}
	default:
		e = &apiError{Status: fiber.StatusInternalServerError, Type: "api_error", Code: "INTERNAL_ERROR", Message: "An unexpected error occurred."}
	}
	var reqID *string
	if id := c.Get("X-Request-ID"); id != "" {
		reqID = &id
	}
	return c.Status(e.Status).JSON(fiber.Map{
		"error": fiber.Map{
			"type": e.Type, "code": e.Code, "message": e.Message, "request_id": reqID, "details": e.Details,
		},
	})
}

func setAuditCreated(c fiber.Ctx, id string) {
	if id != "" {
		c.Set(headerAuditCreated, id)
	}
}

func setAuditDetails(c fiber.Ctx, details map[string]any) {
	if len(details) == 0 {
		return
	}
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(details); err != nil {
		return
	}
	var b strings.Builder
	for _, r := range string(bytes.TrimSuffix(buf.Bytes(), []byte("\n"))) {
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
	if b.Len() <= maxAuditBytes {
		c.Set(headerAuditDetails, b.String())
	}
}

// signatureVerifier verifies X-Plat5-Signature v2 with customer/operator plane isolation.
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
