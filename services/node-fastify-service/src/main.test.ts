import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { describe, it } from "node:test";
import { createApps } from "./main.ts";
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

function signRequest(opts: {
  privateKey: KeyObject;
  plane: "customer" | "operator";
  kid: string;
  ts: number;
  host: string;
  method: string;
  url: string;
  requestId?: string;
  body?: string;
  p5Headers?: Record<string, string>;
}): Record<string, string> {
  const headers: Record<string, string> = { host: opts.host };
  if (opts.requestId) headers["x-request-id"] = opts.requestId;
  let digest = "";
  if (opts.body !== undefined) {
    headers["content-type"] = "application/json";
    digest = `sha-256=:${createHash("sha256").update(Buffer.from(opts.body, "utf8")).digest("base64")}:`;
    headers["content-digest"] = digest;
  }
  const p5: Array<[string, string]> = [];
  for (const [k, v] of Object.entries(opts.p5Headers ?? {})) {
    headers[k] = v;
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
    opts.url,
    opts.requestId ?? "",
    digest,
    ...p5.map(([k, v]) => `${k}:${v}`),
    "",
  ].join("\n");
  const sig = sign(null, Buffer.from(payload, "utf8"), opts.privateKey).toString("base64url");
  headers["x-plat5-signature"] = `v2,plane=${opts.plane},kid=${opts.kid},t=${opts.ts},sig=${sig}`;
  return headers;
}

describe("[[.ServiceName]]", () => {
  it("serves /health/live and /health/ready", async () => {
    const { internal } = createApps({ logger: false });
    for (const url of ["/health/live", "/health/ready"]) {
      const res = await internal.inject({ method: "GET", url });
      assert.equal(res.statusCode, 200);
      assert.deepEqual(res.json(), { status: "healthy" });
    }
    await internal.close();
  });

  it("extracts X-Plat5-* headers and sets audit headers on POST /items", async () => {
    const { app } = createApps({ serviceName: "[[.ServiceName]]", routePrefix: "/[[.ServiceName]]", logger: false });

    const getRes = await app.inject({
      method: "GET",
      url: BASE_PATH,
      headers: {
        "x-plat5-member-id": "mem-1",
        "x-plat5-operator-id": "op-1",
        "x-request-id": "req-1",
      },
    });
    assert.equal(getRes.statusCode, 200);
    const getBody = getRes.json();
    assert.equal(getBody.member_id, "mem-1");
    assert.equal(getBody.operator_id, "op-1");
    assert.equal(getBody.request_id, "req-1");

    const badRes = await app.inject({
      method: "POST",
      url: `${BASE_PATH}/items`,
      headers: { "content-type": "application/json", "x-request-id": "req-bad" },
      payload: JSON.stringify({ name: "  " }),
    });
    assert.equal(badRes.statusCode, 422);
    assert.equal(badRes.json().error.code, "VALIDATION_ERROR");

    const postRes = await app.inject({
      method: "POST",
      url: `${BASE_PATH}/items`,
      headers: { "content-type": "application/json", "x-plat5-member-id": "mem-1" },
      payload: JSON.stringify({ name: "Widget" }),
    });
    assert.equal(postRes.statusCode, 201);
    const created = postRes.json();
    assert.equal(created.name, "Widget");
    assert.equal(created.created_by, "mem-1");
    assert.equal(postRes.headers[HEADER_AUDIT_CREATED.toLowerCase()], created.id);
    assert.match(String(postRes.headers[HEADER_AUDIT_DETAILS.toLowerCase()]), /"name":"Widget"/);

    await app.close();
  });

  it("verifies X-Plat5-Signature v2 with plane isolation and fails closed when required without keys", async () => {
    assert.throws(
      () => createSignatureVerifierFromEnv({ REQUIRE_UPSTREAM_SIGNATURE: "true" }),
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

    const { app } = createApps({
      serviceName: "[[.ServiceName]]",
      routePrefix: "/[[.ServiceName]]",
      verifier,
      logger: false,
    });

    // Valid customer POST with Content-Digest
    const body = JSON.stringify({ name: "Signed" });
    const okPost = await app.inject({
      method: "POST",
      url: `${BASE_PATH}/items`,
      headers: signRequest({
        privateKey: cust.privateKey,
        plane: "customer",
        kid: "cust1",
        ts: now,
        host: "svc.internal:3000",
        method: "POST",
        url: `${BASE_PATH}/items`,
        requestId: "req-1",
        body,
        p5Headers: { "X-Plat5-Member-Id": "mem-1" },
      }),
      payload: body,
    });
    assert.equal(okPost.statusCode, 201);

    // Valid operator GET
    const okOp = await app.inject({
      method: "GET",
      url: BASE_PATH,
      headers: signRequest({
        privateKey: oper.privateKey,
        plane: "operator",
        kid: "op1",
        ts: now,
        host: "svc.internal:3000",
        method: "GET",
        url: BASE_PATH,
        requestId: "req-op",
        p5Headers: { "X-Plat5-Operator-Id": "op-1" },
      }),
    });
    assert.equal(okOp.statusCode, 200);

    // Tampered body returns 401
    const tamperedBodyHeaders = signRequest({
      privateKey: cust.privateKey,
      plane: "customer",
      kid: "cust1",
      ts: now,
      host: "svc.internal:3000",
      method: "POST",
      url: `${BASE_PATH}/items`,
      requestId: "req-2",
      body,
      p5Headers: { "X-Plat5-Member-Id": "mem-1" },
    });
    const badBody = await app.inject({
      method: "POST",
      url: `${BASE_PATH}/items`,
      headers: tamperedBodyHeaders,
      payload: JSON.stringify({ name: "Tampered" }),
    });
    assert.equal(badBody.statusCode, 401);
    assert.equal(badBody.json().error.code, "UNAUTHORIZED");

    // Tampered X-Plat5 header returns 401
    const tamperedHdr = signRequest({
      privateKey: cust.privateKey,
      plane: "customer",
      kid: "cust1",
      ts: now,
      host: "svc.internal:3000",
      method: "GET",
      url: BASE_PATH,
      requestId: "req-3",
      p5Headers: { "X-Plat5-Member-Id": "mem-1" },
    });
    tamperedHdr["X-Plat5-Member-Id"] = "mem-evil";
    const badHdr = await app.inject({ method: "GET", url: BASE_PATH, headers: tamperedHdr });
    assert.equal(badHdr.statusCode, 401);

    // Wrong plane (customer key claiming plane=operator) returns 401
    const wrongPlane = await app.inject({
      method: "GET",
      url: BASE_PATH,
      headers: signRequest({
        privateKey: cust.privateKey,
        plane: "operator",
        kid: "cust1",
        ts: now,
        host: "svc.internal:3000",
        method: "GET",
        url: BASE_PATH,
        requestId: "req-4",
      }),
    });
    assert.equal(wrongPlane.statusCode, 401);

    await app.close();
  });
});
