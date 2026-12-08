import { describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { api, ApiError, networkApiError, parseApiErrorResponse, setUnauthorizedHandler } from "../src/api/client"
import { buildEndSessionUrl, revokeToken } from "../src/auth/logout"
import { safeReturnTo } from "../src/auth/returnTo"
import { resolveConfig } from "../src/config"

describe("safeReturnTo", () => {
  const origin = "https://ops.example.com"

  test("rejects open redirects, backslashes, control chars, and whitespace padding", () => {
    for (const bad of [
      "//evil.com",
      "//evil.com/nodes",
      "/\\evil.com",
      "/nodes\\bad",
      "https://evil.com",
      "https://ops.example.com/nodes",
      "javascript:alert(1)",
      "/nodes\r\nX-Inject: 1",
      "/nodes\u0000",
      " /nodes",
      "/nodes ",
      "",
      undefined,
      null,
    ]) {
      expect(safeReturnTo(bad, "/", origin)).toBe("/")
    }
  })

  test("accepts single-leading-slash same-origin paths", () => {
    expect(safeReturnTo("/", "/", origin)).toBe("/")
    expect(safeReturnTo("/orgs", "/", origin)).toBe("/orgs")
    expect(safeReturnTo("/orgs?tab=1#x", "/", origin)).toBe("/orgs?tab=1#x")
  })
})

describe("API error parsing and 401/network handling", () => {
  test("extracts request_id and details.fields from error envelopes", () => {
    const envelope = {
      error: {
        type: "invalid_request_error",
        code: "VALIDATION_ERROR",
        message: "Request validation failed.",
        request_id: "req_op_1",
        details: { fields: [{ path: "reason", message: "is required" }] },
      },
    }
    const err = parseApiErrorResponse(422, envelope, JSON.stringify(envelope), "hdr_fallback")
    expect(err).toBeInstanceOf(ApiError)
    expect(err.status).toBe(422)
    expect(err.code).toBe("VALIDATION_ERROR")
    expect(err.requestId).toBe("req_op_1")
    expect(err.fieldErrors).toEqual([{ path: "reason", message: "is required" }])

    const hdrOnly = parseApiErrorResponse(502, null, "bad gateway", "hdr_502")
    expect(hdrOnly.requestId).toBe("hdr_502")
  })

  test("invokes unauthorized handler on 401 and normalizes network errors", async () => {
    let unauthorizedCalls = 0
    setUnauthorizedHandler(() => {
      unauthorizedCalls += 1
    })
    const origFetch = globalThis.fetch
    try {
      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ error: { code: "UNAUTHORIZED", message: "expired", request_id: "req_op_401" } }), {
          status: 401,
          headers: { "Content-Type": "application/json", "X-Request-ID": "req_op_401" },
        })) as unknown as typeof fetch

      await expect(api("GET", "/services/identity/nodes")).rejects.toMatchObject({
        status: 401,
        requestId: "req_op_401",
      })
      expect(unauthorizedCalls).toBe(1)

      globalThis.fetch = (async () => {
        throw new TypeError("Failed to fetch")
      }) as unknown as typeof fetch

      await expect(api("GET", "/services/identity/nodes")).rejects.toMatchObject({
        status: 0,
        code: "NETWORK_ERROR",
        isNetworkError: true,
      })
      expect(networkApiError(new TypeError("Failed to fetch"), true).message).toContain("offline")
    } finally {
      globalThis.fetch = origFetch
      setUnauthorizedHandler(() => {})
    }
  })
})

describe("config resolution", () => {
  test("reports missing required settings when non-DEV and vars are absent", () => {
    const { missingSettings, config } = resolveConfig({ dev: false, runtime: {}, env: {}, origin: "https://ops.example.com" })
    expect(missingSettings).toEqual(["GATEWAY_URL", "AUTH_ISSUER", "AUTH_CLIENT_ID"])
    expect(config.gatewayUrl).toBe("")
    expect(config.scopes).toBe("openid email")
  })

  test("uses localhost defaults only in DEV and prioritizes runtime over VITE_*", () => {
    const devRes = resolveConfig({ dev: true, runtime: {}, env: {}, origin: "http://localhost:5412" })
    expect(devRes.missingSettings).toEqual([])
    expect(devRes.config.gatewayUrl).toBe("http://localhost:5410")
    expect(devRes.config.scopes).toBe("openid email")

    const prodRes = resolveConfig({
      dev: false,
      runtime: { gatewayUrl: "https://ops-gw.example.com/", scopes: "openid profile email" },
      env: {
        VITE_GATEWAY_URL: "https://build-gw.example.com",
        VITE_AUTH_ISSUER: "https://ops-idp.example.com",
        VITE_AUTH_CLIENT_ID: "operator-console",
      },
    })
    expect(prodRes.missingSettings).toEqual([])
    expect(prodRes.config.gatewayUrl).toBe("https://ops-gw.example.com")
    expect(prodRes.config.scopes).toBe("openid profile email")
  })
})

describe("logout helpers and config.sh escaping", () => {
  test("builds end_session URL and posts RFC 7009 revocation", async () => {
    const url = buildEndSessionUrl("https://ops-idp.example.com/logout", {
      idToken: "id_tok_op",
      postLogoutRedirectUri: "https://ops.example.com",
      clientId: "operator-console",
    })
    expect(url).toContain("id_token_hint=id_tok_op")
    expect(url).toContain("post_logout_redirect_uri=https%3A%2F%2Fops.example.com")
    expect(buildEndSessionUrl("http://evil.example.com/logout", { postLogoutRedirectUri: "https://ops.example.com" })).toBeNull()

    let capturedBody = ""
    await revokeToken("https://ops-idp.example.com/revoke", "at_123", "access_token", "operator-console", (async (_u, init) => {
      capturedBody = String(init?.body ?? "")
      return new Response(null, { status: 200 })
    }) as unknown as typeof fetch)
    expect(capturedBody).toBe("token=at_123&token_type_hint=access_token&client_id=operator-console")
  })

  test("docker/config.sh escapes quotes, backslashes, newlines, CRs, and </script>", () => {
    const dir = mkdtempSync(join(tmpdir(), "plat5-op-cfg-"))
    try {
      const outPath = join(dir, "config.js")
      const script = resolve(import.meta.dir, "../docker/config.sh")
      const nasty = 'https://a"b\\c\nd\re</script>'
      const proc = Bun.spawnSync(["sh", script], {
        env: { ...process.env, CONFIG_PATH: outPath, GATEWAY_URL: nasty },
      })
      expect(proc.exitCode).toBe(0)
      const js = readFileSync(outPath, "utf8")
      expect(js).not.toContain("</script>")
      const win: { __CONSOLE_CONFIG__?: { gatewayUrl?: string } } = {}
      new Function("window", js)(win)
      expect(win.__CONSOLE_CONFIG__?.gatewayUrl).toBe(nasty)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
