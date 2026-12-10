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
)

// identityLookupClient calls Plat5 Identity's internal batch lookup endpoint
// (POST /internal/users/lookup on INTERNAL_PORT) to resolve live display names
// without duplicating user PII in the application's own database.
type identityLookupClient struct {
	baseURL string
	http    *http.Client
}

func newIdentityLookupClient(internalURL string) *identityLookupClient {
	u := strings.TrimRight(strings.TrimSpace(internalURL), "/")
	if u == "" {
		return nil
	}
	return &identityLookupClient{
		baseURL: u,
		http:    &http.Client{Timeout: 3 * time.Second},
	}
}

func (c *identityLookupClient) LookupNames(ctx context.Context, userIDs []string) (map[string]*string, error) {
	if c == nil || len(userIDs) == 0 {
		return map[string]*string{}, nil
	}
	seen := make(map[string]struct{}, len(userIDs))
	unique := make([]string, 0, len(userIDs))
	for _, id := range userIDs {
		if id == "" {
			continue
		}
		if _, ok := seen[id]; ok {
			continue
		}
		seen[id] = struct{}{}
		unique = append(unique, id)
	}
	if len(unique) == 0 {
		return map[string]*string{}, nil
	}

	out := make(map[string]*string, len(unique))
	for start := 0; start < len(unique); start += 100 {
		end := min(start+100, len(unique))
		body, err := json.Marshal(map[string]any{"user_ids": unique[start:end]})
		if err != nil {
			return nil, err
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.baseURL+"/internal/users/lookup", bytes.NewReader(body))
		if err != nil {
			return nil, err
		}
		req.Header.Set("Content-Type", "application/json")
		res, err := c.http.Do(req)
		if err != nil {
			return nil, err
		}
		if res.StatusCode != http.StatusOK {
			raw, _ := io.ReadAll(io.LimitReader(res.Body, 1024))
			res.Body.Close()
			return nil, fmt.Errorf("identity lookup returned %d: %s", res.StatusCode, strings.TrimSpace(string(raw)))
		}
		var resp struct {
			Users []struct {
				ID   string  `json:"id"`
				Name *string `json:"name"`
			} `json:"users"`
		}
		err = json.NewDecoder(res.Body).Decode(&resp)
		res.Body.Close()
		if err != nil {
			return nil, err
		}
		for _, u := range resp.Users {
			out[u.ID] = u.Name
		}
	}
	return out, nil
}
