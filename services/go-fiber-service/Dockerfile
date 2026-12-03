FROM golang:1.25-bookworm AS local
WORKDIR /app
RUN go install github.com/air-verse/air@v1.62.0
COPY go.mod go.sum ./
RUN go mod download
COPY . .
ENV PORT=3000 INTERNAL_PORT=3001
CMD ["air", "-c", ".air.toml"]

FROM golang:1.25-bookworm AS builder
WORKDIR /app
COPY go.mod go.sum ./
RUN --mount=type=cache,target=/go/pkg/mod go mod download
COPY . .
RUN --mount=type=cache,target=/go/pkg/mod CGO_ENABLED=0 GOOS=linux go build -o server ./

FROM debian:bookworm-slim AS prod
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd -r app && useradd -r -g app app
COPY --from=builder /app/server ./server
USER app
ENV PORT=3000 INTERNAL_PORT=3001
EXPOSE 3000
CMD ["./server"]
