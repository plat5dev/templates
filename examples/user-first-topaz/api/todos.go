package main

import (
	"context"
	"database/sql"
	"errors"
	"log/slog"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gofiber/fiber/v3"
)

const (
	maxTitleLen = 200
	maxNotesLen = 10000
)

type todo struct {
	ID        string  `json:"id"`
	OwnerID   string  `json:"owner_id"`
	OwnerName *string `json:"owner_name"`
	Title     string  `json:"title"`
	Notes     string  `json:"notes"`
	Done      bool    `json:"done"`
	CreatedAt string  `json:"created_at"`
	UpdatedAt string  `json:"updated_at"`
}

type todoShare struct {
	UserID   string  `json:"user_id"`
	UserName *string `json:"user_name"`
	Relation string  `json:"relation"`
}

type todoStore struct {
	db *sql.DB
}

func newTodoStore(db *sql.DB) *todoStore { return &todoStore{db: db} }

func (s *todoStore) listByIDs(ctx context.Context, ownerID string, sharedIDs []string) ([]todo, error) {
	args := []any{ownerID}
	query := `SELECT id, owner_id, title, notes, done, created_at, updated_at
		FROM todos WHERE owner_id = ?`
	if len(sharedIDs) > 0 {
		placeholders := make([]string, len(sharedIDs))
		for i, id := range sharedIDs {
			placeholders[i] = "?"
			args = append(args, id)
		}
		query += ` OR id IN (` + strings.Join(placeholders, ",") + `)`
	}
	query += ` ORDER BY id DESC`

	rows, err := s.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, errDB(err)
	}
	defer rows.Close()

	out := []todo{}
	for rows.Next() {
		var t todo
		var done int
		if err := rows.Scan(&t.ID, &t.OwnerID, &t.Title, &t.Notes, &done, &t.CreatedAt, &t.UpdatedAt); err != nil {
			return nil, errDB(err)
		}
		t.Done = done != 0
		out = append(out, t)
	}
	if err := rows.Err(); err != nil {
		return nil, errDB(err)
	}
	return out, nil
}

func (s *todoStore) get(ctx context.Context, id string) (todo, error) {
	var t todo
	var done int
	err := s.db.QueryRowContext(ctx,
		`SELECT id, owner_id, title, notes, done, created_at, updated_at FROM todos WHERE id = ?`, id,
	).Scan(&t.ID, &t.OwnerID, &t.Title, &t.Notes, &done, &t.CreatedAt, &t.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return todo{}, errNotFound("todo", id)
	}
	if err != nil {
		return todo{}, errDB(err)
	}
	t.Done = done != 0
	return t, nil
}

func (s *todoStore) create(ctx context.Context, ownerID, title, notes string) (todo, error) {
	now := timestamp(time.Now())
	t := todo{
		ID:        newID(),
		OwnerID:   ownerID,
		Title:     title,
		Notes:     notes,
		Done:      false,
		CreatedAt: now,
		UpdatedAt: now,
	}
	if _, err := s.db.ExecContext(ctx,
		`INSERT INTO todos (id, owner_id, title, notes, done, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?)`,
		t.ID, t.OwnerID, t.Title, t.Notes, t.CreatedAt, t.UpdatedAt,
	); err != nil {
		return todo{}, errDB(err)
	}
	return t, nil
}

func (s *todoStore) update(ctx context.Context, id string, title, notes *string, done *bool) (todo, todo, error) {
	before, err := s.get(ctx, id)
	if err != nil {
		return todo{}, todo{}, err
	}
	after := before
	if title != nil {
		after.Title = *title
	}
	if notes != nil {
		after.Notes = *notes
	}
	if done != nil {
		after.Done = *done
	}
	after.UpdatedAt = timestamp(time.Now())
	doneInt := 0
	if after.Done {
		doneInt = 1
	}
	if _, err := s.db.ExecContext(ctx,
		`UPDATE todos SET title = ?, notes = ?, done = ?, updated_at = ? WHERE id = ?`,
		after.Title, after.Notes, doneInt, after.UpdatedAt, after.ID,
	); err != nil {
		return todo{}, todo{}, errDB(err)
	}
	return before, after, nil
}

