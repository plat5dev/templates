// Reference Plat5 + Topaz API: wrapped org/project creation, record-level documents, and user profiles.
package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/gofiber/fiber/v3"
	"github.com/gofiber/fiber/v3/middleware/recover"
	"github.com/prometheus/client_golang/prometheus/promhttp"
)

const maxBodyBytes = 1 << 20 // 1 MiB

// version is set at build time with -ldflags "-X main.version=$VERSION".
var version = "dev"

func main() {
	slog.SetDefault(newLogger(os.Stdout))
	if err := run(); err != nil {
		slog.Error("api stopped", "error_message", err.Error())
		os.Exit(1)
	}
}

func run() error {
	identityURL := env("IDENTITY_URL", "http://identity:3000")
	identityInternalURL := os.Getenv("IDENTITY_INTERNAL_URL")
	topazURL := env("TOPAZ_DIRECTORY_URL", "http://topaz:9393")
	topazAPIKey := os.Getenv("TOPAZ_API_KEY")
	manifestPath := os.Getenv("TOPAZ_MANIFEST_PATH")

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	shutdownTelemetry, err := setupTelemetry(ctx, version)
	if err != nil {
		return err
	}
	defer func() {
		sctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := shutdownTelemetry(sctx); err != nil {
			slog.Error("telemetry shutdown failed", "error_message", err.Error())
		}
	}()

	sqlDB, err := openDB(ctx, env("DATABASE_PATH", "./data/app.db"))
	if err != nil {
		return err
	}
	defer sqlDB.Close()

	topaz := newTopazClient(topazURL, topazAPIKey)
	if manifestPath != "" {
		if err := syncManifestWithRetry(ctx, topaz, manifestPath); err != nil {
			return fmt.Errorf("sync topaz manifest: %w", err)
		}
	}

	verifier, err := newSignatureVerifierFromEnv(os.Getenv)
	if err != nil {
		return err
	}

	app := newApp(
		newNodeWrapperHandler(identityURL, topaz),
		newDocumentHandler(newDocumentStore(sqlDB), topaz),
		newProfileHandler(newProfileStore(sqlDB)),
		verifier,
	)

	port, internalPort := env("PORT", "3000"), env("INTERNAL_PORT", "3001")
	internalSrv := &http.Server{
		Addr:              ":" + internalPort,
		Handler:           newInternalHandler(sqlDB),
		ReadHeaderTimeout: 5 * time.Second,
	}

	following := make(chan struct{})
	if identityInternalURL != "" {
		go func() {
			defer close(following)
			newLifecycleConsumer(identityInternalURL, sqlDB, topaz).run(ctx)
		}()
	} else {
		close(following)
		slog.Warn("IDENTITY_INTERNAL_URL is unset: lifecycle log disabled")
	}

	slog.Info("starting api server", "port", port, "internal_port", internalPort)

	errs := make(chan error, 2)
	go func() {
		if err := internalSrv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errs <- fmt.Errorf("internal server: %w", err)
			return
		}
		errs <- nil
	}()
	go func() {
		errs <- app.Listen(":"+port, fiber.ListenConfig{
			GracefulContext:       ctx,
			DisableStartupMessage: true,
		})
	}()

	internalShutdown := make(chan error, 1)
	go func() {
		<-ctx.Done()
		sctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		internalShutdown <- internalSrv.Shutdown(sctx)
	}()

	err = <-errs
	stop()
	err = errors.Join(err, <-errs, <-internalShutdown)
	<-following
	return err
}

func newApp(nodes *nodeWrapperHandler, docs *documentHandler, profiles *profileHandler, verifier *signatureVerifier) *fiber.App {
	app := fiber.New(fiber.Config{
		ErrorHandler: errorHandler,
		BodyLimit:    maxBodyBytes,
	})
	app.Use(telemetryMiddleware()...)
	app.Use(recover.New())
	app.Use(verifier.middleware())

	// Wrapped identity routes (synchronous Topaz relation bootstrap).
	app.Post("/orgs", nodes.createOrg)
	app.Post("/orgs/:org_id/projects", nodes.createProject)

	// User profile.
	app.Get("/users/:user_id/profile", profiles.get)
	app.Put("/users/:user_id/profile", profiles.put)

	// Record-level documents and sharing.
	app.Get("/projects/:project_id/documents", docs.list)
	app.Post("/projects/:project_id/documents", docs.create)
	app.Get("/projects/:project_id/documents/:doc_id", docs.get)
	app.Patch("/projects/:project_id/documents/:doc_id", docs.update)
	app.Delete("/projects/:project_id/documents/:doc_id", docs.delete)
	app.Get("/projects/:project_id/documents/:doc_id/shares", docs.listShares)
	app.Post("/projects/:project_id/documents/:doc_id/shares", docs.createShare)
	app.Delete("/projects/:project_id/documents/:doc_id/shares/:member_id", docs.deleteShare)
	return app
}

func newInternalHandler(sqlDB *sql.DB) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health/live", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"status": "healthy"})
	})
	mux.HandleFunc("GET /health/ready", func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		if err := sqlDB.PingContext(ctx); err != nil {
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"status": "unhealthy"})
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"status": "healthy"})
	})
	mux.Handle("GET /metrics", promhttp.Handler())
	return mux
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func env(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}
