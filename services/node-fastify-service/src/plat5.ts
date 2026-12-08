import {
  createHash,
  createPublicKey,
  timingSafeEqual,
  verify,
  type KeyObject,
} from "node:crypto";
import { Readable } from "node:stream";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

export const HEADER_SIGNATURE = "x-plat5-signature";
export const HEADER_CONTENT_DIGEST = "content-digest";
export const HEADER_AUDIT_DETAILS = "X-Plat5-Audit-Details";
export const HEADER_AUDIT_CREATED = "X-Plat5-Audit-Created";
export const MAX_BODY_BYTES = 1 << 20;
const MAX_DIGEST_BODY_BYTES = 64 << 10;
const MAX_SKEW_SEC = 60;
const MAX_AUDIT_BYTES = 4096;
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const KID_RE = /^[A-Za-z0-9._-]{1,64}$/;

export interface Plat5Context {
  userId: string;
  memberId: string;
  orgId: string;
  projectId: string;
  operatorId: string;
  requestId: string;
}

function headerCount(req: FastifyRequest, name: string): number {
  const rawHeaders = req.raw?.rawHeaders;
  if (Array.isArray(rawHeaders) && rawHeaders.length > 0) {
    let count = 0;
    for (let i = 0; i < rawHeaders.length; i += 2) {
      if (rawHeaders[i]?.toLowerCase() === name) count++;
    }
    return count;
  }
  const v = req.headers[name];
  if (v === undefined) return 0;
  return Array.isArray(v) ? v.length : 1;
}

function hasHeader(req: FastifyRequest, name: string): boolean {
  return req.headers[name] !== undefined || headerCount(req, name) > 0;
}

function singleHeader(req: FastifyRequest, name: string): string | null {
  if (headerCount(req, name) > 1) return null;
  const v = req.headers[name];
  if (v === undefined) return "";
  if (Array.isArray(v)) return v.length === 1 ? (v[0] ?? "").trim() : null;
  return v.trim();
}

function firstHeader(req: FastifyRequest, name: string): string {
  const v = req.headers[name];
  return (Array.isArray(v) ? v[0] ?? "" : v ?? "").trim();
}

export function extractPlat5Context(req: FastifyRequest): Plat5Context {
  return {
    userId: firstHeader(req, "x-plat5-user-id"),
    memberId: firstHeader(req, "x-plat5-member-id"),
    orgId: firstHeader(req, "x-plat5-organization-id"),
    projectId: firstHeader(req, "x-plat5-project-id"),
    operatorId: firstHeader(req, "x-plat5-operator-id"),
    requestId: firstHeader(req, "x-request-id"),
  };
}

export class Plat5Error extends Error {
  status: number;
  type: string;
  code: string;
  details: unknown;

  constructor(status: number, type: string, code: string, message: string, details: unknown = null) {
    super(message);
    this.status = status;
    this.type = type;
    this.code = code;
    this.details = details;
  }
}

export const errInvalidRequest = (msg = "Malformed request.") =>
  new Plat5Error(400, "invalid_request_error", "INVALID_REQUEST", msg);
export const errUnauthorized = (reason = "invalid_upstream_signature") =>
  new Plat5Error(401, "invalid_request_error", "UNAUTHORIZED", "Authentication required.", { reason });
export const errNotFound = () =>
  new Plat5Error(404, "invalid_request_error", "NOT_FOUND", "Resource not found.");
export const errPayloadTooLarge = () =>
  new Plat5Error(413, "invalid_request_error", "PAYLOAD_TOO_LARGE", "Request body is too large.");
export const errValidation = (path: string, msg = "Invalid request parameters.") =>
  new Plat5Error(422, "invalid_request_error", "VALIDATION_ERROR", msg, {
    fields: [{ path, message: msg }],
  });

export function errorEnvelope(err: Plat5Error, requestId: string) {
  return {
    error: {
      type: err.type,
      code: err.code,
      message: err.message,
      request_id: requestId || null,
      details: err.details,
    },
  };
}

export function plat5ErrorHandler(err: unknown, req: FastifyRequest, reply: FastifyReply) {
  const reqId = firstHeader(req, "x-request-id");
  if (err instanceof Plat5Error) {
    return reply.code(err.status).send(errorEnvelope(err, reqId));
  }
  const statusCode = typeof err === "object" && err !== null && "statusCode" in err
    ? Number((err as { statusCode?: number }).statusCode)
    : 500;
  if (statusCode === 413) {
    return reply.code(413).send(errorEnvelope(errPayloadTooLarge(), reqId));
  }
  if (statusCode === 400 || statusCode === 415) {
    return reply.code(400).send(errorEnvelope(errInvalidRequest(), reqId));
  }
  const internal = new Plat5Error(500, "api_error", "INTERNAL_ERROR", "An unexpected error occurred.");
  return reply.code(500).send(errorEnvelope(internal, reqId));
}

