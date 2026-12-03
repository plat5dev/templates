import { createHash, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { describe, expect, it } from "bun:test";
import { createInternalHandler, createPublicHandler } from "./main.ts";
import {
  HEADER_AUDIT_CREATED,
  HEADER_AUDIT_DETAILS,
  createSignatureVerifierFromEnv,
} from "./plat5.ts";

const BASE_PATH = "/[[.RootKind.Collection]]/org-1/[[.ServiceName]]";

function rawEd25519PublicB64(pub: KeyObject): string {
  const der = pub.export({ format: "der", type: "spki" });
  return der.subarray(der.length - 32).toString("base64url");
}

function makeSignedRequest(opts: {
  privateKey: KeyObject;
  plane: "customer" | "operator";
  kid: string;
  ts: number;
  host: string;
  method: string;
  path: string;
  requestId?: string;
  body?: string;
  p5Headers?: Record<string, string>;
}): Request {
  const headers = new Headers({ host: opts.host });
  if (opts.requestId) headers.set("x-request-id", opts.requestId);
  let digest = "";
  if (opts.body !== undefined) {
    headers.set("content-type", "application/json");
    digest = `sha-256=:${createHash("sha256").update(Buffer.from(opts.body, "utf8")).digest("base64")}:`;
    headers.set("content-digest", digest);
  }
  const p5: Array<[string, string]> = [];
  for (const [k, v] of Object.entries(opts.p5Headers ?? {})) {
    headers.set(k, v);
    p5.push([k.toLowerCase(), v]);
  }
  p5.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
  const payload = [
    "v2",
    opts.plane,
    opts.kid,
    String(opts.ts),
    opts.host.toLowerCase(),
    opts.method.toUpperCase(),
    opts.path,
    opts.requestId ?? "",
    digest,
    ...p5.map(([k, v]) => `${k}:${v}`),
    "",
  ].join("\n");
  const sig = sign(null, Buffer.from(payload, "utf8"), opts.privateKey).toString("base64url");
  headers.set("x-plat5-signature", `v2,plane=${opts.plane},kid=${opts.kid},t=${opts.ts},sig=${sig}`);
  return new Request(`http://${opts.host}${opts.path}`, {
    method: opts.method,
    headers,
    body: opts.body,
  });
}

describe("[[.ServiceName]]", () => {
  it("serves /health/live and /health/ready", async () => {
    const internal = createInternalHandler();
    for (const path of ["/health/live", "/health/ready"]) {
      const res = internal(new Request(`http://127.0.0.1:3001${path}`));
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ status: "healthy" });
    }
  });

  it("extracts X-Plat5-* headers and sets audit headers on POST /items", async () => {
    const handler = createPublicHandler({
      serviceName: "[[.ServiceName]]",
      routePrefix: "/[[.ServiceName]]",
      verifier: null,
    });

    const getRes = await handler(
      new Request(`http://svc.internal:3000${BASE_PATH}`, {
        headers: {
          "X-Plat5-Member-Id": "mem-1",
          "X-Plat5-Operator-Id": "op-1",
          "X-Request-ID": "req-1",
        },
      }),
    );
    expect(getRes.status).toBe(200);
    expect(await getRes.json()).toEqual({
      service: "[[.ServiceName]]",
      "[[.RootKind.Name]]_id": "org-1",
      member_id: "mem-1",
      operator_id: "op-1",
      request_id: "req-1",
    });

    const badRes = await handler(
      new Request(`http://svc.internal:3000${BASE_PATH}/items`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-request-id": "req-bad" },
        body: JSON.stringify({ name: "  " }),
      }),
    );
    expect(badRes.status).toBe(422);
    const badBody = (await badRes.json()) as { error: { code: string } };
    expect(badBody.error.code).toBe("VALIDATION_ERROR");

    const postRes = await handler(
      new Request(`http://svc.internal:3000${BASE_PATH}/items`, {
        method: "POST",
        headers: { "content-type": "application/json", "X-Plat5-Member-Id": "mem-1" },
        body: JSON.stringify({ name: "Widget" }),
      }),
    );
    expect(postRes.status).toBe(201);
    const created = (await postRes.json()) as { id: string; name: string; created_by: string };
    expect(created.name).toBe("Widget");
    expect(created.created_by).toBe("mem-1");
    expect(postRes.headers.get(HEADER_AUDIT_CREATED)).toBe(created.id);
    expect(postRes.headers.get(HEADER_AUDIT_DETAILS)).toContain('"name":"Widget"');
  });

  it("verifies X-Plat5-Signature v2 with plane isolation and fails closed when required without keys", async () => {
    expect(() => createSignatureVerifierFromEnv({ REQUIRE_UPSTREAM_SIGNATURE: "true" })).toThrow(
      /REQUIRE_UPSTREAM_SIGNATURE=true/,
    );

    const cust = generateKeyPairSync("ed25519");
    const oper = generateKeyPairSync("ed25519");
    const now = 1700000000;
    const verifier = createSignatureVerifierFromEnv({
      UPSTREAM_SIGNING_PUBLIC_KEYS: `cust1=${rawEd25519PublicB64(cust.publicKey)}`,
      OPERATOR_SIGNING_PUBLIC_KEYS: `op1=${rawEd25519PublicB64(oper.publicKey)}`,
    });
    verifier.setNow(() => now);

    const handler = createPublicHandler({
      serviceName: "[[.ServiceName]]",
      routePrefix: "/[[.ServiceName]]",
      verifier,
    });

    const body = JSON.stringify({ name: "Signed" });
    const okPost = await handler(
      makeSignedRequest({
        privateKey: cust.privateKey,
        plane: "customer",
        kid: "cust1",
        ts: now,
        host: "svc.internal:3000",
        method: "POST",
        path: `${BASE_PATH}/items`,
        requestId: "req-1",
        body,
        p5Headers: { "X-Plat5-Member-Id": "mem-1" },
      }),
    );
    expect(okPost.status).toBe(201);

    const okOp = await handler(
      makeSignedRequest({
        privateKey: oper.privateKey,
        plane: "operator",
        kid: "op1",
        ts: now,
        host: "svc.internal:3000",
        method: "GET",
        path: BASE_PATH,
        requestId: "req-op",
        p5Headers: { "X-Plat5-Operator-Id": "op-1" },
      }),
    );
    expect(okOp.status).toBe(200);

    // Tampered header -> 401
    const tampered = makeSignedRequest({
      privateKey: cust.privateKey,
      plane: "customer",
      kid: "cust1",
      ts: now,
      host: "svc.internal:3000",
      method: "GET",
      path: BASE_PATH,
      requestId: "req-t",
      p5Headers: { "X-Plat5-Member-Id": "mem-1" },
    });
    tampered.headers.set("X-Plat5-Member-Id", "mem-evil");
    expect((await handler(tampered)).status).toBe(401);

    // Tampered body -> 401
    const signedPost = makeSignedRequest({
      privateKey: cust.privateKey,
      plane: "customer",
      kid: "cust1",
      ts: now,
      host: "svc.internal:3000",
      method: "POST",
      path: `${BASE_PATH}/items`,
      requestId: "req-b",
      body,
      p5Headers: { "X-Plat5-Member-Id": "mem-1" },
    });
    const tamperedBodyReq = new Request(signedPost.url, {
      method: "POST",
      headers: signedPost.headers,
      body: JSON.stringify({ name: "Tampered" }),
    });
    const badBodyRes = await handler(tamperedBodyReq);
    expect(badBodyRes.status).toBe(401);
    const badBodyJson = (await badBodyRes.json()) as { error: { code: string } };
    expect(badBodyJson.error.code).toBe("UNAUTHORIZED");

    // Wrong plane -> 401
    const wrongPlane = makeSignedRequest({
      privateKey: cust.privateKey,
      plane: "operator",
      kid: "cust1",
      ts: now,
      host: "svc.internal:3000",
      method: "GET",
      path: BASE_PATH,
      requestId: "req-p",
    });
    expect((await handler(wrongPlane)).status).toBe(401);
  });
});
