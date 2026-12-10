import { createHash, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { describe, expect, it } from "bun:test";
import { createInternalHandler, createPublicHandler } from "./main.ts";
import {
  HEADER_AUDIT_CREATED,
  HEADER_AUDIT_DETAILS,
  createSignatureVerifierFromEnv,
} from "./plat5.ts";

[[if .RootKind.Name]]const BASE_PATH = "/[[.RootKind.Collection]]/org-1/[[.ServiceName]]";
[[else]]const BASE_PATH = "/users/usr-1/[[.ServiceName]]";
[[end]]

function rawEd25519PublicB64(pub: KeyObject): string {
  const der = pub.export({ format: "der", type: "spki" });
  return der.subarray(der.length - 32).toString("base64url");
}

const EMPTY_BODY_DIGEST = "sha-256=:47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=:";

function compareUtf8(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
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
  omitDigest?: boolean;
  digestOverride?: string;
  p5Headers?: Record<string, string>;
}): Request {
  const headers = new Headers({ host: opts.host });
  if (opts.requestId) headers.set("x-request-id", opts.requestId);
  const bodyBytes = opts.body !== undefined ? Buffer.from(opts.body, "utf8") : Buffer.alloc(0);
  if (opts.body !== undefined) {
    headers.set("content-type", "application/json");
  }
  let digest = "";
  if (opts.digestOverride !== undefined) {
    digest = opts.digestOverride;
    if (digest) headers.set("content-digest", digest);
  } else if (!opts.omitDigest && bodyBytes.length <= (64 << 10)) {
    digest = `sha-256=:${createHash("sha256").update(bodyBytes).digest("base64")}:`;
    headers.set("content-digest", digest);
  }
  const p5: Array<[string, string]> = [];
  for (const [k, v] of Object.entries(opts.p5Headers ?? {})) {
    headers.set(k, v);
    p5.push([k.toLowerCase(), v]);
  }
  p5.sort((a, b) => compareUtf8(a[0], b[0]) || compareUtf8(a[1], b[1]));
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
[[if .RootKind.Name]]          "X-Plat5-Member-Id": "mem-1",
[[else]]          "X-Plat5-User-Id": "usr-1",
[[end]]          "X-Plat5-Operator-Id": "op-1",
          "X-Request-ID": "req-1",
        },
      }),
    );
    expect(getRes.status).toBe(200);
[[if .RootKind.Name]]    expect(await getRes.json()).toEqual({
      service: "[[.ServiceName]]",
      "[[.RootKind.Name]]_id": "org-1",
      member_id: "mem-1",
      operator_id: "op-1",
      request_id: "req-1",
    });
[[else]]    expect(await getRes.json()).toEqual({
      service: "[[.ServiceName]]",
      user_id: "usr-1",
      operator_id: "op-1",
      request_id: "req-1",
    });
[[end]]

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
[[if .RootKind.Name]]        headers: { "content-type": "application/json", "X-Plat5-Member-Id": "mem-1" },
[[else]]        headers: { "content-type": "application/json", "X-Plat5-User-Id": "usr-1" },
[[end]]        body: JSON.stringify({ name: "Widget" }),
      }),
    );
    expect(postRes.status).toBe(201);
    const created = (await postRes.json()) as { id: string; name: string; created_by: string };
    expect(created.name).toBe("Widget");