export function setAuditCreated(reply: FastifyReply, id: string): void {
  if (id) reply.header(HEADER_AUDIT_CREATED, id);
}

export function setAuditDetails(reply: FastifyReply, details: Record<string, unknown>): void {
  if (Object.keys(details).length === 0) return;
  const ascii = JSON.stringify(details).replace(/[^\x20-\x7e]/g, (ch) =>
    `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
  if (Buffer.byteLength(ascii, "utf8") <= MAX_AUDIT_BYTES) {
    reply.header(HEADER_AUDIT_DETAILS, ascii);
  }
}

export type PrecheckDecision = "skip" | "verify" | "reject";

export interface SignatureVerifier {
  enabled(): boolean;
  requireSignature(): boolean;
  precheck(req: FastifyRequest): PrecheckDecision;
  verify(req: FastifyRequest, body: Buffer): boolean;
  setNow(fn: () => number): void;
}

function parseAuthorities(raw: string | undefined): Set<string> {
  const out = new Set<string>();
  if (!raw || !raw.trim()) return out;
  for (const part of raw.split(",")) {
    const a = part.trim().toLowerCase();
    if (!a) continue;
    for (let i = 0; i < a.length; i++) {
      const code = a.charCodeAt(i);
      if (
        code <= 0x20 ||
        code >= 0x7f ||
        code === 0x2f ||
        code === 0x3f ||
        code === 0x23 ||
        code === 0x40
      ) {
        throw new Error(
          `UPSTREAM_SIGNING_AUTHORITIES: invalid authority "${part}": want host[:port] without scheme, path, or whitespace`,
        );
      }
    }
    out.add(a);
  }
  return out;
}

function parsePublicKeys(raw: string | undefined): Map<string, KeyObject> {
  const out = new Map<string, KeyObject>();
  if (!raw || !raw.trim()) return out;
  for (const part of raw.split(",")) {
    const item = part.trim();
    if (!item) continue;
    const eq = item.indexOf("=");
    let kid = "";
    let b64 = item;
    if (eq !== -1) {
      kid = item.slice(0, eq).trim();
      b64 = item.slice(eq + 1).trim();
      if (!KID_RE.test(kid)) throw new Error(`invalid kid "${kid}"`);
    }
    if (!/^[A-Za-z0-9_-]+$/.test(b64)) throw new Error("public key must be unpadded base64url");
    const pubBytes = Buffer.from(b64, "base64url");
    if (pubBytes.length !== 32 || pubBytes.toString("base64url") !== b64) {
      throw new Error("public key must decode to 32 bytes");
    }
    if (!kid) kid = createHash("sha256").update(pubBytes).digest("hex").slice(0, 16);
    if (out.has(kid)) throw new Error(`duplicate kid "${kid}"`);
    out.set(kid, createPublicKey({
      key: Buffer.concat([ED25519_SPKI_PREFIX, pubBytes]),
      format: "der",
      type: "spki",
    }));
  }
  return out;
}

export function createSignatureVerifierFromEnv(
  env: Record<string, string | undefined> = process.env,
): SignatureVerifier {
  const customerKeys = parsePublicKeys(env.UPSTREAM_SIGNING_PUBLIC_KEYS);
  const operatorKeys = parsePublicKeys(env.OPERATOR_SIGNING_PUBLIC_KEYS);
  const authorities = parseAuthorities(env.UPSTREAM_SIGNING_AUTHORITIES);
  const reqRaw = (env.REQUIRE_UPSTREAM_SIGNATURE ?? "").trim().toLowerCase();
  const requireSig = reqRaw === "true" || reqRaw === "1";
  if (reqRaw !== "" && !requireSig && reqRaw !== "false" && reqRaw !== "0") {
    throw new Error(`REQUIRE_UPSTREAM_SIGNATURE="${reqRaw}": want true or false`);
  }
  if (requireSig && customerKeys.size === 0 && operatorKeys.size === 0) {
    throw new Error(
      "REQUIRE_UPSTREAM_SIGNATURE=true requires UPSTREAM_SIGNING_PUBLIC_KEYS or OPERATOR_SIGNING_PUBLIC_KEYS",
    );
  }
  let nowSec = () => Math.floor(Date.now() / 1000);
  const isEnabled = () => customerKeys.size > 0 || operatorKeys.size > 0;

  function parseRequestMeta(req: FastifyRequest) {
    const raw = singleHeader(req, HEADER_SIGNATURE);
    if (raw === null) return null;
    const parts = raw.split(",");
    if (parts.length !== 5 || parts[0] !== "v2") return null;
    const fields = new Map<string, string>();
    for (const p of parts.slice(1)) {
      const eq = p.indexOf("=");
      if (eq === -1) return null;
      const k = p.slice(0, eq);
      if (fields.has(k)) return null;
      fields.set(k, p.slice(eq + 1));
    }
    const plane = fields.get("plane") ?? "";
    const kid = fields.get("kid") ?? "";
    const tStr = fields.get("t") ?? "";
    const sigB64 = fields.get("sig") ?? "";
    if ((plane !== "customer" && plane !== "operator") || !KID_RE.test(kid) || !/^[1-9][0-9]*$/.test(tStr)) {
      return null;
    }
    if (!/^[A-Za-z0-9_-]+$/.test(sigB64)) return null;
    const sig = Buffer.from(sigB64, "base64url");
    if (sig.length !== 64 || sig.toString("base64url") !== sigB64) return null;

    const pub = plane === "customer" ? customerKeys.get(kid) : operatorKeys.get(kid);
    if (!pub) return null;
    const ts = Number(tStr);
    if (!Number.isSafeInteger(ts) || ts <= 0 || Math.abs(nowSec() - ts) > MAX_SKEW_SEC) {
      return null;
    }
    const host = singleHeader(req, "host");
    if (!host) return null;
    const authority = host.toLowerCase();
    if (authorities.size > 0 && !authorities.has(authority)) return null;

    const digest = singleHeader(req, HEADER_CONTENT_DIGEST);
    if (digest === null || digest.includes(",")) return null;

    const reqId = singleHeader(req, "x-request-id");
    if (reqId === null) return null;

    return { plane, kid, ts, sig, pub, authority, digest, reqId };
  }

  return {
    enabled: isEnabled,
    requireSignature: () => requireSig,
    setNow: (fn) => { nowSec = fn; },
    precheck(req) {
      if (!isEnabled()) {
        return requireSig ? "reject" : "skip";
      }
      if (!hasHeader(req, HEADER_SIGNATURE)) {
        return requireSig ? "reject" : "skip";
      }
      return parseRequestMeta(req) ? "verify" : "reject";
    },
    verify(req, body) {
      if (!isEnabled()) return !requireSig;
      if (!hasHeader(req, HEADER_SIGNATURE)) return !requireSig;

      const meta = parseRequestMeta(req);
      if (!meta) return false;
      const { plane, kid, ts, sig, pub, authority, digest, reqId } = meta;

      if (digest) {
        const expected = `sha-256=:${createHash("sha256").update(body).digest("base64")}:`;
        const a = Buffer.from(digest, "utf8");
        const b = Buffer.from(expected, "utf8");
        if (a.length !== b.length || !timingSafeEqual(a, b)) return false;
      } else if (body.length <= MAX_DIGEST_BODY_BYTES) {
        return false;
      }

      const p5: Array<[string, string]> = [];
      const rawHeaders = req.raw?.rawHeaders;
      if (Array.isArray(rawHeaders) && rawHeaders.length > 0) {
        for (let i = 0; i < rawHeaders.length; i += 2) {
          const low = (rawHeaders[i] ?? "").toLowerCase();
          if (!low.startsWith("x-plat5-") || low === HEADER_SIGNATURE) continue;
          p5.push([low, rawHeaders[i + 1] ?? ""]);
        }
      } else {
        for (const [name, val] of Object.entries(req.headers)) {
          const low = name.toLowerCase();
          if (!low.startsWith("x-plat5-") || low === HEADER_SIGNATURE || val === undefined) continue;
          for (const v of Array.isArray(val) ? val : [val]) p5.push([low, v]);
        }
      }
      p5.sort(
        (a, b) =>
          Buffer.compare(Buffer.from(a[0], "utf8"), Buffer.from(b[0], "utf8")) ||
          Buffer.compare(Buffer.from(a[1], "utf8"), Buffer.from(b[1], "utf8")),
      );

      const lines = [
        "v2", plane, kid, String(ts), authority, req.method.toUpperCase(), req.url, reqId, digest,
        ...p5.map(([k, v]) => `${k}:${v}`),
        "",
      ];
      return verify(null, Buffer.from(lines.join("\n"), "utf8"), pub, sig);
    },
  };
}

export function registerSignatureHook(app: FastifyInstance, verifier: SignatureVerifier | null): void {
  if (!verifier || (!verifier.enabled() && !verifier.requireSignature())) return;
  app.addHook("preParsing", async (req, reply, payload) => {
    if (req.url.startsWith("/health/")) return payload;
    const decision = verifier.precheck(req);
    if (decision === "skip") return payload;
    if (decision === "reject") {
      reply.code(401).send(errorEnvelope(errUnauthorized(), firstHeader(req, "x-request-id")));
      return reply;
    }
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of payload) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > MAX_BODY_BYTES) throw errPayloadTooLarge();
      chunks.push(buf);
    }
    const rawBody = Buffer.concat(chunks, total);
    if (!verifier.verify(req, rawBody)) {
      reply.code(401).send(errorEnvelope(errUnauthorized(), firstHeader(req, "x-request-id")));
      return reply;
    }
    return Readable.from(rawBody.length > 0 ? [rawBody] : []);
  });
}
