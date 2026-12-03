// Authorization code + PKCE against the operator IdP. Public client, no secret.
import * as oauth from "oauth4webapi"
import { config } from "../config"
import { buildEndSessionUrl, revokeToken } from "./logout"
import { safeReturnTo } from "./returnTo"
import { clearSession, readSession, writeSession, type Session } from "./session"

export { buildEndSessionUrl, revokeToken, safeReturnTo }

const client: oauth.Client = { client_id: config.clientId }
const clientAuth = oauth.None()

function buildIssuerConfig() {
  const issuer = new URL(config.issuer)
  // oauth4webapi refuses plain http. Allow it for an IdP on this machine only.
  const local = issuer.protocol === "http:" && ["localhost", "127.0.0.1"].includes(issuer.hostname)
  const httpOptions = local ? { [oauth.allowInsecureRequests]: true } : {}
  return { issuer, httpOptions }
}

type IssuerConfig = ReturnType<typeof buildIssuerConfig>
let cachedIssuer: IssuerConfig | undefined

function issuerConfig(): IssuerConfig {
  return (cachedIssuer ??= buildIssuerConfig())
}

// oidc: the IdP published OIDC discovery, so the token response carries an ID token
// and the nonce is checked.
type Discovered = { as: oauth.AuthorizationServer; oidc: boolean }

let server: Promise<Discovered> | undefined

async function discoverAs(algorithm: "oidc" | "oauth2"): Promise<Discovered> {
  const { issuer, httpOptions } = issuerConfig()
  const res = await oauth.discoveryRequest(issuer, { ...httpOptions, algorithm })
  return { as: await oauth.processDiscoveryResponse(issuer, res), oidc: algorithm === "oidc" }
}

// OIDC discovery, else OAuth 2.0 metadata (RFC 8414) for IdPs that only publish that,
// such as Plat5 Auth.
async function discover(): Promise<Discovered> {
  try {
    return await discoverAs("oidc")
  } catch (err) {
    try {
      return await discoverAs("oauth2")
    } catch {
      throw err
    }
  }
}

function authorizationServer(): Promise<Discovered> {
  server ??= discover().catch((err: unknown) => {
    server = undefined
    throw err
  })
  return server
}

type PendingLogin = { state: string; nonce: string; verifier: string; returnTo: string }

const PENDING = "operator-console.login"

export async function login(returnTo: string): Promise<void> {
  const { as } = await authorizationServer()
  if (!as.authorization_endpoint) throw new Error("IdP has no authorization_endpoint")
  const pending: PendingLogin = {
    state: oauth.generateRandomState(),
    nonce: oauth.generateRandomNonce(),
    verifier: oauth.generateRandomCodeVerifier(),
    returnTo: safeReturnTo(returnTo),
  }
  sessionStorage.setItem(PENDING, JSON.stringify(pending))

  const url = new URL(as.authorization_endpoint)
  url.searchParams.set("client_id", config.clientId)
  url.searchParams.set("redirect_uri", config.redirectUri)
  url.searchParams.set("response_type", "code")
  url.searchParams.set("scope", config.scopes)
  url.searchParams.set("state", pending.state)
  url.searchParams.set("nonce", pending.nonce)
  url.searchParams.set("code_challenge", await oauth.calculatePKCECodeChallenge(pending.verifier))
  url.searchParams.set("code_challenge_method", "S256")
  if (config.audience) url.searchParams.set("audience", config.audience)
  window.location.assign(url)
}

/**
 * Signs out cleanly: clears sessionStorage immediately, performs best-effort
 * RFC 7009 token revocation when `revocation_endpoint` is discovered, and
 * redirects to OIDC `end_session_endpoint` when advertised.
 */
export async function logoutSession(): Promise<void> {
  const current = readSession()
  clearSession()
  if (typeof sessionStorage !== "undefined") {
    sessionStorage.removeItem(PENDING)
  }

  let as: oauth.AuthorizationServer | undefined
  try {
    as = (await authorizationServer()).as
  } catch {
    return
  }

  const revocationEndpoint =
    typeof as.revocation_endpoint === "string" ? as.revocation_endpoint : undefined
  if (revocationEndpoint && current) {
    await Promise.allSettled([
      revokeToken(revocationEndpoint, current.refreshToken, "refresh_token", config.clientId),
      revokeToken(revocationEndpoint, current.accessToken, "access_token", config.clientId),
    ])
  }

  const endSessionEndpoint =
    typeof as.end_session_endpoint === "string" ? as.end_session_endpoint : undefined
  const logoutUrl = buildEndSessionUrl(endSessionEndpoint, {
    idToken: current?.idToken,
    postLogoutRedirectUri: window.location.origin,
    clientId: config.clientId,
  })
  if (logoutUrl) {
    window.location.assign(logoutUrl)
  }
}

// One exchange per callback URL. A code is single use.
const exchanges = new Map<string, Promise<string>>()

export function completeLogin(callbackUrl: string): Promise<string> {
  let p = exchanges.get(callbackUrl)
  if (!p) {
    p = exchange(new URL(callbackUrl))
    exchanges.set(callbackUrl, p)
  }
  return p
}

async function exchange(callbackUrl: URL): Promise<string> {
  const raw = sessionStorage.getItem(PENDING)
  sessionStorage.removeItem(PENDING)
  if (!raw) throw new Error("No sign-in in progress in this tab. Start again.")
  const pending = JSON.parse(raw) as PendingLogin

  const { httpOptions } = issuerConfig()
  const { as, oidc } = await authorizationServer()
  const params = oauth.validateAuthResponse(as, client, callbackUrl, pending.state)
  const res = await oauth.authorizationCodeGrantRequest(
    as,
    client,
    clientAuth,
    params,
    config.redirectUri,
    pending.verifier,
    httpOptions,
  )
  // An OIDC IdP returns an ID token when openid scope is requested. A plain OAuth IdP does not.
  const expectIdToken = oidc && config.scopes.split(/\s+/).includes("openid")
  const result = await oauth.processAuthorizationCodeResponse(
    as,
    client,
    res,
    expectIdToken ? { expectedNonce: pending.nonce, requireIdToken: true } : undefined,
  )
  const who = oauth.getValidatedIdTokenClaims(result) ?? accessTokenClaims(result.access_token)

  const session: Session = {
    accessToken: result.access_token,
    refreshToken: result.refresh_token,
    idToken: result.id_token,
    // No expires_in means unknown. Assume an hour; the gateway's 401 is the real answer.
    expiresAt: Date.now() + (result.expires_in ?? 3600) * 1000,
    sub: typeof who.sub === "string" ? who.sub : "",
    email: stringClaim(who, "email"),
    name: stringClaim(who, "name"),
  }
  writeSession(session)
  return safeReturnTo(pending.returnTo)
}

// Without an ID token, the name in the header comes from the access token's claims.
// Display only: unverified here, and the gateway verifies the token on every call.
function accessTokenClaims(token: string): Record<string, unknown> {
  try {
    const payload = token.split(".")[1]
    if (!payload) return {}
    const json = atob(payload.replace(/-/g, "+").replace(/_/g, "/"))
    const claims = JSON.parse(json) as unknown
    return typeof claims === "object" && claims !== null ? (claims as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

// A claim at the top level, else nested under a properties object (for IdPs that wrap subject attributes).
function stringClaim(claims: Record<string, unknown>, name: string): string | null {
  const top = claims[name]
  if (typeof top === "string") return top
  const props = claims.properties
  if (typeof props === "object" && props !== null) {
    const nested = (props as Record<string, unknown>)[name]
    if (typeof nested === "string") return nested
  }
  return null
}
