package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"
)

// topazClient talks to Topaz's Directory v3 HTTP REST API (:9393).
type topazClient struct {
	baseURL string
	apiKey  string
	http    *http.Client
}

type topazRelation struct {
	ObjectType  string `json:"object_type"`
	ObjectID    string `json:"object_id"`
	Relation    string `json:"relation"`
	SubjectType string `json:"subject_type"`
	SubjectID   string `json:"subject_id"`
}

func newTopazClient(baseURL, apiKey string) *topazClient {
	return &topazClient{
		baseURL: strings.TrimRight(baseURL, "/"),
		apiKey:  apiKey,
		http:    &http.Client{Timeout: 5 * time.Second},
	}
}

func (c *topazClient) SyncManifest(ctx context.Context, manifest []byte) error {
	return c.do(ctx, http.MethodPost, "/api/v3/directory/manifest", "application/yaml", manifest, nil)
}

func (c *topazClient) SetObject(ctx context.Context, objType, objID string) error {
	body, err := json.Marshal(map[string]any{
		"object": map[string]any{
			"type": objType,
			"id":   objID,
		},
	})
	if err != nil {
		return err
	}
	return c.do(ctx, http.MethodPost, "/api/v3/directory/object", "application/json", body, nil)
}

func (c *topazClient) DeleteObject(ctx context.Context, objType, objID string) error {
	path := fmt.Sprintf("/api/v3/directory/object/%s/%s?with_relations=true",
		url.PathEscape(objType), url.PathEscape(objID))
	return c.do(ctx, http.MethodDelete, path, "", nil, nil)
}

func (c *topazClient) SetRelation(ctx context.Context, rel topazRelation) error {
	body, err := json.Marshal(map[string]any{"relation": rel})
	if err != nil {
		return err
	}
	return c.do(ctx, http.MethodPost, "/api/v3/directory/relation", "application/json", body, nil)
}

func (c *topazClient) DeleteRelation(ctx context.Context, rel topazRelation) error {
	q := url.Values{
		"object_type":  {rel.ObjectType},
		"object_id":    {rel.ObjectID},
		"relation":     {rel.Relation},
		"subject_type": {rel.SubjectType},
		"subject_id":   {rel.SubjectID},
	}
	return c.do(ctx, http.MethodDelete, "/api/v3/directory/relation?"+q.Encode(), "", nil, nil)
}

func (c *topazClient) ListRelations(ctx context.Context, objType, objID string) ([]topazRelation, error) {
	q := url.Values{
		"object_type": {objType},
		"object_id":   {objID},
	}
	var resp struct {
		Results []topazRelation `json:"results"`
	}
	if err := c.do(ctx, http.MethodGet, "/api/v3/directory/relations?"+q.Encode(), "", nil, &resp); err != nil {
		return nil, err
	}
	if resp.Results == nil {
		return []topazRelation{}, nil
	}
	return resp.Results, nil
}

func (c *topazClient) do(ctx context.Context, method, path, contentType string, body []byte, out any) error {
	var r io.Reader
	if len(body) > 0 {
		r = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.baseURL+path, r)
	if err != nil {
		return err
	}
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	if c.apiKey != "" {
		req.Header.Set("Authorization", "basic "+c.apiKey)
	}
	res, err := c.http.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()

	if res.StatusCode < 200 || res.StatusCode >= 300 {
		raw, _ := io.ReadAll(io.LimitReader(res.Body, 4096))
		return fmt.Errorf("topaz %s %s returned %d: %s", method, path, res.StatusCode, strings.TrimSpace(string(raw)))
	}
	if out != nil {
		return json.NewDecoder(res.Body).Decode(out)
	}
	return nil
}

func syncManifestWithRetry(ctx context.Context, topaz *topazClient, path string) error {
	data, err := os.ReadFile(path)
	if err != nil {
		return fmt.Errorf("read %s: %w", path, err)
	}
	var lastErr error
	for attempt := 0; attempt < 15; attempt++ {
		if err := topaz.SyncManifest(ctx, data); err == nil {
			slog.Info("topaz manifest synced", "path", path)
			return nil
		} else {
			lastErr = err
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(1 * time.Second):
		}
	}
	return lastErr
}
