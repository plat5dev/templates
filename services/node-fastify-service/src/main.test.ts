import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { Readable } from "node:stream";
import { describe, it } from "node:test";
import type { FastifyRequest } from "fastify";
import { createApps } from "./main.ts";
import {
  HEADER_AUDIT_CREATED,
  HEADER_AUDIT_DETAILS,
  createSignatureVerifierFromEnv,
} from "./plat5.ts";

[[if .RootKind.Name]]const BASE_PATH = "/[[.RootKind.Collection]]/org-1/[[.ServiceName]]";
[[else]]const BASE_PATH = "/users/usr-1/[[.ServiceName]]";
[[end]]
const EMPTY_BODY_DIGEST = "sha-256=:47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=:";

function compareUtf8(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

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
  omitDigest?: boolean;
  digestOverride?: string;
  p5Headers?: Record<string, string | string[]>;
}): Record<string, string | string[]> {
  const headers: Record<string, string | string[]> = { host: opts.host };
  if (opts.requestId) headers["x-request-id"] = opts.requestId;
  const bodyBytes = opts.body !== undefined ? Buffer.from(opts.body, "utf8") : Buffer.alloc(0);
  if (opts.body !== undefined) {
    headers["content-type"] = "application/json";
  }
  let digest = "";
  if (opts.digestOverride !== undefined) {
    digest = opts.digestOverride;
    if (digest) headers["content-digest"] = digest;
  } else if (!opts.omitDigest && bodyBytes.length <= (64 << 10)) {
    digest = `sha-256=:${createHash("sha256").update(bodyBytes).digest("base64")}:`;
    headers["content-digest"] = digest;
  }
  const p5: Array<[string, string]> = [];
  for (const [k, v] of Object.entries(opts.p5Headers ?? {})) {
    headers[k] = v;
    for (const item of Array.isArray(v) ? v : [v]) {
      p5.push([k.toLowerCase(), item]);
    }
  }
  p5.sort((a, b) => compareUtf8(a[0], b[0]) || compareUtf8(a[1], b[1]));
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
[[if .RootKind.Name]]        "x-plat5-member-id": "mem-1",
[[else]]        "x-plat5-user-id": "usr-1",
[[end]]        "x-plat5-operator-id": "op-1",
        "x-request-id": "req-1",
      },
    });
    assert.equal(getRes.statusCode, 200);
    const getBody = getRes.json();
[[if .RootKind.Name]]    assert.equal(getBody.member_id, "mem-1");
[[else]]    assert.equal(getBody.user_id, "usr-1");
[[end]]    assert.equal(getBody.operator_id, "op-1");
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
[[if .RootKind.Name]]      headers: { "content-type": "application/json", "x-plat5-member-id": "mem-1" },
[[else]]      headers: { "content-type": "application/json", "x-plat5-user-id": "usr-1" },
[[end]]      payload: JSON.stringify({ name: "Widget" }),
    });
    assert.equal(postRes.statusCode, 201);
    const created = postRes.json();
    assert.equal(created.name, "Widget");
