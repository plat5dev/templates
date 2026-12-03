package main

import (
	"context"
	"database/sql"
	"errors"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gofiber/fiber/v3"
)

const (
	maxDocTitleLen = 200
	maxDocBodyLen  = 20000
	docColumns     = `id, project_id, title, body, created_by, created_at, updated_at`
)

var shareRelations = map[string]bool{
	"viewer": true,
	"editor": true,
	"owner":  true,
}

type Document struct {
	ID        string `json:"id"`
	ProjectID string `json:"project_id"`
	Title     string `json:"title"`
	Body      string `json:"body"`
	CreatedBy string `json:"created_by"`
	CreatedAt string `json:"created_at"`
	UpdatedAt string `json:"updated_at"`
}

type Share struct {
	MemberID string `json:"member_id"`
	Relation string `json:"relation"`
}

type documentStore struct{ db *sql.DB }

func newDocumentStore(db *sql.DB) *documentStore { return &documentStore{db: db} }

func scanDocument(s interface{ Scan(...any) error }) (*Document, error) {
	var d Document
	if err := s.Scan(&d.ID, &d.ProjectID, &d.Title, &d.Body, &d.CreatedBy, &d.CreatedAt, &d.UpdatedAt); err != nil {
		return nil, err
	}
	return &d, nil
}

func (s *documentStore) list(ctx context.Context, projectID string, p page) ([]Document, bool, error) {
	var rows *sql.Rows
	var err error
	if p.startingAfter != "" {
		rows, err = s.db.QueryContext(ctx,
			`SELECT `+docColumns+` FROM documents WHERE project_id = ? AND id > ? ORDER BY id ASC LIMIT ?`,
			projectID, p.startingAfter, p.limit+1)
	} else {
		rows, err = s.db.QueryContext(ctx,
			`SELECT `+docColumns+` FROM documents WHERE project_id = ? ORDER BY id ASC LIMIT ?`,
			projectID, p.limit+1)
	}
	if err != nil {
		return nil, false, err
	}
	defer rows.Close()

	docs := make([]Document, 0)
	for rows.Next() {
		d, err := scanDocument(rows)
		if err != nil {
			return nil, false, err
		}
		docs = append(docs, *d)
	}
	if err := rows.Err(); err != nil {
		return nil, false, err
	}
	trimmed, hasMore := trimPage(docs, p)
	return trimmed, hasMore, nil
}

func (s *documentStore) get(ctx context.Context, projectID, docID string) (*Document, error) {
	d, err := scanDocument(s.db.QueryRowContext(ctx,
		`SELECT `+docColumns+` FROM documents WHERE project_id = ? AND id = ?`, projectID, docID))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	return d, err
}

func (s *documentStore) create(ctx context.Context, d Document) (*Document, error) {
	_, err := s.db.ExecContext(ctx,
		`INSERT INTO documents (`+docColumns+`) VALUES (?, ?, ?, ?, ?, ?, ?)`,
		d.ID, d.ProjectID, d.Title, d.Body, d.CreatedBy, d.CreatedAt, d.UpdatedAt)
	if err != nil {
		return nil, err
	}
	return &d, nil
}

func (s *documentStore) update(ctx context.Context, projectID, docID string, title, body *string, now string) (*Document, *Document, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, nil, err
	}
	defer tx.Rollback()

	before, err := scanDocument(tx.QueryRowContext(ctx,
		`SELECT `+docColumns+` FROM documents WHERE project_id = ? AND id = ?`, projectID, docID))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil, nil
	}
	if err != nil {
		return nil, nil, err
	}

	nextTitle, nextBody := before.Title, before.Body
	if title != nil {
		nextTitle = *title
	}
	if body != nil {
		nextBody = *body
	}
	after, err := scanDocument(tx.QueryRowContext(ctx,
		`UPDATE documents SET title = ?, body = ?, updated_at = ? WHERE project_id = ? AND id = ? RETURNING `+docColumns,
		nextTitle, nextBody, now, projectID, docID))
	if err != nil {
		return nil, nil, err
	}
	return before, after, tx.Commit()
}

func (s *documentStore) delete(ctx context.Context, projectID, docID string) (bool, error) {
	res, err := s.db.ExecContext(ctx, `DELETE FROM documents WHERE project_id = ? AND id = ?`, projectID, docID)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n > 0, err
}

