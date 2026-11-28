import Fastify from "fastify";

const serviceName = process.env.SERVICE_NAME ?? "service";
const routePrefix = `/${(process.env.ROUTE_PREFIX ?? serviceName).replace(/^\/+|\/+$/g, "")}`;
const port = Number(process.env.PORT ?? 3000);
const internalPort = Number(process.env.INTERNAL_PORT ?? 3001);

const app = Fastify({ logger: true });
app.get<{ Params: { organization_id: string } }>(
  `/orgs/:organization_id${routePrefix}`,
  async (req) => ({
    service: serviceName,
    organization_id: req.params.organization_id,
    member_id: req.headers["x-plat5-member-id"] ?? "",
  }),
);

const internal = Fastify({ logger: false });
internal.get("/health/ready", async () => "ok\n");

await Promise.all([
  app.listen({ host: "0.0.0.0", port }),
  internal.listen({ host: "0.0.0.0", port: internalPort }),
]);