[[if .RootKind.Name]]    expect(created.created_by).toBe("mem-1");
[[else]]    expect(created.created_by).toBe("usr-1");
[[end]]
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
      REQUIRE_UPSTREAM_SIGNATURE: "true",
      UPSTREAM_SIGNING_AUTHORITIES: "svc.internal:3000",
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

    const okOpReq = makeSignedRequest({
      privateKey: oper.privateKey,
      plane: "operator",
      kid: "op1",
      ts: now,
      host: "svc.internal:3000",
      method: "GET",
      path: BASE_PATH,
      requestId: "req-op",
      p5Headers: { "X-Plat5-Operator-Id": "op-1" },
    });
    expect(okOpReq.headers.get("content-digest")).toBe(EMPTY_BODY_DIGEST);
    expect((await handler(okOpReq)).status).toBe(200);

    // Empty body without Content-Digest -> 401
    const emptyNoDigest = makeSignedRequest({
      privateKey: cust.privateKey,
      plane: "customer",
      kid: "cust1",
      ts: now,
      host: "svc.internal:3000",
      method: "GET",
      path: BASE_PATH,
      requestId: "req-empty-nodigest",
      omitDigest: true,
      p5Headers: { "X-Plat5-Member-Id": "mem-1" },
    });
    expect((await handler(emptyNoDigest)).status).toBe(401);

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

    // Missing Content-Digest on non-empty body (<= 64 KiB) -> 401
    const noDigestPost = makeSignedRequest({
      privateKey: cust.privateKey,
      plane: "customer",
      kid: "cust1",
      ts: now,
      host: "svc.internal:3000",
      method: "POST",
      path: `${BASE_PATH}/items`,
      requestId: "req-nodigest",
      body,
      omitDigest: true,
      p5Headers: { "X-Plat5-Member-Id": "mem-1" },
    });
    expect((await handler(noDigestPost)).status).toBe(401);

    // Body > 64 KiB: omitted Content-Digest passes verification (reaches handler -> 422),
    // while present-but-wrong Content-Digest fails with 401.
    const largeBody = JSON.stringify({ name: "a".repeat((64 << 10) + 16) });
    const largeNoDigest = makeSignedRequest({
      privateKey: cust.privateKey,
      plane: "customer",
      kid: "cust1",
      ts: now,
      host: "svc.internal:3000",
      method: "POST",
      path: `${BASE_PATH}/items`,
      requestId: "req-large-nodigest",
      body: largeBody,
      omitDigest: true,
      p5Headers: { "X-Plat5-Member-Id": "mem-1" },
    });
    expect((await handler(largeNoDigest)).status).toBe(422);

    const largeBadDigest = makeSignedRequest({
      privateKey: cust.privateKey,
      plane: "customer",
      kid: "cust1",
      ts: now,
      host: "svc.internal:3000",
      method: "POST",
      path: `${BASE_PATH}/items`,
      requestId: "req-large-baddigest",
      body: largeBody,
      digestOverride: EMPTY_BODY_DIGEST,
      p5Headers: { "X-Plat5-Member-Id": "mem-1" },
    });
    expect((await handler(largeBadDigest)).status).toBe(401);

    // Streamed body > MAX_BODY_BYTES (1 MiB) without Content-Digest returns 413 PAYLOAD_TOO_LARGE.
    const oversizedBody = JSON.stringify({ name: "a".repeat((1 << 20) + 64) });
    const oversizedNoDigest = makeSignedRequest({
      privateKey: cust.privateKey,
      plane: "customer",
      kid: "cust1",
      ts: now,
      host: "svc.internal:3000",
      method: "POST",
      path: `${BASE_PATH}/items`,
      requestId: "req-oversized-nodigest",
      body: oversizedBody,
      omitDigest: true,
      p5Headers: { "X-Plat5-Member-Id": "mem-1" },
    });
    expect((await handler(oversizedNoDigest)).status).toBe(413);

    // GET and HEAD with non-empty body: body is still hashed and verified against Content-Digest.
    const getWithBodyWrongDigest = makeSignedRequest({
      privateKey: cust.privateKey,
      plane: "customer",
      kid: "cust1",
      ts: now,
      host: "svc.internal:3000",
      method: "GET",
      path: BASE_PATH,
      requestId: "req-get-body-bad",
      body: "hello",
      digestOverride: EMPTY_BODY_DIGEST,
      p5Headers: { "X-Plat5-Member-Id": "mem-1" },
    });
    expect((await handler(getWithBodyWrongDigest)).status).toBe(401);

    const getWithBodyValid = makeSignedRequest({
      privateKey: cust.privateKey,
      plane: "customer",
      kid: "cust1",
      ts: now,
      host: "svc.internal:3000",
      method: "GET",
      path: BASE_PATH,
      requestId: "req-get-body-ok",
      body: "hello",
      p5Headers: { "X-Plat5-Member-Id": "mem-1" },
    });
    expect((await handler(getWithBodyValid)).status).toBe(200);

    const headWithBodyWrongDigest = makeSignedRequest({
      privateKey: cust.privateKey,
      plane: "customer",
      kid: "cust1",
      ts: now,
      host: "svc.internal:3000",
      method: "HEAD",
      path: BASE_PATH,
      requestId: "req-head-body-bad",
      body: "hello",
      digestOverride: EMPTY_BODY_DIGEST,
      p5Headers: { "X-Plat5-Member-Id": "mem-1" },
    });
    expect((await handler(headWithBodyWrongDigest)).status).toBe(401);

    const headWithBodyValid = makeSignedRequest({
      privateKey: cust.privateKey,
      plane: "customer",
      kid: "cust1",
      ts: now,
      host: "svc.internal:3000",
      method: "HEAD",
      path: BASE_PATH,
      requestId: "req-head-body-ok",
      body: "hello",
      p5Headers: { "X-Plat5-Member-Id": "mem-1" },
    });
    // Passes signature verification and reaches route matching (HEAD is not registered -> 404, not 401).
    expect((await handler(headWithBodyValid)).status).toBe(404);

    // UTF-8 byte-order sorting for non-ASCII X-Plat5-* headers (including U+E000 vs U+1F600 where UTF-8 != UTF-16).
    const utf8LatinReq = makeSignedRequest({
      privateKey: cust.privateKey,
      plane: "customer",
      kid: "cust1",
      ts: now,
      host: "svc.internal:3000",
      method: "GET",
      path: BASE_PATH,
      requestId: "req-utf8-latin",
      p5Headers: {
        "X-Plat5-Tag-3": "café",
        "X-Plat5-Tag-2": "cafez",
        "X-Plat5-Tag-1": "cafe",
      },
    });
    expect((await handler(utf8LatinReq)).status).toBe(200);

    // Directly test U+E000 (UTF-8: EE 80 80, UTF-16: 0xE000) vs U+1F600 😀 (UTF-8: F0 9F 98 80, UTF-16: 0xD83D 0xDE00).
    const makeAstralVerifyReq = (sortedPairs: Array<[string, string]>) => {
      const payload = [
        "v2", "customer", "cust1", String(now), "svc.internal:3000", "GET", BASE_PATH,
        "req-utf8-astral", EMPTY_BODY_DIGEST,
        ...sortedPairs.map(([k, v]) => `${k}:${v}`),
        "",
      ].join("\n");
      const sig = sign(null, Buffer.from(payload, "utf8"), cust.privateKey).toString("base64url");
      const entries: Array<[string, string]> = [
        ["host", "svc.internal:3000"],
        ["x-request-id", "req-utf8-astral"],
        ["content-digest", EMPTY_BODY_DIGEST],
        ["x-plat5-signature", `v2,plane=customer,kid=cust1,t=${now},sig=${sig}`],
        ["x-plat5-tag", "😀"],
        ["x-plat5-tag", "\uE000"],
        ["x-plat5-tag", "café"],
      ];
      return {
        url: `http://svc.internal:3000${BASE_PATH}`,
        method: "GET",
        headers: {
          has: (name: string) => entries.some(([k]) => k === name.toLowerCase()),
          get: (name: string) => {
            const matches = entries.filter(([k]) => k === name.toLowerCase()).map(([, v]) => v);
            return matches.length > 0 ? matches.join(", ") : null;
          },
          forEach: (cb: (val: string, key: string) => void) => {
            for (const [k, v] of entries) cb(v, k);
          },
        },
      } as unknown as Request;
    };
    const utf8Order: Array<[string, string]> = [
      ["x-plat5-tag", "café"],
      ["x-plat5-tag", "\uE000"],
      ["x-plat5-tag", "😀"],
    ];
    const utf16Order: Array<[string, string]> = [
      ["x-plat5-tag", "café"],
      ["x-plat5-tag", "😀"],
      ["x-plat5-tag", "\uE000"],
    ];
    expect(verifier.verify(makeAstralVerifyReq(utf8Order), Buffer.alloc(0))).toBe(true);
    expect(verifier.verify(makeAstralVerifyReq(utf16Order), Buffer.alloc(0))).toBe(false);

    // Duplicate appended X-Plat5 header, duplicate signature, and duplicate Content-Digest -> 401
    const dupHeader = makeSignedRequest({
      privateKey: cust.privateKey,
      plane: "customer",
      kid: "cust1",
      ts: now,
      host: "svc.internal:3000",
      method: "GET",
      path: BASE_PATH,
      requestId: "req-dup",
      p5Headers: { "X-Plat5-Member-Id": "mem-1" },
    });
    dupHeader.headers.append("X-Plat5-Member-Id", "mem-evil");
    expect((await handler(dupHeader)).status).toBe(401);

    const dupDigest = makeSignedRequest({
      privateKey: cust.privateKey,
      plane: "customer",
      kid: "cust1",
      ts: now,
      host: "svc.internal:3000",
      method: "GET",
      path: BASE_PATH,
      requestId: "req-dup-digest",
    });
    dupDigest.headers.append("content-digest", EMPTY_BODY_DIGEST);
    expect((await handler(dupDigest)).status).toBe(401);

    // Pre-body rejection: absent or duplicate X-Plat5-Signature rejects with 401 BEFORE reading body stream.
    let pulledMissing = false;
    const missingSigStream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulledMissing = true;
          controller.enqueue(new Uint8Array(1024));
          controller.close();
        },
      },
      { highWaterMark: 0 },
    );
    const unsignedStreamReq = new Request(`http://svc.internal:3000${BASE_PATH}/items`, {
      method: "POST",
      headers: { host: "svc.internal:3000", "content-type": "application/json" },
      body: missingSigStream,
    });
    expect((await handler(unsignedStreamReq)).status).toBe(401);
    expect(pulledMissing).toBe(false);
    expect(unsignedStreamReq.bodyUsed).toBe(false);

    let pulledDup = false;
    const dupSigStream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulledDup = true;
          controller.enqueue(new Uint8Array(1024));
          controller.close();
        },
      },
      { highWaterMark: 0 },
    );
    const validSigForDup = makeSignedRequest({
      privateKey: cust.privateKey,
      plane: "customer",
      kid: "cust1",
      ts: now,
      host: "svc.internal:3000",
      method: "POST",
      path: `${BASE_PATH}/items`,
      requestId: "req-dup-sig",
    }).headers.get("x-plat5-signature")!;
    const dupSigHeaders = new Headers({
      host: "svc.internal:3000",
      "content-type": "application/json",
      "x-plat5-signature": validSigForDup,
    });
    dupSigHeaders.append("x-plat5-signature", validSigForDup);
    const dupSigStreamReq = new Request(`http://svc.internal:3000${BASE_PATH}/items`, {
      method: "POST",
      headers: dupSigHeaders,
      body: dupSigStream,
    });
    expect((await handler(dupSigStreamReq)).status).toBe(401);
    expect(pulledDup).toBe(false);
    expect(dupSigStreamReq.bodyUsed).toBe(false);

    // Strict timestamp and canonical base64url sig checks -> 401
    const zeroSigB64 = Buffer.alloc(64).toString("base64url");
    for (const badSigHdr of [
      `v2,plane=customer,kid=cust1,t=0${now},sig=${zeroSigB64}`,
      `v2,plane=customer,kid=cust1,t=+${now},sig=${zeroSigB64}`,
      `v2,plane=customer,kid=cust1,t=${now},sig=${zeroSigB64.slice(0, -1)}B`,
    ]) {
      const badHdrReq = new Request(`http://svc.internal:3000${BASE_PATH}`, {
        headers: {
          host: "svc.internal:3000",
          "content-digest": EMPTY_BODY_DIGEST,
          "x-plat5-signature": badSigHdr,
        },
      });
      expect((await handler(badHdrReq)).status).toBe(401);
    }

    // UPSTREAM_SIGNING_AUTHORITIES rejects mismatched host and invalid env config.
    expect(() =>
      createSignatureVerifierFromEnv({ UPSTREAM_SIGNING_AUTHORITIES: "http://svc.internal:3000" }),
    ).toThrow(/UPSTREAM_SIGNING_AUTHORITIES/);
    const wrongAuthority = makeSignedRequest({
      privateKey: cust.privateKey,
      plane: "customer",
      kid: "cust1",
      ts: now,
      host: "evil.internal:3000",
      method: "GET",
      path: BASE_PATH,
      requestId: "req-bad-auth",
    });
    expect((await handler(wrongAuthority)).status).toBe(401);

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

    // Staged rollout: REQUIRE_UPSTREAM_SIGNATURE=false allows unsigned requests
    // while still verifying and rejecting present invalid or duplicate signatures.
    const stagedVerifier = createSignatureVerifierFromEnv({
      UPSTREAM_SIGNING_PUBLIC_KEYS: `cust1=${rawEd25519PublicB64(cust.publicKey)}`,
      REQUIRE_UPSTREAM_SIGNATURE: "false",
    });
    stagedVerifier.setNow(() => now);
    const stagedHandler = createPublicHandler({
      serviceName: "[[.ServiceName]]",
      routePrefix: "/[[.ServiceName]]",
      verifier: stagedVerifier,
    });
    const unsignedOk = await stagedHandler(
      new Request(`http://svc.internal:3000${BASE_PATH}`, {
        headers: { host: "svc.internal:3000", "X-Plat5-Member-Id": "mem-1" },
      }),
    );
    expect(unsignedOk.status).toBe(200);
    const stagedBadSig = await stagedHandler(
      new Request(`http://svc.internal:3000${BASE_PATH}`, {
        headers: {
          host: "svc.internal:3000",
          "content-digest": EMPTY_BODY_DIGEST,
          "x-plat5-signature": `v2,plane=customer,kid=cust1,t=${now},sig=${zeroSigB64}`,
        },
      }),
    );
    expect(stagedBadSig.status).toBe(401);
    const stagedDupSig = makeSignedRequest({
      privateKey: cust.privateKey,
      plane: "customer",
      kid: "cust1",
      ts: now,
      host: "svc.internal:3000",
      method: "GET",
      path: BASE_PATH,
      requestId: "req-staged-dup",
    });
    stagedDupSig.headers.append("x-plat5-signature", stagedDupSig.headers.get("x-plat5-signature")!);
    expect((await stagedHandler(stagedDupSig)).status).toBe(401);
  });
});