func (s *todoStore) delete(ctx context.Context, id string) error {
	res, err := s.db.ExecContext(ctx, `DELETE FROM todos WHERE id = ?`, id)
	if err != nil {
		return errDB(err)
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return errNotFound("todo", id)
	}
	return nil
}

func listOwnerTodoIDs(ctx context.Context, tx *sql.Tx, ownerID string) ([]string, error) {
	rows, err := tx.QueryContext(ctx, `SELECT id FROM todos WHERE owner_id = ?`, ownerID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

func deleteOwnerTodos(ctx context.Context, tx *sql.Tx, ownerID string) error {
	_, err := tx.ExecContext(ctx, `DELETE FROM todos WHERE owner_id = ?`, ownerID)
	return err
}

type todoHandler struct {
	store    *todoStore
	topaz    *topazClient
	identity *identityLookupClient
}

func newTodoHandler(store *todoStore, topaz *topazClient, identity *identityLookupClient) *todoHandler {
	return &todoHandler{store: store, topaz: topaz, identity: identity}
}

func (h *todoHandler) list(c fiber.Ctx) error {
	userID := strings.TrimSpace(c.Get("X-Plat5-User-Id"))
	if userID == "" {
		return errUnauthorized("missing X-Plat5-User-Id")
	}

	var sharedIDs []string
	if h.topaz != nil {
		rels, err := h.topaz.ListSubjectRelations(c.Context(), "todo", "user", userID)
		if err != nil {
			return errUnavailable(err)
		}
		seen := map[string]struct{}{}
		for _, r := range rels {
			if r.ObjectID != "" {
				if _, ok := seen[r.ObjectID]; !ok {
					seen[r.ObjectID] = struct{}{}
					sharedIDs = append(sharedIDs, r.ObjectID)
				}
			}
		}
	}

	todos, err := h.store.listByIDs(c.Context(), userID, sharedIDs)
	if err != nil {
		return err
	}
	if h.topaz != nil && len(todos) > 0 {
		ids := make([]string, len(todos))
		for i, t := range todos {
			ids[i] = t.ID
		}
		decisions, err := h.topaz.EvaluateBatch(c.Context(), userID, "todos_read", "todo", ids)
		if err != nil {
			return errUnavailable(err)
		}
		filtered := make([]todo, 0, len(todos))
		for i, ok := range decisions {
			if ok {
				filtered = append(filtered, todos[i])
			}
		}
		todos = filtered
	}

	h.hydrateTodoOwners(c.Context(), todos)
	return c.JSON(fiber.Map{"todos": todos})
}

func (h *todoHandler) create(c fiber.Ctx) error {
	userID := strings.TrimSpace(c.Get("X-Plat5-User-Id"))
	if userID == "" {
		return errUnauthorized("missing X-Plat5-User-Id")
	}
	var req struct {
		Title string `json:"title"`
		Notes string `json:"notes"`
	}
	if err := decodeJSON(c, &req); err != nil {
		return err
	}
	title := strings.TrimSpace(req.Title)
	var errs fieldErrors
	if title == "" {
		errs.add("title", "Title is required.")
	} else if utf8.RuneCountInString(title) > maxTitleLen {
		errs.add("title", "Title is too long.")
	}
	if utf8.RuneCountInString(req.Notes) > maxNotesLen {
		errs.add("notes", "Notes are too long.")
	}
	if err := errs.err(); err != nil {
		return err
	}

	created, err := h.store.create(c.Context(), userID, title, req.Notes)
	if err != nil {
		return err
	}

	if h.topaz != nil {
		if err := h.topaz.SetObject(c.Context(), "user", userID); err != nil {
			_ = h.store.delete(c.Context(), created.ID)
			return errUnavailable(err)
		}
		if err := h.topaz.SetObject(c.Context(), "todo", created.ID); err != nil {
			_ = h.store.delete(c.Context(), created.ID)
			return errUnavailable(err)
		}
		if err := h.topaz.SetRelation(c.Context(), topazRelation{
			ObjectType:  "todo",
			ObjectID:    created.ID,
			Relation:    "owner",
			SubjectType: "user",
			SubjectID:   userID,
		}); err != nil {
			_ = h.store.delete(c.Context(), created.ID)
			return errUnavailable(err)
		}
	}

	// Tag audit event with the newly created resource (create routes don't have
	// a static resource template in services/api.yml).
	setAuditCreated(c, created.ID)
	setAuditResource(c, "todo", created.ID)
	setAuditDetails(c, auditDetails{"title": created.Title})

	items := []todo{created}
	h.hydrateTodoOwners(c.Context(), items)
	return c.Status(fiber.StatusCreated).JSON(items[0])
}

func (h *todoHandler) get(c fiber.Ctx) error {
	id := c.Params("todo_id")
	if !isID(id) {
		return errNotFound("todo", id)
	}
	item, err := h.store.get(c.Context(), id)
	if err != nil {
		return err
	}
	items := []todo{item}
	h.hydrateTodoOwners(c.Context(), items)
	return c.JSON(items[0])
}

func (h *todoHandler) update(c fiber.Ctx) error {
	id := c.Params("todo_id")
	if !isID(id) {
		return errNotFound("todo", id)
	}
	var req struct {
		Title optional[string] `json:"title"`
		Notes optional[string] `json:"notes"`
		Done  optional[bool]   `json:"done"`
	}
	if err := decodeJSON(c, &req); err != nil {
		return err
	}
	var titlePtr, notesPtr *string
	var donePtr *bool
	var errs fieldErrors
	if req.Title.Set {
		if req.Title.Invalid || req.Title.Value == nil {
			errs.add("title", "Title must be a string.")
		} else {
			t := strings.TrimSpace(*req.Title.Value)
			if t == "" {
				errs.add("title", "Title is required.")
			} else if utf8.RuneCountInString(t) > maxTitleLen {
				errs.add("title", "Title is too long.")
			} else {
				titlePtr = &t
			}
		}
	}
	if req.Notes.Set {
		if req.Notes.Invalid || req.Notes.Value == nil {
			errs.add("notes", "Notes must be a string.")
		} else if utf8.RuneCountInString(*req.Notes.Value) > maxNotesLen {
			errs.add("notes", "Notes are too long.")
		} else {
			n := *req.Notes.Value
			notesPtr = &n
		}
	}
	if req.Done.Set {
		if req.Done.Invalid || req.Done.Value == nil {
			errs.add("done", "Done must be a boolean.")
		} else {
			d := *req.Done.Value
			donePtr = &d
		}
	}
	if err := errs.err(); err != nil {
		return err
	}

	before, after, err := h.store.update(c.Context(), id, titlePtr, notesPtr, donePtr)
	if err != nil {
		return err
	}
	details := auditDetails{}
	details.changed("title", before.Title, after.Title)
	if before.Done != after.Done {
		details["done"] = after.Done
	}
	setAuditDetails(c, details)

	items := []todo{after}
	h.hydrateTodoOwners(c.Context(), items)
	return c.JSON(items[0])
}

func (h *todoHandler) delete(c fiber.Ctx) error {
	id := c.Params("todo_id")
	if !isID(id) {
		return errNotFound("todo", id)
	}
	if err := h.store.delete(c.Context(), id); err != nil {
		return err
	}
	if h.topaz != nil {
		if err := h.topaz.DeleteObject(c.Context(), "todo", id); err != nil {
			slog.Warn("failed to delete topaz todo object", "todo_id", id, "error_message", err.Error())
		}
	}
	return c.SendStatus(fiber.StatusNoContent)
}

func (h *todoHandler) listShares(c fiber.Ctx) error {
	id := c.Params("todo_id")
	if !isID(id) {
		return errNotFound("todo", id)
	}
	if _, err := h.store.get(c.Context(), id); err != nil {
		return err
	}
	if h.topaz == nil {
		return c.JSON(fiber.Map{"shares": []todoShare{}})
	}
	rels, err := h.topaz.ListRelations(c.Context(), "todo", id)
	if err != nil {
		return errUnavailable(err)
	}
	shares := make([]todoShare, 0, len(rels))
	userIDs := make([]string, 0, len(rels))
	for _, r := range rels {
		if r.SubjectType != "user" {
			continue
		}
		shares = append(shares, todoShare{UserID: r.SubjectID, Relation: r.Relation})
		userIDs = append(userIDs, r.SubjectID)
	}
	sort.Slice(shares, func(i, j int) bool {
		if shares[i].UserID != shares[j].UserID {
			return shares[i].UserID < shares[j].UserID
		}
		return shares[i].Relation < shares[j].Relation
	})
	if names, err := h.identity.LookupNames(c.Context(), userIDs); err == nil {
		for i := range shares {
			shares[i].UserName = names[shares[i].UserID]
		}
	}
	return c.JSON(fiber.Map{"shares": shares})
}

func (h *todoHandler) createShare(c fiber.Ctx) error {
	id := c.Params("todo_id")
	if !isID(id) {
		return errNotFound("todo", id)
	}
	if _, err := h.store.get(c.Context(), id); err != nil {
		return err
	}
	var req struct {
		UserID   string `json:"user_id"`
		Relation string `json:"relation"`
	}
	if err := decodeJSON(c, &req); err != nil {
		return err
	}
	var errs fieldErrors
	if !isID(req.UserID) {
		errs.add("user_id", "Must be a valid user ULID.")
	}
	if req.Relation != "viewer" && req.Relation != "editor" {
		errs.add("relation", "Must be viewer or editor.")
	}
	if err := errs.err(); err != nil {
		return err
	}
	if h.topaz != nil {
		if err := h.topaz.SetObject(c.Context(), "user", req.UserID); err != nil {
			return errUnavailable(err)
		}
		if err := h.topaz.SetRelation(c.Context(), topazRelation{
			ObjectType:  "todo",
			ObjectID:    id,
			Relation:    req.Relation,
			SubjectType: "user",
			SubjectID:   req.UserID,
		}); err != nil {
			return errUnavailable(err)
		}
	}
	setAuditDetails(c, auditDetails{"shared_with": req.UserID, "relation": req.Relation})
	share := todoShare{UserID: req.UserID, Relation: req.Relation}
	if names, err := h.identity.LookupNames(c.Context(), []string{req.UserID}); err == nil {
		share.UserName = names[req.UserID]
	}
	return c.Status(fiber.StatusCreated).JSON(share)
}

func (h *todoHandler) deleteShare(c fiber.Ctx) error {
	id := c.Params("todo_id")
	targetUserID := c.Params("user_id")
	if !isID(id) || !isID(targetUserID) {
		return errNotFound("share", targetUserID)
	}
	if _, err := h.store.get(c.Context(), id); err != nil {
		return err
	}
	if h.topaz != nil {
		for _, rel := range []string{"viewer", "editor"} {
			if err := h.topaz.DeleteRelation(c.Context(), topazRelation{
				ObjectType:  "todo",
				ObjectID:    id,
				Relation:    rel,
				SubjectType: "user",
				SubjectID:   targetUserID,
			}); err != nil {
				return errUnavailable(err)
			}
		}
	}
	setAuditDetails(c, auditDetails{"unshared_user": targetUserID})
	return c.SendStatus(fiber.StatusNoContent)
}

func (h *todoHandler) hydrateTodoOwners(ctx context.Context, todos []todo) {
	if h.identity == nil || len(todos) == 0 {
		return
	}
	ids := make([]string, len(todos))
	for i, t := range todos {
		ids[i] = t.OwnerID
	}
	names, err := h.identity.LookupNames(ctx, ids)
	if err != nil {
		slog.Warn("identity user lookup failed", "error_message", err.Error())
		return
	}
	for i := range todos {
		todos[i].OwnerName = names[todos[i].OwnerID]
	}
}
