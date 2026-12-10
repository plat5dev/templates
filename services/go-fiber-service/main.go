package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"
	"unicode/utf8"

	"github.com/gofiber/fiber/v3"
	"github.com/gofiber/fiber/v3/middleware/recover"
)

const (
	maxBodyBytes = 1 << 20
	maxNameLen   = 200
)

func main() {
	slog.SetDefault(slog.New(slog.NewJSONHandler(os.Stdout, nil)))
	if err := run(); err != nil {
		slog.Error("service stopped", "error", err)
		os.Exit(1)
	}
}

func run() error {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	verifier, err := newSignatureVerifierFromEnv(os.Getenv)
	if err != nil {
		return err
	}

	serviceName := env("SERVICE_NAME", "[[.ServiceName]]")
	routePrefix := "/" + strings.Trim(env("ROUTE_PREFIX", "/"+serviceName), "/")
	port := env("PORT", "3000")
	internalPort := env("INTERNAL_PORT", "3001")

	app := newApp(serviceName, routePrefix, verifier)
	internalSrv := &http.Server{
		Addr:              ":" + internalPort,
		Handler:           newInternalHandler(),
		ReadHeaderTimeout: 5 * time.Second,
	}

	errs := make(chan error, 2)
	go func() {
		if err := internalSrv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errs <- err
			return
		}
		errs <- nil
	}()
	go func() {
		errs <- app.Listen(":"+port, fiber.ListenConfig{DisableStartupMessage: true})
	}()

	select {
	case <-ctx.Done():
	case err := <-errs:
		stop()
		return err
	}
	shutCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	return errors.Join(app.ShutdownWithContext(shutCtx), internalSrv.Shutdown(shutCtx))
}

func newApp(serviceName, routePrefix string, verifier *signatureVerifier) *fiber.App {
	app := fiber.New(fiber.Config{
		ErrorHandler: plat5ErrorHandler,
		BodyLimit:    maxBodyBytes,
	})
	app.Use(recover.New())
	app.Use(verifier.middleware())

[[if .RootKind.Name]]	base := "/[[.RootKind.Collection]]/:[[.RootKind.Name]]_id" + routePrefix
	app.Get(base, func(c fiber.Ctx) error {
		p5 := extractPlat5Context(c)
		return c.JSON(fiber.Map{
			"service":               serviceName,
			"[[.RootKind.Name]]_id": c.Params("[[.RootKind.Name]]_id"),
			"member_id":             p5.MemberID,
			"operator_id":           p5.OperatorID,
			"request_id":            p5.RequestID,
		})
	})

	app.Post(base+"/items", func(c fiber.Ctx) error {
		mediaType, _, _ := strings.Cut(c.Get(fiber.HeaderContentType), ";")
		if !strings.EqualFold(strings.TrimSpace(mediaType), fiber.MIMEApplicationJSON) {
			return errInvalidRequest("Content-Type must be application/json.")
		}
		var req struct {
			Name *string `json:"name"`
		}
		dec := json.NewDecoder(bytes.NewReader(c.Body()))
		dec.DisallowUnknownFields()
		if err := dec.Decode(&req); err != nil {
			return errInvalidRequest("Malformed JSON body.")
		}
		if err := dec.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
			return errInvalidRequest("Malformed JSON body.")
		}
		if req.Name == nil || strings.TrimSpace(*req.Name) == "" {
			return errValidation("name", "Name is required.")
		}
		name := strings.TrimSpace(*req.Name)
		if utf8.RuneCountInString(name) > maxNameLen {
			return errValidation("name", "Name is too long.")
		}

		p5 := extractPlat5Context(c)
		id := newItemID()
		setAuditCreated(c, id)
		setAuditDetails(c, map[string]any{"item_id": id, "name": name})
		return c.Status(fiber.StatusCreated).JSON(fiber.Map{
			"id":                    id,
			"name":                  name,
			"[[.RootKind.Name]]_id": c.Params("[[.RootKind.Name]]_id"),
			"created_by":            p5.MemberID,
		})
	})
[[else]]	base := "/users/:user_id" + routePrefix
	app.Get(base, func(c fiber.Ctx) error {
		p5 := extractPlat5Context(c)
		return c.JSON(fiber.Map{
			"service":     serviceName,
			"user_id":     c.Params("user_id"),
			"operator_id": p5.OperatorID,
			"request_id":  p5.RequestID,
		})
	})

	app.Post(base+"/items", func(c fiber.Ctx) error {
		mediaType, _, _ := strings.Cut(c.Get(fiber.HeaderContentType), ";")
		if !strings.EqualFold(strings.TrimSpace(mediaType), fiber.MIMEApplicationJSON) {
			return errInvalidRequest("Content-Type must be application/json.")
		}
		var req struct {
			Name *string `json:"name"`
		}
		dec := json.NewDecoder(bytes.NewReader(c.Body()))
		dec.DisallowUnknownFields()
		if err := dec.Decode(&req); err != nil {
			return errInvalidRequest("Malformed JSON body.")
		}
		if err := dec.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
			return errInvalidRequest("Malformed JSON body.")
		}
		if req.Name == nil || strings.TrimSpace(*req.Name) == "" {
			return errValidation("name", "Name is required.")
		}
		name := strings.TrimSpace(*req.Name)
		if utf8.RuneCountInString(name) > maxNameLen {
			return errValidation("name", "Name is too long.")
		}

		p5 := extractPlat5Context(c)
		id := newItemID()
		setAuditCreated(c, id)
		setAuditDetails(c, map[string]any{"item_id": id, "name": name})
		return c.Status(fiber.StatusCreated).JSON(fiber.Map{
			"id":         id,
			"name":       name,
			"user_id":    c.Params("user_id"),
			"created_by": p5.UserID,
		})
	})
[[end]]

	return app
}

func newInternalHandler() http.Handler {
	mux := http.NewServeMux()
	healthy := func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"status":"healthy"}` + "\n"))
	}
	mux.HandleFunc("GET /health/live", healthy)
	mux.HandleFunc("GET /health/ready", healthy)
	return mux
}

func newItemID() string {
	var b [12]byte
	_, _ = rand.Read(b[:])
	return hex.EncodeToString(b[:])
}

func env(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}