[[if .RootKind.Name]]    assert.equal(created.created_by, "mem-1");
[[else]]    assert.equal(created.created_by, "usr-1");
[[end]]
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
      REQUIRE_UPSTREAM_SIGNATURE: "true",
      UPSTREAM_SIGNING_AUTHORITIES: "svc.internal:3000",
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

    // Valid operator GET with empty-body Content-Digest
    const okOpHeaders = signRequest({
      privateKey: oper.privateKey,
      plane: "operator",
      kid: "op1",
      ts: now,
      host: "svc.internal:3000",
      method: "GET",
      url: BASE_PATH,
      requestId: "req-op",
      p5Headers: { "X-Plat5-Operator-Id": "op-1" },
    });
    assert.equal(okOpHeaders["content-digest"], EMPTY_BODY_DIGEST);
    const okOp = await app.inject({
      method: "GET",
      url: BASE_PATH,
      headers: okOpHeaders,
    });
    assert.equal(okOp.statusCode, 200);

    // Empty body without Content-Digest returns 401
    const emptyNoDigest = await app.inject({
      method: "GET",
      url: BASE_PATH,
      headers: signRequest({
        privateKey: cust.privateKey,
        plane: "customer",
        kid: "cust1",
        ts: now,
        host: "svc.internal:3000",
        method: "GET",
        url: BASE_PATH,
        requestId: "req-empty-nodigest",
        omitDigest: true,
        p5Headers: { "X-Plat5-Member-Id": "mem-1" },
      }),
    });
    assert.equal(emptyNoDigest.statusCode, 401);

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

    // Missing Content-Digest on non-empty body (<= 64 KiB) returns 401
    const noDigest = await app.inject({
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
        requestId: "req-nodigest",
        body,
        omitDigest: true,
        p5Headers: { "X-Plat5-Member-Id": "mem-1" },
      }),
      payload: body,
    });
    assert.equal(noDigest.statusCode, 401);

    // Body > 64 KiB: omitted Content-Digest passes signature verification (reaches handler -> 422),
    // while present-but-wrong Content-Digest returns 401.
    const largeBody = JSON.stringify({ name: "a".repeat((64 << 10) + 16) });
    const largeNoDigest = await app.inject({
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
        requestId: "req-large-nodigest",
        body: largeBody,
        omitDigest: true,
        p5Headers: { "X-Plat5-Member-Id": "mem-1" },
      }),
      payload: largeBody,
    });
    assert.equal(largeNoDigest.statusCode, 422);

    const largeBadDigest = await app.inject({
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
        requestId: "req-large-baddigest",
        body: largeBody,
        digestOverride: EMPTY_BODY_DIGEST,
        p5Headers: { "X-Plat5-Member-Id": "mem-1" },
      }),
      payload: largeBody,
    });
    assert.equal(largeBadDigest.statusCode, 401);

    // Body > MAX_BODY_BYTES (1 MiB) without Content-Digest returns 413 PAYLOAD_TOO_LARGE.
    const oversizedBody = JSON.stringify({ name: "a".repeat((1 << 20) + 64) });
    const oversizedNoDigest = await app.inject({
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
        requestId: "req-oversized-nodigest",
        body: oversizedBody,
        omitDigest: true,
        p5Headers: { "X-Plat5-Member-Id": "mem-1" },
      }),
      payload: oversizedBody,
    });
    assert.equal(oversizedNoDigest.statusCode, 413);

    // singleHeader duplicate rejection: duplicate X-Request-ID, X-Plat5-Signature, and Content-Digest return 401.
    const dupReqIdHdrs = signRequest({
      privateKey: cust.privateKey,
      plane: "customer",
      kid: "cust1",
      ts: now,
      host: "svc.internal:3000",
      method: "GET",
      url: BASE_PATH,
      requestId: "req-dup-id",
      p5Headers: { "X-Plat5-Member-Id": "mem-1" },
    });
    dupReqIdHdrs["x-request-id"] = ["req-dup-id", "req-dup-id-2"];
    assert.equal((await app.inject({ method: "GET", url: BASE_PATH, headers: dupReqIdHdrs })).statusCode, 401);

    const dupSigHdrs = signRequest({
      privateKey: cust.privateKey,
      plane: "customer",
      kid: "cust1",
      ts: now,
      host: "svc.internal:3000",
      method: "GET",
      url: BASE_PATH,
      requestId: "req-dup-sig",
      p5Headers: { "X-Plat5-Member-Id": "mem-1" },
    });
    const sigVal = dupSigHdrs["x-plat5-signature"] as string;
    dupSigHdrs["x-plat5-signature"] = [sigVal, sigVal];
    assert.equal((await app.inject({ method: "GET", url: BASE_PATH, headers: dupSigHdrs })).statusCode, 401);

    const dupDigestHdrs = signRequest({
      privateKey: cust.privateKey,
      plane: "customer",
      kid: "cust1",
      ts: now,
      host: "svc.internal:3000",
      method: "GET",
      url: BASE_PATH,
      requestId: "req-dup-digest",
      p5Headers: { "X-Plat5-Member-Id": "mem-1" },
    });
    dupDigestHdrs["content-digest"] = [EMPTY_BODY_DIGEST, EMPTY_BODY_DIGEST];
    assert.equal((await app.inject({ method: "GET", url: BASE_PATH, headers: dupDigestHdrs })).statusCode, 401);

    // Wire-style rawHeaders duplicate X-Request-ID (where Node joins req.headers into a string) is also rejected.
    const singleSigned = signRequest({
      privateKey: cust.privateKey,
      plane: "customer",
      kid: "cust1",
      ts: now,
      host: "svc.internal:3000",
      method: "GET",
      url: BASE_PATH,
      requestId: "req-wire-1",
    });
    const wireDupReq = {
      method: "GET",
      url: BASE_PATH,
      headers: {
        ...singleSigned,
        "x-request-id": "req-wire-1, req-wire-2",
      },
      raw: {
        rawHeaders: [
          "Host", "svc.internal:3000",
          "Content-Digest", EMPTY_BODY_DIGEST,
          "X-Plat5-Signature", singleSigned["x-plat5-signature"] as string,
          "X-Request-ID", "req-wire-1",
          "X-Request-ID", "req-wire-2",
        ],
      },
    } as unknown as FastifyRequest;
    assert.equal(verifier.verify(wireDupReq, Buffer.alloc(0)), false);

    // UTF-8 byte-order sorting for non-ASCII X-Plat5-* headers (including U+E000 vs U+1F600 where UTF-8 != UTF-16).
    const utf8LatinHdrs = signRequest({
      privateKey: cust.privateKey,
      plane: "customer",
      kid: "cust1",
      ts: now,
      host: "svc.internal:3000",
      method: "GET",
      url: BASE_PATH,
      requestId: "req-utf8-latin",
      p5Headers: {
        "X-Plat5-Tag": ["café", "cafez", "cafe"],
      },
    });
    assert.equal((await app.inject({ method: "GET", url: BASE_PATH, headers: utf8LatinHdrs })).statusCode, 200);

    const makeAstralReq = (sortedPairs: Array<[string, string]>): FastifyRequest => {
      const payload = [
        "v2", "customer", "cust1", String(now), "svc.internal:3000", "GET", BASE_PATH,
        "req-utf8-astral", EMPTY_BODY_DIGEST,
        ...sortedPairs.map(([k, v]) => `${k}:${v}`),
        "",
      ].join("\n");
      const sig = sign(null, Buffer.from(payload, "utf8"), cust.privateKey).toString("base64url");
      return {
        method: "GET",
        url: BASE_PATH,
        headers: {
          host: "svc.internal:3000",
          "x-request-id": "req-utf8-astral",
          "content-digest": EMPTY_BODY_DIGEST,
          "x-plat5-signature": `v2,plane=customer,kid=cust1,t=${now},sig=${sig}`,
          "x-plat5-tag": ["😀", "\uE000", "café"],
        },
      } as unknown as FastifyRequest;
    };
    const astralUtf8Order: [string, string][] = [
      ["x-plat5-tag", "café"],
      ["x-plat5-tag", "\uE000"],
      ["x-plat5-tag", "😀"],
    ];
    const astralUtf16Order: [string, string][] = [
      ["x-plat5-tag", "café"],
      ["x-plat5-tag", "😀"],
      ["x-plat5-tag", "\uE000"],
    ];
    assert.equal(
      verifier.verify(makeAstralReq(astralUtf8Order), Buffer.alloc(0)),
      true,
    );
    assert.equal(
      verifier.verify(makeAstralReq(astralUtf16Order), Buffer.alloc(0)),
      false,
    );

    // Pre-body rejection: absent or duplicate X-Plat5-Signature rejects with 401 BEFORE buffering body.
    let readMissing = false;
    const missingBodyStream = new Readable({
      read() {
        readMissing = true;
        this.push(Buffer.alloc(1024));
        this.push(null);
      },
    });
    const missingStreamRes = await app.inject({
      method: "POST",
      url: `${BASE_PATH}/items`,
      headers: { host: "svc.internal:3000", "content-type": "application/json" },
      payload: missingBodyStream,
    });
    assert.equal(missingStreamRes.statusCode, 401);
    assert.equal(readMissing, false);

    let readDup = false;
    const dupBodyStream = new Readable({
      read() {
        readDup = true;
        this.push(Buffer.alloc(1024));
        this.push(null);
      },
    });
    const dupStreamRes = await app.inject({
      method: "POST",
      url: `${BASE_PATH}/items`,
      headers: {
        host: "svc.internal:3000",
        "content-type": "application/json",
        "x-plat5-signature": [sigVal, sigVal],
      },
      payload: dupBodyStream,
    });
    assert.equal(dupStreamRes.statusCode, 401);
    assert.equal(readDup, false);

    // Strict timestamp and canonical base64url sig checks -> 401
    const zeroSigB64 = Buffer.alloc(64).toString("base64url");
    for (const badSigHdr of [
      `v2,plane=customer,kid=cust1,t=0${now},sig=${zeroSigB64}`,
      `v2,plane=customer,kid=cust1,t=+${now},sig=${zeroSigB64}`,
      `v2,plane=customer,kid=cust1,t=${now},sig=${zeroSigB64.slice(0, -1)}B`,
    ]) {
      const badRes = await app.inject({
        method: "GET",
        url: BASE_PATH,
        headers: {
          host: "svc.internal:3000",
          "content-digest": EMPTY_BODY_DIGEST,
          "x-plat5-signature": badSigHdr,
        },
      });
      assert.equal(badRes.statusCode, 401);
    }

    // UPSTREAM_SIGNING_AUTHORITIES rejects mismatched host and invalid env config.
    assert.throws(
      () => createSignatureVerifierFromEnv({ UPSTREAM_SIGNING_AUTHORITIES: "http://svc.internal:3000" }),
      /UPSTREAM_SIGNING_AUTHORITIES/,
    );
    const wrongAuth = await app.inject({
      method: "GET",
      url: BASE_PATH,
      headers: signRequest({
        privateKey: cust.privateKey,
        plane: "customer",
        kid: "cust1",
        ts: now,
        host: "evil.internal:3000",
        method: "GET",
        url: BASE_PATH,
        requestId: "req-bad-auth",
      }),
    });
    assert.equal(wrongAuth.statusCode, 401);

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

    // Staged rollout: REQUIRE_UPSTREAM_SIGNATURE=false allows unsigned requests
    // while still verifying and rejecting present invalid or duplicate signatures.
    const stagedVerifier = createSignatureVerifierFromEnv({
      UPSTREAM_SIGNING_PUBLIC_KEYS: `cust1=${rawEd25519PublicB64(cust.publicKey)}`,
      REQUIRE_UPSTREAM_SIGNATURE: "false",
    });
    stagedVerifier.setNow(() => now);
    const { app: stagedApp } = createApps({
      serviceName: "[[.ServiceName]]",
      routePrefix: "/[[.ServiceName]]",
      verifier: stagedVerifier,
      logger: false,
    });
    const unsignedOk = await stagedApp.inject({
      method: "GET",
      url: BASE_PATH,
      headers: { host: "svc.internal:3000", "x-plat5-member-id": "mem-1" },
    });
    assert.equal(unsignedOk.statusCode, 200);
    const stagedBadSig = await stagedApp.inject({
      method: "GET",
      url: BASE_PATH,
      headers: {
        host: "svc.internal:3000",
        "content-digest": EMPTY_BODY_DIGEST,
        "x-plat5-signature": `v2,plane=customer,kid=cust1,t=${now},sig=${zeroSigB64}`,
      },
    });
    assert.equal(stagedBadSig.statusCode, 401);
    const stagedDupSig = await stagedApp.inject({
      method: "GET",
      url: BASE_PATH,
      headers: {
        host: "svc.internal:3000",
        "content-digest": EMPTY_BODY_DIGEST,
        "x-plat5-signature": [sigVal, sigVal],
      },
    });
    assert.equal(stagedDupSig.statusCode, 401);
    await stagedApp.close();
  });
});
