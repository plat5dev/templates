package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

type fakeTopaz struct {
	mu      sync.Mutex
	rels    []topazRelation
	deleted []string
}

func (f *fakeTopaz) server(t *testing.T) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/api/v3/directory/object":
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{}`))
		case r.Method == http.MethodDelete && strings.HasPrefix(r.URL.Path, "/api/v3/directory/object/"):
			f.deleted = append(f.deleted, strings.TrimPrefix(r.URL.Path, "/api/v3/directory/object/"))
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{}`))
		case r.Method == http.MethodPost && r.URL.Path == "/api/v3/directory/relation":
			var body struct {
				Relation topazRelation `json:"relation"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			f.rels = append(f.rels, body.Relation)
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{}`))
		case r.Method == http.MethodDelete && r.URL.Path == "/api/v3/directory/relation":
			q := r.URL.Query()
			kept := f.rels[:0]
			for _, rel := range f.rels {
				if rel.ObjectType == q.Get("object_type") && rel.ObjectID == q.Get("object_id") &&
					rel.Relation == q.Get("relation") && rel.SubjectType == q.Get("subject_type") &&
					rel.SubjectID == q.Get("subject_id") {
					continue
				}
				kept = append(kept, rel)
			}
			f.rels = kept
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{}`))
		case r.Method == http.MethodGet && r.URL.Path == "/api/v3/directory/relations":
			q := r.URL.Query()
			var res []topazRelation
			for _, rel := range f.rels {
				if ot := q.Get("object_type"); ot != "" && rel.ObjectType != ot {
					continue
				}
				if oid := q.Get("object_id"); oid != "" && rel.ObjectID != oid {
					continue
				}
				if st := q.Get("subject_type"); st != "" && rel.SubjectType != st {
					continue
				}
				if sid := q.Get("subject_id"); sid != "" && rel.SubjectID != sid {
					continue
				}
				res = append(res, rel)
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"results": res})
		case r.Method == http.MethodPost && r.URL.Path == "/access/v1/evaluation":
			var item authzenEvalItem
			_ = json.NewDecoder(r.Body).Decode(&item)
			_ = json.NewEncoder(w).Encode(map[string]any{"decision": f.allows(item)})
		case r.Method == http.MethodPost && r.URL.Path == "/access/v1/evaluations":
			var req struct {
				Evaluations []authzenEvalItem `json:"evaluations"`
			}
			_ = json.NewDecoder(r.Body).Decode(&req)
			out := make([]map[string]bool, len(req.Evaluations))
			for i, item := range req.Evaluations {
				out[i] = map[string]bool{"decision": f.allows(item)}
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"evaluations": out})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(srv.Close)
	return srv
}

func (f *fakeTopaz) allows(item authzenEvalItem) bool {
	for _, rel := range f.rels {
		if rel.ObjectType == item.Resource.Type && rel.ObjectID == item.Resource.ID &&
			rel.SubjectType == item.Subject.Type && rel.SubjectID == item.Subject.ID {
			if item.Action.Name == "todos_read" {
				return true
			}
			if item.Action.Name == "todos_write" && (rel.Relation == "owner" || rel.Relation == "editor") {
				return true
			}
			if item.Action.Name == "todos_delete" && rel.Relation == "owner" {
				return true
			}
		}
	}
	return false
}

func TestUserFirstTodoLifecycleAndSharing(t *testing.T) {
	ctx := t.Context()
	db, err := openDB(ctx, ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	aliceID := newID()
	bobID := newID()
	aliceName := "Alice"
	bobName := "Bob"

	idSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost && r.URL.Path == "/internal/users/lookup" {
			var req struct {
				UserIDs []string `json:"user_ids"`
			}
			_ = json.NewDecoder(r.Body).Decode(&req)
			var users []map[string]any
			for _, id := range req.UserIDs {
				switch id {
				case aliceID:
					users = append(users, map[string]any{"id": aliceID, "name": aliceName})
				case bobID:
					users = append(users, map[string]any{"id": bobID, "name": bobName})
				}
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"users": users})
			return
		}
		if r.Method == http.MethodGet && r.URL.Path == "/internal/events" {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"events": []lifecycleEvent{{ID: newID(), Type: "user.deleted", UserID: aliceID}},
			})
			return
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	defer idSrv.Close()

	ft := &fakeTopaz{}
	topazSrv := ft.server(t)
	topaz := newTopazClient(topazSrv.URL, "dev-key")
	app := newApp(newTodoHandler(newTodoStore(db), topaz, newIdentityLookupClient(idSrv.URL)), nil)

	// 1. Alice creates a todo -> X-Plat5-Audit-Resource and owner_name hydrated from Identity.
	createReq := httptest.NewRequest(http.MethodPost, "/api/todos", strings.NewReader(`{"title":"Read docs","notes":"AuthZEN on user scope"}`))
	createReq.Header.Set("Content-Type", "application/json")
	createReq.Header.Set("X-Plat5-User-Id", aliceID)
	res, err := app.Test(createReq)
	if err != nil || res.StatusCode != http.StatusCreated {
		t.Fatalf("POST /api/todos: err=%v status=%d", err, res.StatusCode)
	}
	var created todo
	if err := json.NewDecoder(res.Body).Decode(&created); err != nil {
		t.Fatal(err)
	}
	if created.OwnerID != aliceID || created.OwnerName == nil || *created.OwnerName != "Alice" {
		t.Fatalf("unexpected created todo: %+v", created)
	}
	if got := res.Header.Get(auditResourceHeader); got != "todo:"+created.ID {
		t.Fatalf("X-Plat5-Audit-Resource = %q, want %q", got, "todo:"+created.ID)
	}

	// 2. Bob sees 0 todos before sharing.
	bobList := httptest.NewRequest(http.MethodGet, "/api/todos", nil)
	bobList.Header.Set("X-Plat5-User-Id", bobID)
	res, err = app.Test(bobList)
	if err != nil || res.StatusCode != http.StatusOK {
		t.Fatalf("GET /api/todos (bob before share): err=%v status=%d", err, res.StatusCode)
	}
	var listResp struct {
		Todos []todo `json:"todos"`
	}
	_ = json.NewDecoder(res.Body).Decode(&listResp)
	if len(listResp.Todos) != 0 {
		t.Fatalf("bob saw %d todos before sharing, want 0", len(listResp.Todos))
	}

	// 3. Alice shares the todo with Bob as editor.
	shareReq := httptest.NewRequest(http.MethodPost, "/api/todos/"+created.ID+"/shares", strings.NewReader(`{"user_id":"`+bobID+`","relation":"editor"}`))
	shareReq.Header.Set("Content-Type", "application/json")
	shareReq.Header.Set("X-Plat5-User-Id", aliceID)
	res, err = app.Test(shareReq)
	if err != nil || res.StatusCode != http.StatusCreated {
		t.Fatalf("POST share: err=%v status=%d", err, res.StatusCode)
	}

	// 4. Bob now lists the shared todo with Alice's live display name from Identity lookup.
	bobList2 := httptest.NewRequest(http.MethodGet, "/api/todos", nil)
	bobList2.Header.Set("X-Plat5-User-Id", bobID)
	res, err = app.Test(bobList2)
	if err != nil || res.StatusCode != http.StatusOK {
		t.Fatalf("GET /api/todos (bob after share): err=%v status=%d", err, res.StatusCode)
	}
	_ = json.NewDecoder(res.Body).Decode(&listResp)
	if len(listResp.Todos) != 1 || listResp.Todos[0].ID != created.ID || listResp.Todos[0].OwnerName == nil || *listResp.Todos[0].OwnerName != "Alice" {
		t.Fatalf("unexpected bob list after share: %+v", listResp.Todos)
	}

	// 5. Lifecycle consumer processes user.deleted for Alice -> deletes todo and Topaz objects.
	consumer := newLifecycleConsumer(idSrv.URL, db, topaz)
	if err := consumer.step(ctx); err != nil {
		t.Fatalf("lifecycle step: %v", err)
	}
	if _, err := newTodoStore(db).get(ctx, created.ID); err == nil {
		t.Fatal("expected Alice's todo to be deleted after user.deleted")
	}
	if len(ft.deleted) != 2 {
		t.Fatalf("expected Topaz delete for todo + user, got %v", ft.deleted)
	}
}
