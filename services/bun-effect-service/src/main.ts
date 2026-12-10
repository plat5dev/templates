import { randomUUID } from "node:crypto";
import { Effect } from "effect";
import {
  MAX_BODY_BYTES,
  buildAuditHeaders,
  createSignatureVerifierFromEnv,
  errInternal,
  errInvalidRequest,
  errNotFound,
  errPayloadTooLarge,
  errUnauthorized,
  errValidation,
  errorResponse,
  extractPlat5Context,
  precheckRequest,
  verifyRequestEffect,
  Plat5Error,
  type SignatureVerifier,
} from "./plat5.ts";

const MAX_NAME_LEN = 200;

export interface ServiceConfig {
  serviceName: string;
  routePrefix: string;
  verifier: SignatureVerifier | null;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function readBoundedBody(req: Request): Effect.Effect<Buffer, Plat5Error> {
  // Check req.body directly rather than skipping GET/HEAD so any non-empty body
  // sent on GET/HEAD still gets hashed and checked against Content-Digest, while
  // bodyless Fetch Requests (req.body === null) resolve immediately.
  if (!req.body) {
    return Effect.succeed(Buffer.alloc(0));
  }
  return Effect.tryPromise({
    try: async () => {
      const reader = req.body!.getReader();
      const chunks: Buffer[] = [];
      let total = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || value.byteLength === 0) continue;
          total += value.byteLength;
          if (total > MAX_BODY_BYTES) {
            await reader.cancel().catch(() => {});
            throw errPayloadTooLarge();
          }
          chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
        }
      } finally {
        reader.releaseLock();
      }
      return chunks.length === 0 ? Buffer.alloc(0) : Buffer.concat(chunks, total);
    },
    catch: (err) => (err instanceof Plat5Error ? err : errInvalidRequest("Unable to read request body.")),
  });
}

function decodeCreateItem(req: Request, rawBody: Buffer): Effect.Effect<{ name: string }, Plat5Error> {
  return Effect.gen(function* () {
    const contentType = (req.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase();
    if (contentType !== "application/json") {
      return yield* Effect.fail(errInvalidRequest("Content-Type must be application/json."));
    }
    if (rawBody.length === 0) {
      return yield* Effect.fail(errInvalidRequest("Malformed JSON body."));
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody.toString("utf8"));
    } catch {
      return yield* Effect.fail(errInvalidRequest("Malformed JSON body."));
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return yield* Effect.fail(errInvalidRequest("Body must be a JSON object."));
    }
    const record = parsed as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      if (key !== "name") {
        return yield* Effect.fail(errValidation(key, `${key} is not a supported field.`));
      }
    }
    if (typeof record.name !== "string" || record.name.trim() === "") {
      return yield* Effect.fail(errValidation("name", "Name is required."));
    }
    const name = record.name.trim();
    if ([...name].length > MAX_NAME_LEN) {
      return yield* Effect.fail(errValidation("name", "Name is too long."));
    }
    return { name };
  });
}

export function createPublicHandler(cfg: ServiceConfig): (req: Request) => Promise<Response> {
  const prefix = `/${cfg.routePrefix.replace(/^\/+|\/+$/g, "")}`;
  const escaped = escapeRegex(prefix);
[[if .RootKind.Name]]  const rootPattern = new RegExp(`^/[[.RootKind.Collection]]/([^/]+)${escaped}$`);
  const itemsPattern = new RegExp(`^/[[.RootKind.Collection]]/([^/]+)${escaped}/items$`);
[[else]]  const rootPattern = new RegExp(`^/users/([^/]+)${escaped}$`);
  const itemsPattern = new RegExp(`^/users/([^/]+)${escaped}/items$`);
[[end]]

  const handleRequest = (req: Request): Effect.Effect<Response, Plat5Error> =>
    Effect.gen(function* () {
      const decision = precheckRequest(req, cfg.verifier);
      if (decision === "reject") {
        return yield* Effect.fail(errUnauthorized());
      }
      const rawBody = yield* readBoundedBody(req);
      if (decision === "verify") {
        yield* verifyRequestEffect(req, rawBody, cfg.verifier);
      }

      const url = new URL(req.url);
      const p5 = extractPlat5Context(req);

      const rootMatch = req.method === "GET" ? url.pathname.match(rootPattern) : null;
      if (rootMatch) {
[[if .RootKind.Name]]        return Response.json({
          service: cfg.serviceName,
          "[[.RootKind.Name]]_id": rootMatch[1],
          member_id: p5.memberId,
          operator_id: p5.operatorId,
          request_id: p5.requestId,
        });
[[else]]        return Response.json({
          service: cfg.serviceName,
          user_id: rootMatch[1],
          operator_id: p5.operatorId,
          request_id: p5.requestId,
        });
[[end]]      }

      const itemsMatch = req.method === "POST" ? url.pathname.match(itemsPattern) : null;
      if (itemsMatch) {
        const input = yield* decodeCreateItem(req, rawBody);
        const id = randomUUID();
        return Response.json(
          {
            id,
            name: input.name,
[[if .RootKind.Name]]            "[[.RootKind.Name]]_id": itemsMatch[1],
            created_by: p5.memberId,
[[else]]            user_id: itemsMatch[1],
            created_by: p5.userId,
[[end]]          },
          {
            status: 201,
            headers: buildAuditHeaders({
              createdId: id,
              details: { item_id: id, name: input.name },
            }),
          },
        );
      }

      return yield* Effect.fail(errNotFound());
    });

  return (req: Request) => {
    const reqId = (req.headers.get("x-request-id") ?? "").trim();
    const safeEffect = handleRequest(req).pipe(
      Effect.catch((err) => Effect.succeed(errorResponse(err, reqId))),
      Effect.catchDefect(() => Effect.succeed(errorResponse(errInternal(), reqId))),
    );
    return Effect.runPromise(safeEffect);
  };
}

export function createInternalHandler(): (req: Request) => Response {
  return (req: Request) => {
    const { pathname } = new URL(req.url);
    if (req.method === "GET" && (pathname === "/health/live" || pathname === "/health/ready")) {
      return Response.json({ status: "healthy" }, { status: 200 });
    }
    return new Response("not found\n", { status: 404 });
  };
}

const program = Effect.scoped(
  Effect.gen(function* () {
    const serviceName = process.env.SERVICE_NAME ?? "[[.ServiceName]]";
    const routePrefix = process.env.ROUTE_PREFIX ?? `/${serviceName}`;
    const port = Number(process.env.PORT ?? 3000);
    const internalPort = Number(process.env.INTERNAL_PORT ?? 3001);
    const verifier = yield* Effect.try(() => createSignatureVerifierFromEnv(process.env));

    yield* Effect.acquireRelease(
      Effect.sync(() =>
        Bun.serve({
          port,
          fetch: createPublicHandler({ serviceName, routePrefix, verifier }),
        }),
      ),
      (srv) => Effect.sync(() => srv.stop(true)),
    );

    yield* Effect.acquireRelease(
      Effect.sync(() =>
        Bun.serve({
          port: internalPort,
          fetch: createInternalHandler(),
        }),
      ),
      (srv) => Effect.sync(() => srv.stop(true)),
    );

    console.log(JSON.stringify({ msg: "service started", service: serviceName, port, internalPort }));

    yield* Effect.callback<void>((resume) => {
      const stop = () => resume(Effect.void);
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
    });
  }),
);

if (import.meta.main) {
  await Effect.runPromise(program);
}
