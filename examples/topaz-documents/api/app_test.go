package main

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"
)

type fakeTopaz struct {
	mu       sync.Mutex
	manifest string
	objects  map[string]bool
	rels     map[string]topazRelation
	deleted  []string
	srv      *httptest.Server
}

func newFakeTopaz(t *testing.T) *fakeTopaz {
	t.Helper()
	ft := &fakeTopaz{
		objects: map[string]bool{},
		rels:    map[string]topazRelation{},
	}
	ft.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ft.mu.Lock()
		defer ft.mu.Unlock()
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/api/v3/directory/manifest":
			b, _ := io.ReadAll(r.Body)
			ft.manifest = string(b)
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{}`))
		case r.Method == http.MethodPost && r.URL.Path == "/api/v3/directory/object":
			var req struct {
				Object struct {
					Type string `json:"type"`
					ID   string `json:"id"`
				} `json:"object"`
			}
			_ = json.NewDecoder(r.Body).Decode(&req)
			ft.objects[req.Object.Type+":"+req.Object.ID] = true
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{}`))
		case r.Method == http.MethodDelete && strings.HasPrefix(r.URL.Path, "/api/v3/directory/object/"):
			rest := strings.TrimPrefix(r.URL.Path, "/api/v3/directory/object/")
			objType, objID, _ := strings.Cut(rest, "/")
			objType, _ = url.PathUnescape(objType)
			objID, _ = url.PathUnescape(objID)
			key := objType + ":" + objID
			delete(ft.objects, key)
			ft.deleted = append(ft.deleted, key)
			if r.URL.Query().Get("with_relations") == "true" {
				for rk, rel := range ft.rels {
					if (rel.ObjectType == objType && rel.ObjectID == objID) ||
						(rel.SubjectType == objType && rel.SubjectID == objID) {
						delete(ft.rels, rk)
					}
				}
			}
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{}`))
		case r.Method == http.MethodPost && r.URL.Path == "/api/v3/directory/relation":
			var req struct {
				Relation topazRelation `json:"relation"`
			}
			_ = json.NewDecoder(r.Body).Decode(&req)
			ft.rels[relKey(req.Relation)] = req.Relation
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{}`))
		case r.Method == http.MethodDelete && r.URL.Path == "/api/v3/directory/relation":
			q := r.URL.Query()
			rel := topazRelation{
				ObjectType:  q.Get("object_type"),
				ObjectID:    q.Get("object_id"),
				Relation:    q.Get("relation"),
				SubjectType: q.Get("subject_type"),
				SubjectID:   q.Get("subject_id"),
			}
			delete(ft.rels, relKey(rel))
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{}`))
		case r.Method == http.MethodGet && r.URL.Path == "/api/v3/directory/relations":
			q := r.URL.Query()
			var results []topazRelation
			for _, rel := range ft.rels {
				if rel.ObjectType == q.Get("object_type") && rel.ObjectID == q.Get("object_id") {
					results = append(results, rel)
				}
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{"results": results})
		case r.Method == http.MethodPost && r.URL.Path == "/access/v1/evaluation":
			var req authzenEvalItem
			_ = json.NewDecoder(r.Body).Decode(&req)
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{"decision": ft.evalUnlocked(req)})
		case r.Method == http.MethodPost && r.URL.Path == "/access/v1/evaluations":
			var req struct {
				Evaluations []authzenEvalItem `json:"evaluations"`
			}
			_ = json.NewDecoder(r.Body).Decode(&req)
			out := make([]map[string]bool, len(req.Evaluations))
			for i, ev := range req.Evaluations {
				out[i] = map[string]bool{"decision": ft.evalUnlocked(ev)}
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{"evaluations": out})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(ft.srv.Close)
	return ft
}

func (ft *fakeTopaz) evalUnlocked(ev authzenEvalItem) bool {
	switch ev.Resource.Type {
	case "document":
		var allowed []string
		switch ev.Action.Name {
		case "docs_read":
			allowed = []string{"viewer", "editor", "owner"}
		case "docs_write":
			allowed = []string{"editor", "owner"}
		case "docs_delete":
			allowed = []string{"owner"}
		default:
			return false
		}
		for _, rel := range allowed {
			if _, ok := ft.rels[relKey(topazRelation{
				ObjectType:  ev.Resource.Type,
				ObjectID:    ev.Resource.ID,
				Relation:    rel,
				SubjectType: ev.Subject.Type,
				SubjectID:   ev.Subject.ID,
			})]; ok {
				return true
			}
		}
		return false
	case "project":
		if ev.Action.Name != "project_read" {
			return false
		}
		for _, rel := range []string{"viewer", "editor", "admin"} {
			if _, ok := ft.rels[relKey(topazRelation{
				ObjectType:  "project",
				ObjectID:    ev.Resource.ID,
				Relation:    rel,
				SubjectType: ev.Subject.Type,
				SubjectID:   ev.Subject.ID,
			})]; ok {
				return true
			}
		}
		for _, r := range ft.rels {
			if r.ObjectType == "project" && r.ObjectID == ev.Resource.ID && r.Relation == "organization" && r.SubjectType == "organization" {
				if _, ok := ft.rels[relKey(topazRelation{
					ObjectType:  "organization",
					ObjectID:    r.SubjectID,
					Relation:    "admin",
					SubjectType: ev.Subject.Type,
					SubjectID:   ev.Subject.ID,
				})]; ok {
					return true
				}
			}
		}
		return false
	default:
		return false
	}
}

func (ft *fakeTopaz) seedRelation(r topazRelation) {
	ft.mu.Lock()
	defer ft.mu.Unlock()
	ft.rels[relKey(r)] = r
}

func relKey(r topazRelation) string {
	return r.ObjectType + ":" + r.ObjectID + "#" + r.Relation + "@" + r.SubjectType + ":" + r.SubjectID
}

func (ft *fakeTopaz) hasRelation(r topazRelation) bool {
	ft.mu.Lock()
	defer ft.mu.Unlock()
	_, ok := ft.rels[relKey(r)]
	return ok
}

func TestOrgAndProjectWrappersBootstrapTopaz(t *testing.T) {
	topaz := newFakeTopaz(t)
	identity := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/roots/organization":
			if r.Header.Get("X-Plat5-User-Id") != "usr-1" {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set(auditCreatedHeader, "org-1")
			w.WriteHeader(http.StatusCreated)
			_, _ = w.Write([]byte(`{"id":"org-1","kind":"organization","slug":"acme","display_name":"Acme","creator_member_id":"mem-1"}`))
		case r.Method == http.MethodPost && r.URL.Path == "/nodes/org-1/children/project":
			if r.Header.Get("X-Plat5-Member-Id") != "mem-1" {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set(auditCreatedHeader, "proj-1")
			w.WriteHeader(http.StatusCreated)
			_, _ = w.Write([]byte(`{"id":"proj-1","kind":"project","parent_id":"org-1","slug":"web","display_name":"Web"}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(identity.Close)

	db, err := openDB(context.Background(), ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	tc := newTopazClient(topaz.srv.URL, "")
	app := newApp(
		newNodeWrapperHandler(identity.URL, tc),
		newDocumentHandler(newDocumentStore(db), tc),
		newProfileHandler(newProfileStore(db)),
		nil,
	)

	// 1. POST /orgs forwards to identity and writes organization:org-1#admin@member:mem-1.
	req := httptest.NewRequest(http.MethodPost, "/orgs", strings.NewReader(`{"display_name":"Acme"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Plat5-User-Id", "usr-1")
	res, err := app.Test(req)
	if err != nil {
		t.Fatal(err)
	}
	if res.StatusCode != http.StatusCreated {
		body, _ := io.ReadAll(res.Body)
		t.Fatalf("POST /orgs status=%d body=%s", res.StatusCode, body)
	}
	if !topaz.hasRelation(topazRelation{
		ObjectType: "organization", ObjectID: "org-1", Relation: "admin", SubjectType: "member", SubjectID: "mem-1",
	}) {
		t.Fatalf("expected organization admin relation in Topaz, got %v", topaz.rels)
	}

	// 2. POST /orgs/:org_id/projects forwards to identity and writes parent + admin relations.
	req = httptest.NewRequest(http.MethodPost, "/orgs/org-1/projects", strings.NewReader(`{"display_name":"Web"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Plat5-Member-Id", "mem-1")
	res, err = app.Test(req)
	if err != nil {
		t.Fatal(err)
	}
	if res.StatusCode != http.StatusCreated {
		body, _ := io.ReadAll(res.Body)
		t.Fatalf("POST /orgs/org-1/projects status=%d body=%s", res.StatusCode, body)
	}
	for _, want := range []topazRelation{
		{ObjectType: "project", ObjectID: "proj-1", Relation: "organization", SubjectType: "organization", SubjectID: "org-1"},
		{ObjectType: "project", ObjectID: "proj-1", Relation: "admin", SubjectType: "member", SubjectID: "mem-1"},
	} {
		if !topaz.hasRelation(want) {
			t.Fatalf("missing project relation %+v in Topaz: %v", want, topaz.rels)
		}
	}
}

func TestDocumentsAndSharesLifecycle(t *testing.T) {
	topaz := newFakeTopaz(t)
	db, err := openDB(context.Background(), ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	tc := newTopazClient(topaz.srv.URL, "")
	app := newApp(
		newNodeWrapperHandler("http://unused", tc),
		newDocumentHandler(newDocumentStore(db), tc),
		newProfileHandler(newProfileStore(db)),
		nil,
	)

	// 1. Create document -> writes owner relation on document:<project_id>:<doc_id>.
	req := httptest.NewRequest(http.MethodPost, "/projects/proj-1/documents", strings.NewReader(`{"title":"Spec","body":"v1"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Plat5-Member-Id", "mem-alice")
	res, err := app.Test(req)
	if err != nil {
		t.Fatal(err)
	}
	if res.StatusCode != http.StatusCreated {
		body, _ := io.ReadAll(res.Body)
		t.Fatalf("create document: %d %s", res.StatusCode, body)
	}
	var doc Document
	_ = json.NewDecoder(res.Body).Decode(&doc)
	if doc.ID == "" || doc.Title != "Spec" || doc.CreatedBy != "mem-alice" {
		t.Fatalf("unexpected doc: %+v", doc)
	}
	docResID := "proj-1:" + doc.ID
	if !topaz.hasRelation(topazRelation{
		ObjectType: "document", ObjectID: docResID, Relation: "owner", SubjectType: "member", SubjectID: "mem-alice",
	}) {
		t.Fatalf("owner relation missing in Topaz: %v", topaz.rels)
	}

	bobMemberID := newID()
	topaz.seedRelation(topazRelation{
		ObjectType: "project", ObjectID: "proj-1", Relation: "viewer", SubjectType: "member", SubjectID: bobMemberID,
	})

	// 1b. Per-document Topaz filtering on GET /documents: alice sees doc, bob does not.
	listFor := func(memberID, query string) ([]Document, bool) {
		t.Helper()
		req := httptest.NewRequest(http.MethodGet, "/projects/proj-1/documents"+query, nil)
		req.Header.Set("X-Plat5-Member-Id", memberID)
		res, err := app.Test(req)
		if err != nil || res.StatusCode != http.StatusOK {
			t.Fatalf("list documents for %s: %v %d", memberID, err, res.StatusCode)
		}
		var out struct {
			Documents []Document `json:"documents"`
			HasMore   bool       `json:"has_more"`
		}
		if err := json.NewDecoder(res.Body).Decode(&out); err != nil {
			t.Fatalf("decode list documents: %v", err)
		}
		return out.Documents, out.HasMore
	}
	if docs, hasMore := listFor("mem-alice", ""); len(docs) != 1 || docs[0].ID != doc.ID || hasMore {
		t.Fatalf("alice list = (%+v, %v), want [%s], false", docs, hasMore, doc.ID)
	}
	if docs, hasMore := listFor(bobMemberID, ""); len(docs) != 0 || hasMore {
		t.Fatalf("bob list before share = (%+v, %v), want [], false", docs, hasMore)
	}

	// 2. Share with bob as viewer (called by owner mem-alice).
	req = httptest.NewRequest(http.MethodPost, "/projects/proj-1/documents/"+doc.ID+"/shares", strings.NewReader(`{"member_id":"`+bobMemberID+`","relation":"viewer"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Plat5-Member-Id", "mem-alice")
	res, err = app.Test(req)
	if err != nil || res.StatusCode != http.StatusCreated {
		body, _ := io.ReadAll(res.Body)
		t.Fatalf("create share: %v %d %s", err, res.StatusCode, body)
	}
	if !topaz.hasRelation(topazRelation{
		ObjectType: "document", ObjectID: docResID, Relation: "viewer", SubjectType: "member", SubjectID: bobMemberID,
	}) {
		t.Fatalf("viewer share missing in Topaz: %v", topaz.rels)
	}
	if docs, hasMore := listFor(bobMemberID, ""); len(docs) != 1 || docs[0].ID != doc.ID || hasMore {
		t.Fatalf("bob list after share = (%+v, %v), want [%s], false", docs, hasMore, doc.ID)
	}

	// 3. List shares returns both alice (owner) and bob (viewer).
	req = httptest.NewRequest(http.MethodGet, "/projects/proj-1/documents/"+doc.ID+"/shares", nil)
	res, err = app.Test(req)
	if err != nil || res.StatusCode != http.StatusOK {
		t.Fatalf("list shares: %v %d", err, res.StatusCode)
	}
	var shareList struct {
		Shares []Share `json:"shares"`
	}
	_ = json.NewDecoder(res.Body).Decode(&shareList)
	if len(shareList.Shares) != 2 {
		t.Fatalf("expected 2 shares, got %+v", shareList.Shares)
	}

	// 4. Patch document.
	req = httptest.NewRequest(http.MethodPatch, "/projects/proj-1/documents/"+doc.ID, strings.NewReader(`{"title":"Spec v2"}`))
	req.Header.Set("Content-Type", "application/json")
	res, err = app.Test(req)
	if err != nil || res.StatusCode != http.StatusOK {
		t.Fatalf("patch doc: %v %d", err, res.StatusCode)
	}

	// 5. Revoke bob's share (called by owner mem-alice).
	req = httptest.NewRequest(http.MethodDelete, "/projects/proj-1/documents/"+doc.ID+"/shares/"+bobMemberID+"?relation=viewer", nil)
	req.Header.Set("X-Plat5-Member-Id", "mem-alice")
	res, err = app.Test(req)
	if err != nil || res.StatusCode != http.StatusNoContent {
		body, _ := io.ReadAll(res.Body)
		t.Fatalf("delete share: %v %d %s", err, res.StatusCode, body)
	}
	if topaz.hasRelation(topazRelation{
		ObjectType: "document", ObjectID: docResID, Relation: "viewer", SubjectType: "member", SubjectID: bobMemberID,
	}) {
		t.Fatalf("expected bob share deleted from Topaz")
	}
	if docs, hasMore := listFor(bobMemberID, ""); len(docs) != 0 || hasMore {
		t.Fatalf("bob list after revoke = (%+v, %v), want [], false", docs, hasMore)
	}

	// 6. Lifecycle purge removes remaining docs + Topaz project/doc/member objects.
	eventsSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"events": []lifecycleEvent{
				{ID: "1", Type: "node.purged", Kind: "project", NodeID: "proj-1"},
				{ID: "2", Type: "member.removed", MemberID: "mem-alice"},
				{ID: "3", Type: "user.deleted", UserID: "usr-1"},
			},
		})
	}))
	t.Cleanup(eventsSrv.Close)

	consumer := newLifecycleConsumer(eventsSrv.URL, db, tc)
	if err := consumer.step(context.Background()); err != nil {
		t.Fatalf("lifecycle step: %v", err)
	}
	// Document deleted from SQLite.
	got, err := newDocumentStore(db).get(context.Background(), "proj-1", doc.ID)
	if err != nil || got != nil {
		t.Fatalf("expected doc purged from db, got %+v %v", got, err)
	}
	// Topaz relations cleaned up.
	if len(topaz.rels) != 0 {
		t.Fatalf("expected all Topaz relations removed on purge, remaining: %v", topaz.rels)
	}
}

func TestSyncManifest(t *testing.T) {
	topaz := newFakeTopaz(t)
	tc := newTopazClient(topaz.srv.URL, "")
	if err := syncManifestWithRetry(context.Background(), tc, "../authorizer/manifest.yaml"); err != nil {
		t.Fatalf("sync manifest: %v", err)
	}
	if !bytes.Contains([]byte(topaz.manifest), []byte("docs_read")) {
		t.Fatalf("manifest not uploaded: %s", topaz.manifest)
	}
}

func TestShareAuthorizationPreventsEscalationAndLastOwnerRemoval(t *testing.T) {
	topaz := newFakeTopaz(t)
	db, err := openDB(context.Background(), ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	tc := newTopazClient(topaz.srv.URL, "")
	app := newApp(
		newNodeWrapperHandler("http://unused", tc),
		newDocumentHandler(newDocumentStore(db), tc),
		newProfileHandler(newProfileStore(db)),
		nil,
	)

	aliceID := newID()
	editorID := newID()
	carolID := newID()
	outsiderID := newID()

	// Seed project membership for alice, editor, carol (NOT outsider).
	for _, m := range []string{aliceID, editorID, carolID} {
		topaz.seedRelation(topazRelation{
			ObjectType: "project", ObjectID: "proj-1", Relation: "viewer", SubjectType: "member", SubjectID: m,
		})
	}

	// Alice creates a document (alice becomes owner).
	req := httptest.NewRequest(http.MethodPost, "/projects/proj-1/documents", strings.NewReader(`{"title":"Secret","body":"top"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Plat5-Member-Id", aliceID)
	res, err := app.Test(req)
	if err != nil || res.StatusCode != http.StatusCreated {
		t.Fatalf("create doc: %v %d", err, res.StatusCode)
	}
	var doc Document
	_ = json.NewDecoder(res.Body).Decode(&doc)
	docResID := "proj-1:" + doc.ID

	// Alice grants editor role to editorID.
	req = httptest.NewRequest(http.MethodPost, "/projects/proj-1/documents/"+doc.ID+"/shares", strings.NewReader(`{"member_id":"`+editorID+`","relation":"editor"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Plat5-Member-Id", aliceID)
	res, err = app.Test(req)
	if err != nil || res.StatusCode != http.StatusCreated {
		t.Fatalf("grant editor: %v %d", err, res.StatusCode)
	}

	// 1. Editor MUST NOT be able to escalate self or anyone else to owner -> 403 FORBIDDEN.
	for _, target := range []string{editorID, carolID} {
		req = httptest.NewRequest(http.MethodPost, "/projects/proj-1/documents/"+doc.ID+"/shares", strings.NewReader(`{"member_id":"`+target+`","relation":"owner"}`))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Plat5-Member-Id", editorID)
		res, err = app.Test(req)
		if err != nil || res.StatusCode != http.StatusForbidden {
			body, _ := io.ReadAll(res.Body)
			t.Fatalf("editor grant owner to %s: got %d (%s), want 403", target, res.StatusCode, body)
		}
		if topaz.hasRelation(topazRelation{ObjectType: "document", ObjectID: docResID, Relation: "owner", SubjectType: "member", SubjectID: target}) {
			t.Fatalf("owner relation should NOT have been granted to %s", target)
		}
	}

	// 2. Editor MUST NOT be able to revoke an owner (either explicit ?relation=owner or wildcard DELETE) -> 403 FORBIDDEN.
	for _, q := range []string{"?relation=owner", ""} {
		req = httptest.NewRequest(http.MethodDelete, "/projects/proj-1/documents/"+doc.ID+"/shares/"+aliceID+q, nil)
		req.Header.Set("X-Plat5-Member-Id", editorID)
		res, err = app.Test(req)
		if err != nil || res.StatusCode != http.StatusForbidden {
			body, _ := io.ReadAll(res.Body)
			t.Fatalf("editor revoke owner (%q): got %d (%s), want 403", q, res.StatusCode, body)
		}
		if !topaz.hasRelation(topazRelation{ObjectType: "document", ObjectID: docResID, Relation: "owner", SubjectType: "member", SubjectID: aliceID}) {
			t.Fatalf("alice owner relation should still exist")
		}
	}

	// 3. Editor CAN share as viewer with a valid project member (carol).
	req = httptest.NewRequest(http.MethodPost, "/projects/proj-1/documents/"+doc.ID+"/shares", strings.NewReader(`{"member_id":"`+carolID+`","relation":"viewer"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Plat5-Member-Id", editorID)
	res, err = app.Test(req)
	if err != nil || res.StatusCode != http.StatusCreated {
		t.Fatalf("editor grant viewer to carol: %v %d", err, res.StatusCode)
	}

	// 4. Sharing with a member NOT in the project -> 422 VALIDATION_ERROR.
	req = httptest.NewRequest(http.MethodPost, "/projects/proj-1/documents/"+doc.ID+"/shares", strings.NewReader(`{"member_id":"`+outsiderID+`","relation":"viewer"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Plat5-Member-Id", aliceID)
	res, err = app.Test(req)
	if err != nil || res.StatusCode != http.StatusUnprocessableEntity {
		body, _ := io.ReadAll(res.Body)
		t.Fatalf("share with non-member: got %d (%s), want 422", res.StatusCode, body)
	}

	// 5. Even an owner CANNOT remove the last owner -> 409 CONFLICT.
	req = httptest.NewRequest(http.MethodDelete, "/projects/proj-1/documents/"+doc.ID+"/shares/"+aliceID+"?relation=owner", nil)
	req.Header.Set("X-Plat5-Member-Id", aliceID)
	res, err = app.Test(req)
	if err != nil || res.StatusCode != http.StatusConflict {
		body, _ := io.ReadAll(res.Body)
		t.Fatalf("remove last owner: got %d (%s), want 409", res.StatusCode, body)
	}

	// 6. Once Alice grants owner to Carol, Alice can relinquish ownership cleanly -> 204.
	req = httptest.NewRequest(http.MethodPost, "/projects/proj-1/documents/"+doc.ID+"/shares", strings.NewReader(`{"member_id":"`+carolID+`","relation":"owner"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Plat5-Member-Id", aliceID)
	res, err = app.Test(req)
	if err != nil || res.StatusCode != http.StatusCreated {
		t.Fatalf("owner grant owner to carol: %v %d", err, res.StatusCode)
	}
	req = httptest.NewRequest(http.MethodDelete, "/projects/proj-1/documents/"+doc.ID+"/shares/"+aliceID+"?relation=owner", nil)
	req.Header.Set("X-Plat5-Member-Id", aliceID)
	res, err = app.Test(req)
	if err != nil || res.StatusCode != http.StatusNoContent {
		t.Fatalf("relinquish ownership with co-owner: %v %d", err, res.StatusCode)
	}
}

func TestProfileEnforcesSelfUserHeader(t *testing.T) {
	topaz := newFakeTopaz(t)
	db, err := openDB(context.Background(), ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	tc := newTopazClient(topaz.srv.URL, "")
	app := newApp(
		newNodeWrapperHandler("http://unused", tc),
		newDocumentHandler(newDocumentStore(db), tc),
		newProfileHandler(newProfileStore(db)),
		nil,
	)

	// Missing X-Plat5-User-Id -> 400
	res, err := app.Test(httptest.NewRequest(http.MethodGet, "/users/usr-1/profile", nil))
	if err != nil || res.StatusCode != http.StatusBadRequest {
		t.Fatalf("missing user header: got %d, want 400", res.StatusCode)
	}
	// Mismatched X-Plat5-User-Id -> 403
	req := httptest.NewRequest(http.MethodPut, "/users/usr-1/profile", strings.NewReader(`{"bio":"hijack"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Plat5-User-Id", "usr-other")
	res, err = app.Test(req)
	if err != nil || res.StatusCode != http.StatusForbidden {
		t.Fatalf("mismatched user header: got %d, want 403", res.StatusCode)
	}
	// Matching X-Plat5-User-Id -> 200
	req = httptest.NewRequest(http.MethodPut, "/users/usr-1/profile", strings.NewReader(`{"bio":"ok"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Plat5-User-Id", "usr-1")
	res, err = app.Test(req)
	if err != nil || res.StatusCode != http.StatusOK {
		t.Fatalf("matching user header: got %d, want 200", res.StatusCode)
	}
}

func TestSignatureVerificationV2(t *testing.T) {
	if _, err := newSignatureVerifierFromEnv(func(k string) string {
		if k == "REQUIRE_UPSTREAM_SIGNATURE" {
			return "true"
		}
		return ""
	}); err == nil {
		t.Fatal("expected error when REQUIRE_UPSTREAM_SIGNATURE=true without keys")
	}

	custPriv := ed25519.NewKeyFromSeed(bytes.Repeat([]byte{4}, ed25519.SeedSize))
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

	db, err := openDB(context.Background(), ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	tc := newTopazClient("http://unused", "")
	app := newApp(
		newNodeWrapperHandler("http://unused", tc),
		newDocumentHandler(newDocumentStore(db), tc),
		newProfileHandler(newProfileStore(db)),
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

	// Valid signed GET with empty-body Content-Digest succeeds.
	res, err := app.Test(sign("customer", http.MethodGet, "/users/usr-1/profile", nil, map[string]string{"X-Plat5-User-Id": "usr-1"}))
	if err != nil || res.StatusCode != http.StatusOK {
		t.Fatalf("valid signed request: %v %d", err, res.StatusCode)
	}
	// Empty body without Content-Digest returns 401.
	res, err = app.Test(signWithDigest("customer", http.MethodGet, "/users/usr-1/profile", nil, "", map[string]string{"X-Plat5-User-Id": "usr-1"}))
	if err != nil || res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("missing Content-Digest on empty body: %v %d, want 401", err, res.StatusCode)
	}
	// Valid signed PUT with Content-Digest succeeds.
	putBody := []byte(`{"bio":"signed"}`)
	res, err = app.Test(sign("customer", http.MethodPut, "/users/usr-1/profile", putBody, map[string]string{"X-Plat5-User-Id": "usr-1"}))
	if err != nil || res.StatusCode != http.StatusOK {
		t.Fatalf("valid signed PUT: %v %d", err, res.StatusCode)
	}
	// Non-empty body (<= 64 KiB) without Content-Digest returns 401.
	res, err = app.Test(signWithDigest("customer", http.MethodPut, "/users/usr-1/profile", putBody, "", map[string]string{"X-Plat5-User-Id": "usr-1"}))
	if err != nil || res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("missing Content-Digest on non-empty body: %v %d, want 401", err, res.StatusCode)
	}
	// Body > 64 KiB: omitted Content-Digest passes signature verification (reaches handler -> 422),
	// while present-but-wrong Content-Digest returns 401.
	largeBody := []byte(`{"bio":"` + strings.Repeat("a", maxDigestBodyBytes+16) + `"}`)
	res, err = app.Test(signWithDigest("customer", http.MethodPut, "/users/usr-1/profile", largeBody, "", map[string]string{"X-Plat5-User-Id": "usr-1"}))
	if err != nil || res.StatusCode != http.StatusUnprocessableEntity {
		t.Fatalf("large body without Content-Digest: %v %d, want 422", err, res.StatusCode)
	}
	emptyDigest := "sha-256=:47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=:"
	res, err = app.Test(signWithDigest("customer", http.MethodPut, "/users/usr-1/profile", largeBody, emptyDigest, map[string]string{"X-Plat5-User-Id": "usr-1"}))
	if err != nil || res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("large body with wrong Content-Digest: %v %d, want 401", err, res.StatusCode)
	}
	// Wrong plane returns 401.
	res, err = app.Test(sign("operator", http.MethodGet, "/users/usr-1/profile", nil, map[string]string{"X-Plat5-User-Id": "usr-1"}))
	if err != nil || res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("wrong plane: %v %d, want 401", err, res.StatusCode)
	}

	// Duplicate X-Plat5-Signature, Content-Digest, or X-Request-ID headers return 401.
	dupSig := sign("customer", http.MethodGet, "/users/usr-1/profile", nil, map[string]string{"X-Plat5-User-Id": "usr-1"})
	dupSig.Header.Add(headerSignature, dupSig.Header.Get(headerSignature))
	if res, err = app.Test(dupSig); err != nil || res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("duplicate X-Plat5-Signature: %v %d, want 401", err, res.StatusCode)
	}
	dupDigest := sign("customer", http.MethodGet, "/users/usr-1/profile", nil, map[string]string{"X-Plat5-User-Id": "usr-1"})
	dupDigest.Header.Add(headerContentDigest, dupDigest.Header.Get(headerContentDigest))
	if res, err = app.Test(dupDigest); err != nil || res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("duplicate Content-Digest: %v %d, want 401", err, res.StatusCode)
	}
	dupReqID := sign("customer", http.MethodGet, "/users/usr-1/profile", nil, map[string]string{"X-Plat5-User-Id": "usr-1"})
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
	res, err = app.Test(signHost("customer", "evil:3000", http.MethodGet, "/users/usr-1/profile", nil, emptyDigest, map[string]string{"X-Plat5-User-Id": "usr-1"}))
	if err != nil || res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("disallowed authority: %v %d, want 401", err, res.StatusCode)
	}

	// Staged rollout: REQUIRE_UPSTREAM_SIGNATURE=true rejects unsigned requests;
	// REQUIRE_UPSTREAM_SIGNATURE=false allows unsigned requests while still rejecting invalid/duplicate signatures.
	unsigned := httptest.NewRequest(http.MethodGet, "http://api:3000/users/usr-1/profile", nil)
	unsigned.Host = "api:3000"
	unsigned.Header.Set("X-Plat5-User-Id", "usr-1")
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
		newNodeWrapperHandler("http://unused", tc),
		newDocumentHandler(newDocumentStore(db), tc),
		newProfileHandler(newProfileStore(db)),
		stagedVerifier,
	)
	unsigned = httptest.NewRequest(http.MethodGet, "http://api:3000/users/usr-1/profile", nil)
	unsigned.Host = "api:3000"
	unsigned.Header.Set("X-Plat5-User-Id", "usr-1")
	if res, err = stagedApp.Test(unsigned); err != nil || res.StatusCode != http.StatusOK {
		t.Fatalf("unsigned with REQUIRE_UPSTREAM_SIGNATURE=false: %v %d, want 200", err, res.StatusCode)
	}
	badSig := httptest.NewRequest(http.MethodGet, "http://api:3000/users/usr-1/profile", nil)
	badSig.Host = "api:3000"
	badSig.Header.Set("X-Plat5-User-Id", "usr-1")
	badSig.Header.Set(headerSignature, "v2,plane=customer,kid=k1,t=1700000000,sig="+zeroSigB64)
	if res, err = stagedApp.Test(badSig); err != nil || res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("invalid sig with REQUIRE_UPSTREAM_SIGNATURE=false: %v %d, want 401", err, res.StatusCode)
	}
	dupStaged := sign("customer", http.MethodGet, "/users/usr-1/profile", nil, map[string]string{"X-Plat5-User-Id": "usr-1"})
	dupStaged.Header.Add(headerSignature, dupStaged.Header.Get(headerSignature))
	if res, err = stagedApp.Test(dupStaged); err != nil || res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("duplicate sig with REQUIRE_UPSTREAM_SIGNATURE=false: %v %d, want 401", err, res.StatusCode)
	}
}
