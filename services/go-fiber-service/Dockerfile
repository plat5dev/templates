FROM golang:1.27-trixie AS local
WORKDIR /app
RUN go install github.com/air-verse/air@v1.67.4
COPY . .
RUN go mod tidy
ENV PORT=3000 INTERNAL_PORT=3001
CMD ["air", "-c", ".air.toml"]

FROM golang:1.27-trixie AS builder
WORKDIR /app
COPY . .
RUN --mount=type=cache,target=/go/pkg/mod go mod tidy && CGO_ENABLED=0 GOOS=linux go build -o server ./

FROM debian:trixie-slim AS prod
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd -r app && useradd -r -g app app
COPY --from=builder /app/server ./server
USER app
ENV PORT=3000 INTERNAL_PORT=3001
EXPOSE 3000
CMD ["./server"]
