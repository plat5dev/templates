import { Effect } from "effect";

const serviceName = process.env.SERVICE_NAME ?? "[[.ServiceName]]";
const routePrefix = `/${(process.env.ROUTE_PREFIX ?? serviceName).replace(/^\/+|\/+$/g, "")}`;
const port = Number(process.env.PORT ?? 3000);
const internalPort = Number(process.env.INTERNAL_PORT ?? 3001);

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const routePattern = new RegExp(`^/[[.RootKind.Collection]]/([^/]+)${escapeRegex(routePrefix)}$`);

const program = Effect.sync(() => {
  Bun.serve({
    port,
    fetch(req) {
      const url = new URL(req.url);
      const match = req.method === "GET" ? url.pathname.match(routePattern) : null;
      if (match) {
        return Response.json({
          service: serviceName,
          "[[.RootKind.Name]]_id": match[1],
          member_id: req.headers.get("X-Plat5-Member-Id") ?? "",
        });
      }
      return Response.json(
        {
          error: {
            type: "invalid_request_error",
            code: "NOT_FOUND",
            message: "Resource not found.",
            request_id: req.headers.get("X-Request-ID") ?? null,
            details: null,
          },
        },
        { status: 404 },
      );
    },
  });

  Bun.serve({
    port: internalPort,
    fetch(req) {
      if (new URL(req.url).pathname === "/health/ready") {
        return new Response("ok\n", { status: 200 });
      }
      return new Response("not found\n", { status: 404 });
    },
  });

  console.log(JSON.stringify({ msg: "service started", service: serviceName, port, internalPort }));
});

Effect.runSync(program);
