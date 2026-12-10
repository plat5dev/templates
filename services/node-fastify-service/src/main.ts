import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import Fastify from "fastify";
import {
  MAX_BODY_BYTES,
  createSignatureVerifierFromEnv,
  errInvalidRequest,
  errNotFound,
  errValidation,
  errorEnvelope,
  extractPlat5Context,
  plat5ErrorHandler,
  registerSignatureHook,
  setAuditCreated,
  setAuditDetails,
  type SignatureVerifier,
} from "./plat5.ts";

const MAX_NAME_LEN = 200;

export interface AppOptions {
  serviceName?: string;
  routePrefix?: string;
  verifier?: SignatureVerifier | null;
  logger?: boolean;
}

export function createApps(opts: AppOptions = {}) {
  const serviceName = opts.serviceName ?? process.env.SERVICE_NAME ?? "[[.ServiceName]]";
  const rawPrefix = opts.routePrefix ?? process.env.ROUTE_PREFIX ?? serviceName;
  const routePrefix = `/${rawPrefix.replace(/^\/+|\/+$/g, "")}`;

  const app = Fastify({ logger: opts.logger ?? true, bodyLimit: MAX_BODY_BYTES });
  app.setErrorHandler(plat5ErrorHandler);
  app.setNotFoundHandler((req, reply) => {
    const reqId = typeof req.headers["x-request-id"] === "string" ? req.headers["x-request-id"] : "";
    reply.code(404).send(errorEnvelope(errNotFound(), reqId));
  });
  registerSignatureHook(app, opts.verifier ?? null);

[[if .RootKind.Name]]  const base = `/[[.RootKind.Collection]]/:node_id${routePrefix}`;

  app.get<{ Params: { node_id: string } }>(base, async (req) => {
    const p5 = extractPlat5Context(req);
    return {
      service: serviceName,
      "[[.RootKind.Name]]_id": req.params.node_id,
      member_id: p5.memberId,
      operator_id: p5.operatorId,
      request_id: p5.requestId,
    };
  });
[[else]]  const base = `/users/:node_id${routePrefix}`;

  app.get<{ Params: { node_id: string } }>(base, async (req) => {
    const p5 = extractPlat5Context(req);
    return {
      service: serviceName,
      user_id: req.params.node_id,
      operator_id: p5.operatorId,
      request_id: p5.requestId,
    };
  });
[[end]]

  app.post<{ Params: { node_id: string }; Body: unknown }>(`${base}/items`, async (req, reply) => {
    const body = req.body;
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw errInvalidRequest("Body must be a JSON object.");
    }
    const record = body as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      if (key !== "name") {
        throw errValidation(key, `${key} is not a supported field.`);
      }
    }
    if (typeof record.name !== "string" || record.name.trim() === "") {
      throw errValidation("name", "Name is required.");
    }
    const name = record.name.trim();
    if ([...name].length > MAX_NAME_LEN) {
      throw errValidation("name", "Name is too long.");
    }

    const p5 = extractPlat5Context(req);
    const id = randomUUID();
    setAuditCreated(reply, id);
    setAuditDetails(reply, { item_id: id, name });
    return reply.code(201).send({
      id,
      name,
[[if .RootKind.Name]]      "[[.RootKind.Name]]_id": req.params.node_id,
      created_by: p5.memberId,
[[else]]      user_id: req.params.node_id,
      created_by: p5.userId,
[[end]]    });
  });

  const internal = Fastify({ logger: false });
  internal.get("/health/live", async () => ({ status: "healthy" }));
  internal.get("/health/ready", async () => ({ status: "healthy" }));

  return { app, internal };
}

async function main() {
  const verifier = createSignatureVerifierFromEnv(process.env);
  const port = Number(process.env.PORT ?? 3000);
  const internalPort = Number(process.env.INTERNAL_PORT ?? 3001);
  const { app, internal } = createApps({ verifier });

  const shutdown = async () => {
    await Promise.allSettled([app.close(), internal.close()]);
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  await Promise.all([
    app.listen({ host: "0.0.0.0", port }),
    internal.listen({ host: "0.0.0.0", port: internalPort }),
  ]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