func listProjectDocumentIDs(ctx context.Context, tx *sql.Tx, projectID string) ([]string, error) {
	rows, err := tx.QueryContext(ctx, `SELECT id FROM documents WHERE project_id = ?`, projectID)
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

func deleteProjectDocuments(ctx context.Context, tx *sql.Tx, projectID string) error {
	_, err := tx.ExecContext(ctx, `DELETE FROM documents WHERE project_id = ?`, projectID)
	return err
}

// HTTP handlers.

type documentHandler struct {
	store *documentStore
	topaz *topazClient
}

func newDocumentHandler(store *documentStore, topaz *topazClient) *documentHandler {
	return &documentHandler{store: store, topaz: topaz}
}

// documentResourceID matches the resource.id template in services/api.yml: "{project.id}:{doc_id}".
func documentResourceID(projectID, docID string) string {
	return projectID + ":" + docID
}

func (h *documentHandler) list(c fiber.Ctx) error {
	p, err := readPage(c)
	if err != nil {
		return err
	}
	projectID := c.Params("project_id")
	memberID := strings.TrimSpace(c.Get("X-Plat5-Member-Id"))
	if memberID == "" {
		return errInvalidRequest()
	}

	allowed := make([]Document, 0, p.limit+1)
	scan := page{
		limit:         max(p.limit, defaultPageLimit),
		startingAfter: p.startingAfter,
	}
	if scan.limit > maxPageLimit {
		scan.limit = maxPageLimit
	}

	for len(allowed) <= p.limit {
		batch, pageMore, err := h.store.list(c.Context(), projectID, scan)
		if err != nil {
			return errDB(err)
		}
		if len(batch) == 0 {
			break
		}
		resIDs := make([]string, len(batch))
		for i, d := range batch {
			resIDs[i] = documentResourceID(projectID, d.ID)
		}
		decisions, err := h.topaz.EvaluateBatch(c.Context(), memberID, "docs_read", "document", resIDs)
		if err != nil {
			return errUnavailable(err)
		}
		for i, d := range batch {
			if decisions[i] {
				allowed = append(allowed, d)
				if len(allowed) > p.limit {
					break
				}
			}
		}
		if !pageMore {
			break
		}
		scan.startingAfter = batch[len(batch)-1].ID
	}

	docs, hasMore := trimPage(allowed, p)
	return c.JSON(fiber.Map{
		"documents": docs,
		"has_more":  hasMore,
	})
}

func (h *documentHandler) create(c fiber.Ctx) error {
	var req struct {
		Title *string `json:"title"`
		Body  *string `json:"body"`
	}
	if err := decodeJSON(c, &req); err != nil {
		return err
	}
	var bad fieldErrors
	title := ""
	if req.Title == nil || strings.TrimSpace(*req.Title) == "" {
		bad.add("title", "Title is required.")
	} else {
		title = strings.TrimSpace(*req.Title)
		if utf8.RuneCountInString(title) > maxDocTitleLen {
			bad.add("title", "Title is too long.")
		}
	}
	body := ""
	if req.Body != nil {
		body = *req.Body
		if utf8.RuneCountInString(body) > maxDocBodyLen {
			bad.add("body", "Body is too long.")
		}
	}
	if err := bad.err(); err != nil {
		return err
	}

	projectID := c.Params("project_id")
	memberID := strings.TrimSpace(c.Get("X-Plat5-Member-Id"))
	if memberID == "" {
		return errInvalidRequest()
	}
	now := timestamp(time.Now())
	doc := Document{
		ID:        newID(),
		ProjectID: projectID,
		Title:     title,
		Body:      body,
		CreatedBy: memberID,
		CreatedAt: now,
		UpdatedAt: now,
	}

	// Write the Topaz ownership tuple so the creator can immediately read,
	// edit, share, and delete this document through the gateway.
	resID := documentResourceID(projectID, doc.ID)
	if err := h.topaz.SetObject(c.Context(), "member", memberID); err != nil {
		return errUnavailable(err)
	}
	if err := h.topaz.SetObject(c.Context(), "document", resID); err != nil {
		return errUnavailable(err)
	}
	if err := h.topaz.SetRelation(c.Context(), topazRelation{
		ObjectType:  "document",
		ObjectID:    resID,
		Relation:    "owner",
		SubjectType: "member",
		SubjectID:   memberID,
	}); err != nil {
		return errUnavailable(err)
	}

	created, err := h.store.create(c.Context(), doc)
	if err != nil {
		_ = h.topaz.DeleteObject(c.Context(), "document", resID)
		return errDB(err)
	}
	setAuditCreated(c, created.ID)
	setAuditDetails(c, auditDetails{"title": created.Title})
	return c.Status(fiber.StatusCreated).JSON(created)
}

func (h *documentHandler) get(c fiber.Ctx) error {
	doc, err := h.store.get(c.Context(), c.Params("project_id"), c.Params("doc_id"))
	if err != nil {
		return errDB(err)
	}
	if doc == nil {
		return errNotFound("document", c.Params("doc_id"))
	}
	return c.JSON(doc)
}

func (h *documentHandler) update(c fiber.Ctx) error {
	var req struct {
		Title optional[string] `json:"title"`
		Body  optional[string] `json:"body"`
	}
	if err := decodeJSON(c, &req); err != nil {
		return err
	}
	var bad fieldErrors
	var title, body *string
	if req.Title.Set {
		if req.Title.Invalid || req.Title.Value == nil || strings.TrimSpace(*req.Title.Value) == "" {
			bad.add("title", "Title cannot be empty.")
		} else {
			t := strings.TrimSpace(*req.Title.Value)
			if utf8.RuneCountInString(t) > maxDocTitleLen {
				bad.add("title", "Title is too long.")
			} else {
				title = &t
			}
		}
	}
	if req.Body.Set {
		if req.Body.Invalid || req.Body.Value == nil {
			bad.add("body", "Body must be a string.")
		} else if utf8.RuneCountInString(*req.Body.Value) > maxDocBodyLen {
			bad.add("body", "Body is too long.")
		} else {
			body = req.Body.Value
		}
	}
	if err := bad.err(); err != nil {
		return err
	}

	before, after, err := h.store.update(c.Context(), c.Params("project_id"), c.Params("doc_id"), title, body, timestamp(time.Now()))
	if err != nil {
		return errDB(err)
	}
	if before == nil {
		return errNotFound("document", c.Params("doc_id"))
	}
	changes := auditDetails{}
	changes.changed("title", before.Title, after.Title)
	changes.changed("body", before.Body, after.Body)
	setAuditDetails(c, changes)
	return c.JSON(after)
}

func (h *documentHandler) delete(c fiber.Ctx) error {
	projectID, docID := c.Params("project_id"), c.Params("doc_id")
	deleted, err := h.store.delete(c.Context(), projectID, docID)
	if err != nil {
		return errDB(err)
	}
	if !deleted {
		return errNotFound("document", docID)
	}
	if err := h.topaz.DeleteObject(c.Context(), "document", documentResourceID(projectID, docID)); err != nil {
		return errUnavailable(err)
	}
	return c.SendStatus(fiber.StatusNoContent)
}

func (h *documentHandler) listShares(c fiber.Ctx) error {
	projectID, docID := c.Params("project_id"), c.Params("doc_id")
	doc, err := h.store.get(c.Context(), projectID, docID)
	if err != nil {
		return errDB(err)
	}
	if doc == nil {
		return errNotFound("document", docID)
	}
	rels, err := h.topaz.ListRelations(c.Context(), "document", documentResourceID(projectID, docID))
	if err != nil {
		return errUnavailable(err)
	}
	shares := make([]Share, 0, len(rels))
	for _, r := range rels {
		if r.SubjectType == "member" {
			shares = append(shares, Share{MemberID: r.SubjectID, Relation: r.Relation})
		}
	}
	return c.JSON(fiber.Map{"shares": shares})
}

// documentRoles summarizes document-level membership from Topaz relations.
type documentRoles struct {
	owners  map[string]bool
	editors map[string]bool
}

func summarizeDocumentRoles(rels []topazRelation) documentRoles {
	r := documentRoles{
		owners:  map[string]bool{},
		editors: map[string]bool{},
	}
	for _, rel := range rels {
		if rel.SubjectType != "member" {
			continue
		}
		switch rel.Relation {
		case "owner":
			r.owners[rel.SubjectID] = true
		case "editor":
			r.editors[rel.SubjectID] = true
		}
	}
	return r
}

func (h *documentHandler) createShare(c fiber.Ctx) error {
	projectID, docID := c.Params("project_id"), c.Params("doc_id")
	callerID := strings.TrimSpace(c.Get("X-Plat5-Member-Id"))
	if callerID == "" {
		return errInvalidRequest()
	}
	doc, err := h.store.get(c.Context(), projectID, docID)
	if err != nil {
		return errDB(err)
	}
	if doc == nil {
		return errNotFound("document", docID)
	}

	var req struct {
		MemberID *string `json:"member_id"`
		Relation *string `json:"relation"`
	}
	if err := decodeJSON(c, &req); err != nil {
		return err
	}
	var bad fieldErrors
	memberID := ""
	if req.MemberID == nil || strings.TrimSpace(*req.MemberID) == "" {
		bad.add("member_id", "Member ID is required.")
	} else if !isID(strings.TrimSpace(*req.MemberID)) {
		bad.add("member_id", "Member ID must be a valid ULID.")
	} else {
		memberID = strings.TrimSpace(*req.MemberID)
	}
	relation := ""
	if req.Relation == nil || !shareRelations[*req.Relation] {
		bad.add("relation", "Relation must be viewer, editor, or owner.")
	} else {
		relation = *req.Relation
	}
	if err := bad.err(); err != nil {
		return err
	}

	resID := documentResourceID(projectID, docID)
	rels, err := h.topaz.ListRelations(c.Context(), "document", resID)
	if err != nil {
		return errUnavailable(err)
	}
	roles := summarizeDocumentRoles(rels)
	callerIsOwner := roles.owners[callerID]
	callerIsEditor := roles.editors[callerID]
	if !callerIsOwner && !callerIsEditor {
		return errForbidden("You do not have permission to manage shares on this document.")
	}
	// Prevent privilege escalation: only an existing owner may grant owner access
	// or modify an existing owner's share.
	if !callerIsOwner && (relation == "owner" || roles.owners[memberID]) {
		return errForbidden("Only document owners can grant or modify owner access.")
	}

	// Verify target member belongs to this project/organization before sharing.
	decisions, err := h.topaz.EvaluateBatch(c.Context(), memberID, "project_read", "project", []string{projectID})
	if err != nil {
		return errUnavailable(err)
	}
	if len(decisions) == 0 || !decisions[0] {
		return errInvalid("member_id", "Target member does not have access to this project.")
	}

	if err := h.topaz.SetObject(c.Context(), "member", memberID); err != nil {
		return errUnavailable(err)
	}
	if err := h.topaz.SetRelation(c.Context(), topazRelation{
		ObjectType:  "document",
		ObjectID:    resID,
		Relation:    relation,
		SubjectType: "member",
		SubjectID:   memberID,
	}); err != nil {
		return errUnavailable(err)
	}
	setAuditDetails(c, auditDetails{"member_id": memberID, "relation": relation})
	return c.Status(fiber.StatusCreated).JSON(Share{MemberID: memberID, Relation: relation})
}

func (h *documentHandler) deleteShare(c fiber.Ctx) error {
	projectID, docID, memberID := c.Params("project_id"), c.Params("doc_id"), c.Params("member_id")
	callerID := strings.TrimSpace(c.Get("X-Plat5-Member-Id"))
	if callerID == "" {
		return errInvalidRequest()
	}
	doc, err := h.store.get(c.Context(), projectID, docID)
	if err != nil {
		return errDB(err)
	}
	if doc == nil {
		return errNotFound("document", docID)
	}
	relation := c.Query("relation")
	if relation != "" && !shareRelations[relation] {
		return errInvalid("relation", "Relation must be viewer, editor, or owner.")
	}

	resID := documentResourceID(projectID, docID)
	rels, err := h.topaz.ListRelations(c.Context(), "document", resID)
	if err != nil {
		return errUnavailable(err)
	}
	roles := summarizeDocumentRoles(rels)
	callerIsOwner := roles.owners[callerID]
	callerIsEditor := roles.editors[callerID]
	if !callerIsOwner && !callerIsEditor {
		return errForbidden("You do not have permission to manage shares on this document.")
	}

	targetIsOwner := roles.owners[memberID]
	var targets []string
	if relation != "" {
		if relation == "owner" && !callerIsOwner {
			return errForbidden("Only document owners can revoke owner access.")
		}
		targets = []string{relation}
	} else {
		if targetIsOwner && !callerIsOwner {
			return errForbidden("Only document owners can revoke owner access.")
		}
		if callerIsOwner {
			targets = []string{"viewer", "editor", "owner"}
		} else {
			targets = []string{"viewer", "editor"}
		}
	}

	if targetIsOwner && slices.Contains(targets, "owner") && len(roles.owners) <= 1 {
		return errConflict("LAST_OWNER", "Cannot remove the last owner of a document.")
	}

	for _, rel := range targets {
		if err := h.topaz.DeleteRelation(c.Context(), topazRelation{
			ObjectType:  "document",
			ObjectID:    resID,
			Relation:    rel,
			SubjectType: "member",
			SubjectID:   memberID,
		}); err != nil {
			return errUnavailable(err)
		}
	}
	return c.SendStatus(fiber.StatusNoContent)
}
