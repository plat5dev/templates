import { describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { apiFetch, ApiError, networkApiError, parseApiErrorResponse, setUnauthorizedHandler } from "../src/api/client"
import { buildEndSessionUrl, revokeToken } from "../src/auth/logout"
import { safeReturnTo } from "../src/auth/returnTo"
import { resolveConfig } from "../src/config"

describe("safeReturnTo", () => {
  const origin = "https://console.example.com"

  test("rejects open redirects, backslashes, control chars, and whitespace padding", () => {
    for (const bad of [
      "//evil.com",
      "//evil.com/path",
      "/\\evil.com",
      "/foo\\bar",
      "https://evil.com",
      "https://console.example.com/orgs",
      "javascript:alert(1)",
      "/orgs\r\nSet-Cookie: a=b",
      "/orgs\u0000",
      " /orgs",
      "/orgs ",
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
    const body = JSON.stringify({
      error: {
        type: "invalid_request_error",
        code: "VALIDATION_ERROR",
        message: "Request validation failed.",
        request_id: "req_123",
        details: { fields: [{ path: "display_name", message: "must not be empty" }] },
      },
    })
    const err = parseApiErrorResponse(422, "Unprocessable Entity", body, "hdr_fallback")
    expect(err).toBeInstanceOf(ApiError)
    expect(err.status).toBe(422)
    expect(err.code).toBe("VALIDATION_ERROR")
    expect(err.requestId).toBe("req_123")
    expect(err.fieldErrors).toEqual([{ path: "display_name", message: "must not be empty" }])

    const fallbackErr = parseApiErrorResponse(500, "Internal Server Error", "boom", "hdr_999")
    expect(fallbackErr.requestId).toBe("hdr_999")
  })

  test("invokes unauthorized handler on 401 and normalizes network errors", async () => {
    let unauthorizedCalls = 0
    setUnauthorizedHandler(() => {
      unauthorizedCalls += 1
    })
    const origFetch = globalThis.fetch
    try {
      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ error: { code: "UNAUTHORIZED", message: "expired", request_id: "req_401" } }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        })) as unknown as typeof fetch

      await expect(apiFetch("/user")).rejects.toMatchObject({
        status: 401,
        requestId: "req_401",
      })
      expect(unauthorizedCalls).toBe(1)

      globalThis.fetch = (async () => {
        throw new TypeError("Failed to fetch")
      }) as unknown as typeof fetch

      await expect(apiFetch("/user")).rejects.toMatchObject({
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
    const { missingSettings, config } = resolveConfig({ dev: false, runtime: {}, env: {}, origin: "https://app.example.com" })
    expect(missingSettings).toEqual(["GATEWAY_URL", "AUTH_ISSUER", "AUTH_CLIENT_ID"])
    expect(config.gatewayUrl).toBe("")
    expect(config.authScopes).toBe("openid email")
  })

  test("uses localhost defaults only in DEV and prioritizes runtime over VITE_*", () => {
    const devRes = resolveConfig({ dev: true, runtime: {}, env: {}, origin: "http://localhost:3001" })
    expect(devRes.missingSettings).toEqual([])
    expect(devRes.config.gatewayUrl).toBe("http://localhost:5400")
    expect(devRes.config.authScopes).toBe("openid email")

    const prodRes = resolveConfig({
      dev: false,
      runtime: { gatewayUrl: "https://runtime.example.com/", authScopes: "openid profile email" },
      env: {
        VITE_GATEWAY_URL: "https://build.example.com",
        VITE_AUTH_ISSUER: "https://idp.example.com",
        VITE_AUTH_CLIENT_ID: "cid_1",
      },
    })
    expect(prodRes.missingSettings).toEqual([])
    expect(prodRes.config.gatewayUrl).toBe("https://runtime.example.com")
    expect(prodRes.config.authScopes).toBe("openid profile email")
  })
})

describe("logout helpers and config.sh escaping", () => {
  test("builds end_session URL and posts RFC 7009 revocation", async () => {
    const url = buildEndSessionUrl("https://idp.example.com/logout", {
      idToken: "id_tok",
      postLogoutRedirectUri: "https://app.example.com",
      clientId: "plat5",
    })
    expect(url).toContain("id_token_hint=id_tok")
    expect(url).toContain("post_logout_redirect_uri=https%3A%2F%2Fapp.example.com")
    expect(buildEndSessionUrl("javascript:alert(1)", { postLogoutRedirectUri: "https://app.example.com" })).toBeNull()

    let capturedBody = ""
    await revokeToken("https://idp.example.com/revoke", "rt_123", "refresh_token", "plat5", (async (_u, init) => {
      capturedBody = String(init?.body ?? "")
      return new Response(null, { status: 200 })
    }) as unknown as typeof fetch)
    expect(capturedBody).toBe("token=rt_123&token_type_hint=refresh_token&client_id=plat5")
  })

  test("docker/config.sh escapes quotes, backslashes, newlines, CRs, and </script>", () => {
    const dir = mkdtempSync(join(tmpdir(), "plat5-cfg-"))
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
      const win: { __PLAT5_WEB_CONFIG__?: { gatewayUrl?: string } } = {}
      new Function("window", js)(win)
      expect(win.__PLAT5_WEB_CONFIG__?.gatewayUrl).toBe(nasty)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
