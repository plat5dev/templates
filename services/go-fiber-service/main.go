package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/gofiber/fiber/v3"
	"github.com/gofiber/fiber/v3/middleware/recover"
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

	serviceName := env("SERVICE_NAME", "[[.ServiceName]]")
	routePrefix := "/" + strings.Trim(env("ROUTE_PREFIX", "/"+serviceName), "/")
	port := env("PORT", "3000")
	internalPort := env("INTERNAL_PORT", "3001")

	app := fiber.New()
	app.Use(recover.New())
	app.Get("/[[.RootKind.Collection]]/:[[.RootKind.Name]]_id"+routePrefix, func(c fiber.Ctx) error {
		return c.JSON(fiber.Map{
			"service":            serviceName,
			"[[.RootKind.Name]]_id": c.Params("[[.RootKind.Name]]_id"),
			"member_id":          c.Get("X-Plat5-Member-Id"),
		})
	})

	mux := http.NewServeMux()
	mux.HandleFunc("/health/ready", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok\n"))
	})
	internalSrv := &http.Server{
		Addr:              ":" + internalPort,
		Handler:           mux,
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

func env(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}
