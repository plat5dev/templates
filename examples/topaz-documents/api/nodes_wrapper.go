package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/gofiber/fiber/v3"
)

// nodeWrapperHandler claims POST /orgs and POST /orgs/{organization}/projects
// in services/api.yml so this service calls identity internally and writes the
// initial Topaz relations synchronously before returning 201 to the caller.
type nodeWrapperHandler struct {
	identityURL string
	topaz       *topazClient
	http        *http.Client
}

func newNodeWrapperHandler(identityURL string, topaz *topazClient) *nodeWrapperHandler {
	return &nodeWrapperHandler{
		identityURL: strings.TrimRight(identityURL, "/"),
		topaz:       topaz,
		http:        &http.Client{Timeout: 10 * time.Second},
	}
}

func (h *nodeWrapperHandler) createOrg(c fiber.Ctx) error {
	userID := c.Get("X-Plat5-User-Id")
	if userID == "" {
		return errInvalidRequest()
	}

	status, headers, raw, err := h.forwardJSON(
		c.Context(),
		http.MethodPost,
		h.identityURL+"/roots/organization",
		c.Body(),
		map[string]string{
			"X-Plat5-User-Id": userID,
			"X-Request-ID":    c.Get("X-Request-ID"),
		},
	)
	if err != nil {
		return errUnavailable(err)
	}
	if status < 200 || status >= 300 {
		return relayResponse(c, status, headers, raw)
	}

	var created struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(raw, &created); err != nil || created.ID == "" {
		return errInternal("identity", fmt.Errorf("decode created organization: %w", err))
	}

	memberID, err := h.resolveCreatorMemberID(c.Context(), created.ID, userID, headers.Get(auditDetailsHeader))
	if err != nil {
		return errUnavailable(err)
	}

	if err := h.topaz.SetObject(c.Context(), "member", memberID); err != nil {
		return errUnavailable(err)
	}
	if err := h.topaz.SetObject(c.Context(), "organization", created.ID); err != nil {
		return errUnavailable(err)
	}
	if err := h.topaz.SetRelation(c.Context(), topazRelation{
		ObjectType:  "organization",
		ObjectID:    created.ID,
		Relation:    "admin",
		SubjectType: "member",
		SubjectID:   memberID,
	}); err != nil {
		return errUnavailable(err)
	}

	return relayResponse(c, status, headers, raw)
}

func (h *nodeWrapperHandler) createProject(c fiber.Ctx) error {
	orgID := c.Params("org_id")
	memberID := c.Get("X-Plat5-Member-Id")
	if orgID == "" || memberID == "" {
		return errInvalidRequest()
	}

	status, headers, raw, err := h.forwardJSON(
		c.Context(),
		http.MethodPost,
		h.identityURL+"/nodes/"+orgID+"/children/project",
		c.Body(),
		map[string]string{
			"X-Plat5-Member-Id": memberID,
			"X-Request-ID":      c.Get("X-Request-ID"),
		},
	)
	if err != nil {
		return errUnavailable(err)
	}
	if status < 200 || status >= 300 {
		return relayResponse(c, status, headers, raw)
	}

	var created struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(raw, &created); err != nil || created.ID == "" {
		return errInternal("identity", fmt.Errorf("decode created project: %w", err))
	}

	for _, obj := range [][2]string{
		{"organization", orgID},
		{"project", created.ID},
		{"member", memberID},
	} {
		if err := h.topaz.SetObject(c.Context(), obj[0], obj[1]); err != nil {
			return errUnavailable(err)
		}
	}
	for _, rel := range []topazRelation{
		{
			ObjectType:  "project",
			ObjectID:    created.ID,
			Relation:    "organization",
			SubjectType: "organization",
			SubjectID:   orgID,
		},
		{
			ObjectType:  "project",
			ObjectID:    created.ID,
			Relation:    "admin",
			SubjectType: "member",
			SubjectID:   memberID,
		},
	} {
		if err := h.topaz.SetRelation(c.Context(), rel); err != nil {
			return errUnavailable(err)
		}
	}

	return relayResponse(c, status, headers, raw)
}

// resolveCreatorMemberID reads the creator's member_id from identity's audit
// header when present, falling back to GET /nodes/{org_id}/members.
func (h *nodeWrapperHandler) resolveCreatorMemberID(ctx context.Context, orgID, userID, auditHeader string) (string, error) {
	if auditHeader != "" {
		var details struct {
			MemberID string `json:"member_id"`
		}
		if err := json.Unmarshal([]byte(auditHeader), &details); err == nil && details.MemberID != "" {
			return details.MemberID, nil
		}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, h.identityURL+"/nodes/"+orgID+"/members", nil)
	if err != nil {
		return "", err
	}
	res, err := h.http.Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return "", fmt.Errorf("identity list members returned %d", res.StatusCode)
	}
	var body struct {
		Members []struct {
			ID     string `json:"id"`
			UserID string `json:"user_id"`
		} `json:"members"`
	}
	if err := json.NewDecoder(res.Body).Decode(&body); err != nil {
		return "", err
	}
	for _, m := range body.Members {
		if m.UserID == userID && m.ID != "" {
			return m.ID, nil
		}
	}
	if len(body.Members) == 1 && body.Members[0].ID != "" {
		return body.Members[0].ID, nil
	}
	return "", fmt.Errorf("creator member not found for organization %s", orgID)
}

func (h *nodeWrapperHandler) forwardJSON(ctx context.Context, method, target string, body []byte, extraHeaders map[string]string) (int, http.Header, []byte, error) {
	req, err := http.NewRequestWithContext(ctx, method, target, bytes.NewReader(body))
	if err != nil {
		return 0, nil, nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	for k, v := range extraHeaders {
		if v != "" {
			req.Header.Set(k, v)
		}
	}
	res, err := h.http.Do(req)
	if err != nil {
		return 0, nil, nil, err
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(res.Body)
	if err != nil {
		return 0, nil, nil, err
	}
	return res.StatusCode, res.Header, raw, nil
}

func relayResponse(c fiber.Ctx, status int, headers http.Header, body []byte) error {
	if ct := headers.Get("Content-Type"); ct != "" {
		c.Set("Content-Type", ct)
	} else {
		c.Set("Content-Type", "application/json")
	}
	for _, h := range []string{auditDetailsHeader, auditCreatedHeader, auditNodesHeader, auditMemberHeader} {
		if v := headers.Get(h); v != "" {
			c.Set(h, v)
		}
	}
	return c.Status(status).Send(body)
}
