import {
  createHash,
  createPublicKey,
  timingSafeEqual,
  verify,
  type KeyObject,
} from "node:crypto";
import { Data, Effect } from "effect";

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

export function extractPlat5Context(req: Request): Plat5Context {
  const get = (k: string) => (req.headers.get(k) ?? "").trim();
  return {
    userId: get("x-plat5-user-id"),
    memberId: get("x-plat5-member-id"),
    orgId: get("x-plat5-organization-id"),
    projectId: get("x-plat5-project-id"),
    operatorId: get("x-plat5-operator-id"),
    requestId: get("x-request-id"),
  };
}

export class Plat5Error extends Data.TaggedError("Plat5Error")<{
  readonly status: number;
  readonly type: string;
  readonly code: string;
  readonly message: string;
  readonly details?: unknown;
}> {}

export const errInvalidRequest = (message = "Malformed request.") =>
  new Plat5Error({ status: 400, type: "invalid_request_error", code: "INVALID_REQUEST", message });
export const errUnauthorized = (reason = "invalid_upstream_signature") =>
  new Plat5Error({
    status: 401,
    type: "invalid_request_error",
    code: "UNAUTHORIZED",
    message: "Authentication required.",
    details: { reason },
  });
export const errNotFound = () =>
  new Plat5Error({ status: 404, type: "invalid_request_error", code: "NOT_FOUND", message: "Resource not found." });
export const errPayloadTooLarge = () =>
  new Plat5Error({ status: 413, type: "invalid_request_error", code: "PAYLOAD_TOO_LARGE", message: "Request body is too large." });
export const errValidation = (path: string, message = "Invalid request parameters.") =>
  new Plat5Error({
    status: 422,
    type: "invalid_request_error",
    code: "VALIDATION_ERROR",
    message,
    details: { fields: [{ path, message }] },
  });
export const errInternal = () =>
  new Plat5Error({ status: 500, type: "api_error", code: "INTERNAL_ERROR", message: "An unexpected error occurred." });

export function errorResponse(err: Plat5Error, requestId: string): Response {
  return Response.json(
    {
      error: {
        type: err.type,
        code: err.code,
        message: err.message,
        request_id: requestId || null,
        details: err.details ?? null,
      },
    },
    { status: err.status },
  );
}

export function buildAuditHeaders(opts: { createdId?: string; details?: Record<string, unknown> }): Record<string, string> {
  const headers: Record<string, string> = {};
  if (opts.createdId) headers[HEADER_AUDIT_CREATED] = opts.createdId;
  if (opts.details && Object.keys(opts.details).length > 0) {
    const ascii = JSON.stringify(opts.details).replace(/[^\x20-\x7e]/g, (ch) =>
      `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`,
    );
    if (Buffer.byteLength(ascii, "utf8") <= MAX_AUDIT_BYTES) {
      headers[HEADER_AUDIT_DETAILS] = ascii;
    }
  }
  return headers;
}

export type PrecheckDecision = "skip" | "verify" | "reject";

export interface SignatureVerifier {
  enabled(): boolean;
  requireSignature(): boolean;
  precheck(req: Request): PrecheckDecision;
  verify(req: Request, body: Buffer): boolean;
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

  function parseRequestMeta(req: Request) {
    const raw = (req.headers.get(HEADER_SIGNATURE) ?? "").trim();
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
    if (!Number.isSafeInteger(ts) || ts <= 0 || Math.abs(nowSec() - ts) > MAX_SKEW_SEC) return null;

    const url = new URL(req.url);
    const authority = (req.headers.get("host") ?? url.host).trim().toLowerCase();
    if (!authority || (authorities.size > 0 && !authorities.has(authority))) return null;

    const digestRaw = req.headers.get(HEADER_CONTENT_DIGEST);
    if (digestRaw !== null && digestRaw.includes(",")) return null;
    const digest = (digestRaw ?? "").trim();

    return { plane, kid, ts, sig, pub, url, authority, digest };
  }

  return {
    enabled: isEnabled,
    requireSignature: () => requireSig,
    setNow: (fn) => { nowSec = fn; },
    precheck(req) {
      if (!isEnabled()) {
        return requireSig ? "reject" : "skip";
      }
      if (!req.headers.has(HEADER_SIGNATURE)) {
        return requireSig ? "reject" : "skip";
      }
      return parseRequestMeta(req) ? "verify" : "reject";
    },
    verify(req, body) {
      if (!isEnabled()) return !requireSig;
      if (!req.headers.has(HEADER_SIGNATURE)) return !requireSig;

      const meta = parseRequestMeta(req);
      if (!meta) return false;
      const { plane, kid, ts, sig, pub, url, authority, digest } = meta;

      if (digest) {
        const expected = `sha-256=:${createHash("sha256").update(body).digest("base64")}:`;
        const a = Buffer.from(digest, "utf8");
        const b = Buffer.from(expected, "utf8");
        if (a.length !== b.length || !timingSafeEqual(a, b)) return false;
      } else if (body.length <= MAX_DIGEST_BODY_BYTES) {
        return false;
      }

      // Fetch Headers combines duplicate wire headers with ", " (and only exposes getAll for
      // set-cookie). Plat5 gateways emit each X-Plat5-* header once, so any injected duplicate
      // changes the combined value and fails Ed25519 verification; we preserve commas inside
      // single values such as X-Plat5-Operator-Reason and sort by UTF-8 byte order.
      const p5: Array<[string, string]> = [];
      req.headers.forEach((value, name) => {
        const low = name.toLowerCase();
        if (low.startsWith("x-plat5-") && low !== HEADER_SIGNATURE) p5.push([low, value]);
      });
      p5.sort(
        (a, b) =>
          Buffer.compare(Buffer.from(a[0], "utf8"), Buffer.from(b[0], "utf8")) ||
          Buffer.compare(Buffer.from(a[1], "utf8"), Buffer.from(b[1], "utf8")),
      );

      const reqId = req.headers.get("x-request-id") ?? "";
      const lines = [
        "v2", plane, kid, String(ts), authority, req.method.toUpperCase(),
        `${url.pathname}${url.search}`, reqId, digest,
        ...p5.map(([k, v]) => `${k}:${v}`),
        "",
      ];
      return verify(null, Buffer.from(lines.join("\n"), "utf8"), pub, sig);
    },
  };
}

export function precheckRequest(req: Request, verifier: SignatureVerifier | null): PrecheckDecision {
  if (!verifier || new URL(req.url).pathname.startsWith("/health/")) {
    return "skip";
  }
  return verifier.precheck(req);
}

export function verifyRequestEffect(
  req: Request,
  rawBody: Buffer,
  verifier: SignatureVerifier | null,
): Effect.Effect<void, Plat5Error> {
  if (!verifier || new URL(req.url).pathname.startsWith("/health/")) {
    return Effect.void;
  }
  if (!verifier.enabled()) {
    return verifier.requireSignature() ? Effect.fail(errUnauthorized()) : Effect.void;
  }
  return verifier.verify(req, rawBody) ? Effect.void : Effect.fail(errUnauthorized());
}
