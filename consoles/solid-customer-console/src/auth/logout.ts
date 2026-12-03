function parseAllowedEndpoint(raw: string | undefined): URL | null {
  if (!raw) return null
  try {
    const url = new URL(raw)
    if (url.protocol === "https:") return url
    if (url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1")) {
      return url
    }
    return null
  } catch {
    return null
  }
}

/**
 * Builds an OIDC RP-Initiated Logout redirect URL (`end_session_endpoint`) when
 * advertised by discovery. Returns null when absent or invalid.
 */
export function buildEndSessionUrl(
  endSessionEndpoint: string | undefined,
  opts: { idToken?: string; postLogoutRedirectUri: string; clientId?: string },
): string | null {
  const url = parseAllowedEndpoint(endSessionEndpoint)
  if (!url) return null
  url.searchParams.set("post_logout_redirect_uri", opts.postLogoutRedirectUri)
  if (opts.idToken) url.searchParams.set("id_token_hint", opts.idToken)
  if (opts.clientId) url.searchParams.set("client_id", opts.clientId)
  return url.toString()
}

/**
 * Best-effort RFC 7009 token revocation for public PKCE clients.
 * Swallows network/IdP errors so sign-out never gets blocked.
 */
export async function revokeToken(
  revocationEndpoint: string | undefined,
  token: string | undefined,
  tokenTypeHint: "access_token" | "refresh_token",
  clientId: string,
  fetchFn: typeof fetch = fetch,
): Promise<void> {
  if (!token) return
  const url = parseAllowedEndpoint(revocationEndpoint)
  if (!url) return

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 3000)
  try {
    const body = new URLSearchParams({
      token,
      token_type_hint: tokenTypeHint,
      client_id: clientId,
    })
    await fetchFn(url.toString(), {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
      signal: controller.signal,
    })
  } catch {
    // Best-effort revocation: ignore network or IdP failures during sign-out.
  } finally {
    clearTimeout(timer)
  }
}
