import * as oauth from "oauth4webapi"
import { config } from "../config"

const STORAGE_KEY = "plat5.customer-console.tokens"
const PKCE_KEY = "plat5.customer-console.pkce"
/** Origin sessionStorage map: OAuth CSRF `state` -> invite token. */
const INVITE_BY_STATE_KEY = "plat5.customer-console.invite.by-state"

/** Customer console login query (`/login?invite=`). Not forwarded to Auth `/authorize`. */
export const INVITE_QUERY = "invite"

/**
 * First-party cookie for the pending invite token.
 * Covers already-had-a-tab; the state-keyed stash covers PKCE / ITP.
 */
export const INVITE_COOKIE = "plat5_customer_console_invite"

const INVITE_COOKIE_MAX_AGE = 60 * 60 * 24 * 7

export type TokenSet = {
  access_token: string
  refresh_token?: string
  expires_at: number
}

type PkceState = {
  state: string
  nonce: string
  verifier: string
  returnTo: string
}

const client: oauth.Client = { client_id: config.authClientId }
const clientAuth = oauth.None()

function buildIssuerConfig() {
  const issuer = new URL(config.authIssuer)
  // oauth4webapi refuses plain http. Allow it for a local dev IdP only.
  const local = issuer.protocol === "http:" && ["localhost", "127.0.0.1"].includes(issuer.hostname)
  const httpOptions = local ? { [oauth.allowInsecureRequests]: true } : {}
  return { issuer, httpOptions }
}

type IssuerConfig = ReturnType<typeof buildIssuerConfig>
let cachedIssuer: IssuerConfig | undefined

function issuerConfig(): IssuerConfig {
  return (cachedIssuer ??= buildIssuerConfig())
}

type Discovered = { as: oauth.AuthorizationServer; oidc: boolean }
let serverPromise: Promise<Discovered> | undefined

async function discoverAs(algorithm: "oidc" | "oauth2"): Promise<Discovered> {
  const { issuer, httpOptions } = issuerConfig()
  const res = await oauth.discoveryRequest(issuer, { ...httpOptions, algorithm })
  return { as: await oauth.processDiscoveryResponse(issuer, res), oidc: algorithm === "oidc" }
}

// OIDC Discovery, falling back to OAuth 2.0 Authorization Server Metadata (RFC 8414)
// for IdPs that only publish RFC 8414 metadata (such as Plat5 Auth).
async function discover(): Promise<Discovered> {
  try {
    return await discoverAs("oidc")
  } catch (oidcErr) {
    try {
      return await discoverAs("oauth2")
    } catch (oauth2Err) {
      const msg = (e: unknown) => (e instanceof Error ? e.message : String(e))
      throw new Error(`IdP discovery failed (oidc: ${msg(oidcErr)}; oauth2: ${msg(oauth2Err)})`, {
        cause: oauth2Err,
      })
    }
  }
}

function authorizationServer(): Promise<Discovered> {
  serverPromise ??= discover().catch((err: unknown) => {
    serverPromise = undefined
    throw err
  })
  return serverPromise
}

function loadTokens(): TokenSet | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    return JSON.parse(raw) as TokenSet
  } catch {
    return null
  }
}

function saveTokens(tokens: TokenSet | null): void {
  if (!tokens) {
    sessionStorage.removeItem(STORAGE_KEY)
    return
  }
  sessionStorage.setItem(STORAGE_KEY, JSON.stringify(tokens))
}

let sessionGeneration = 0

export function clearSession(): void {
  sessionGeneration += 1
  refreshInflight = null
  completeLoginInflight = null
  saveTokens(null)
  sessionStorage.removeItem(PKCE_KEY)
}

export function getStoredTokens(): TokenSet | null {
  return loadTokens()
}

/**
 * The signed-in person's IdP subject: the access token's subject claim (the
 * gateway's AUTH_SUBJECT_CLAIM). An org adds this person by it. Display only:
 * the token is not verified here.
 */
export function idpSubject(): string | null {
  const token = loadTokens()?.access_token
  const payload = token?.split(".")[1]
  if (!payload) return null
  try {
    const json = atob(payload.replace(/-/g, "+").replace(/_/g, "/"))
    let v: unknown = JSON.parse(json)
    for (const part of config.authSubjectClaim.split(".")) {
      v = v && typeof v === "object" ? (v as Record<string, unknown>)[part] : undefined
    }
    return typeof v === "string" ? v : null
  } catch {
    return null
  }
}

/**
 * Copy-link URL for an invite token.
 * Origin path so this tab can stash the token, then start its own PKCE.
 * Auth `/authorize` must not receive `invite=`.
 */
export function inviteAppUrl(token: string, origin = window.location.origin): string {
  const url = new URL("/login", origin)
  url.searchParams.set(INVITE_QUERY, token)
  return url.toString()
}

function setInviteCookie(token: string): void {
  const parts = [
    `${INVITE_COOKIE}=${encodeURIComponent(token)}`,
    "Path=/",
    "SameSite=Lax",
    `Max-Age=${INVITE_COOKIE_MAX_AGE}`,
  ]
  if (window.location.protocol === "https:") parts.push("Secure")
  document.cookie = parts.join("; ")
}

function peekInviteCookie(): string | null {
  const prefix = `${INVITE_COOKIE}=`
  for (const part of document.cookie.split("; ")) {
    if (!part.startsWith(prefix)) continue
    try {
      const trimmed = decodeURIComponent(part.slice(prefix.length)).trim()
      return trimmed || null
    } catch {
      return null
    }
  }
  return null
}

function clearInviteCookie(): void {
  const parts = [`${INVITE_COOKIE}=`, "Path=/", "Max-Age=0", "SameSite=Lax"]
  if (window.location.protocol === "https:") parts.push("Secure")
  document.cookie = parts.join("; ")
}

function loadInviteByState(): Record<string, string> {
  try {
    const raw = sessionStorage.getItem(INVITE_BY_STATE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {}
    }
    const out: Record<string, string> = {}
    for (const [state, token] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof token === "string" && token.trim()) out[state] = token.trim()
    }
    return out
  } catch {
    return {}
  }
}

function saveInviteByState(map: Record<string, string>): void {
  if (Object.keys(map).length === 0) {
    sessionStorage.removeItem(INVITE_BY_STATE_KEY)
    return
  }
  sessionStorage.setItem(INVITE_BY_STATE_KEY, JSON.stringify(map))
}

function stashInviteByState(state: string, token: string): void {
  const map = loadInviteByState()
  map[state] = token
  saveInviteByState(map)
}

function peekInviteByState(state: string): string | null {
  return loadInviteByState()[state] ?? null
}

/** Prefer the state-keyed stash (this PKCE), then the first-party cookie. */
export function peekStashedInvite(oauthState?: string | null): string | null {
  if (oauthState) {
    const byState = peekInviteByState(oauthState)
    if (byState) return byState
  }
  return peekInviteCookie()
}

/**
 * Read `?invite=`, persist the first-party cookie, and strip the query so a
 * later Referer to Auth cannot leak the token.
 */
export function captureInviteQuery(): string | null {
  const url = new URL(window.location.href)
  const fromQuery = url.searchParams.get(INVITE_QUERY)?.trim() || ""
  if (fromQuery) {
    setInviteCookie(fromQuery)
    url.searchParams.delete(INVITE_QUERY)
    const stripped = `${url.pathname}${url.search}${url.hash}`
    window.history.replaceState(window.history.state, "", stripped)
  }
  return fromQuery || peekInviteCookie()
}

/** Clear cookie + by-state stash: after a successful redeem, or one the invite itself refused. */
export function clearStashedInvite(oauthState?: string | null): void {
  clearInviteCookie()
  if (oauthState) {
    const map = loadInviteByState()
    delete map[oauthState]
    saveInviteByState(map)
    return
  }
  sessionStorage.removeItem(INVITE_BY_STATE_KEY)
}

export async function beginLogin(returnTo = "/"): Promise<void> {
  const { as } = await authorizationServer()
  if (!as.authorization_endpoint) {
    throw new Error("IdP discovery document has no authorization_endpoint")
  }
  const state = oauth.generateRandomState()
  const nonce = oauth.generateRandomNonce()
  const verifier = oauth.generateRandomCodeVerifier()
  const challenge = await oauth.calculatePKCECodeChallenge(verifier)
  const pkce: PkceState = { state, nonce, verifier, returnTo }
  sessionStorage.setItem(PKCE_KEY, JSON.stringify(pkce))

  // CSRF `state` stays a nonce. Key the invite by that state on this origin.
  // Never put the token in OAuth `state` or on `/authorize`.
  const invite = peekInviteCookie()
  if (invite) {
    stashInviteByState(state, invite)
  }

  const url = new URL(as.authorization_endpoint)
  url.searchParams.set("client_id", config.authClientId)
  url.searchParams.set("redirect_uri", config.authRedirectUri)
  url.searchParams.set("response_type", "code")
  url.searchParams.set("scope", config.authScopes)
  url.searchParams.set("state", state)
  url.searchParams.set("nonce", nonce)
  url.searchParams.set("code_challenge", challenge)
  url.searchParams.set("code_challenge_method", "S256")
  if (config.authAudience) {
    url.searchParams.set("audience", config.authAudience)
  }

  window.location.assign(url.toString())
}

/** One code exchange in flight at a time. */
let completeLoginInflight: Promise<string> | null = null

export function completeLogin(search: string): Promise<string> {
  if (!completeLoginInflight) {
    const p = completeLoginOnce(search).finally(() => {
      if (completeLoginInflight === p) completeLoginInflight = null
    })
    completeLoginInflight = p
  }
  return completeLoginInflight
}

async function completeLoginOnce(search: string): Promise<string> {
  const existing = loadTokens()
  if (existing && !sessionStorage.getItem(PKCE_KEY)) {
    return "/"
  }

  const raw = sessionStorage.getItem(PKCE_KEY)
  if (!raw) throw new Error("Missing PKCE state (try signing in again)")
  const pkce = JSON.parse(raw) as PkceState

  const { httpOptions } = issuerConfig()
  const { as, oidc } = await authorizationServer()
  const callbackUrl = new URL(search.startsWith("?") ? search : `?${search}`, config.authRedirectUri)
  const params = oauth.validateAuthResponse(as, client, callbackUrl, pkce.state)
  const res = await oauth.authorizationCodeGrantRequest(
    as,
    client,
    clientAuth,
    params,
    config.authRedirectUri,
    pkce.verifier,
    httpOptions,
  )

  const expectIdToken = oidc && config.authScopes.split(/\s+/).includes("openid")
  const result = await oauth.processAuthorizationCodeResponse(
    as,
    client,
    res,
    expectIdToken ? { expectedNonce: pkce.nonce, requireIdToken: true } : undefined,
  )

  const expiresIn = result.expires_in ?? 3600
  saveTokens({
    access_token: result.access_token,
    refresh_token: result.refresh_token,
    expires_at: computeExpiresAt(expiresIn),
  })
  sessionStorage.removeItem(PKCE_KEY)

  return pkce.returnTo || "/"
}

function computeExpiresAt(expiresIn: number): number {
  const bufferMs = expiresIn > 60 ? 30_000 : Math.floor((expiresIn * 1000) / 4)
  return Date.now() + expiresIn * 1000 - bufferMs
}

let refreshInflight: Promise<TokenSet> | null = null

async function refreshTokensOnce(refreshToken: string): Promise<TokenSet> {
  const gen = sessionGeneration
  const { httpOptions } = issuerConfig()
  const { as } = await authorizationServer()
  const res = await oauth.refreshTokenGrantRequest(as, client, clientAuth, refreshToken, httpOptions)
  let result: oauth.TokenEndpointResponse
  try {
    result = await oauth.processRefreshTokenResponse(as, client, res)
  } catch (err: unknown) {
    const isAuthRejection =
      err instanceof oauth.ResponseBodyError ||
      (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429)
    if (isAuthRejection) {
      if (gen === sessionGeneration) clearSession()
      throw new Error("Session expired — sign in again", { cause: err })
    }
    throw err
  }

  if (gen !== sessionGeneration) {
    throw new Error("Session cleared")
  }

  const expiresIn = result.expires_in ?? 3600
  const tokens: TokenSet = {
    access_token: result.access_token,
    refresh_token: result.refresh_token ?? refreshToken,
    expires_at: computeExpiresAt(expiresIn),
  }
  saveTokens(tokens)
  return tokens
}

function refreshTokens(refreshToken: string): Promise<TokenSet> {
  if (!refreshInflight) {
    const p = refreshTokensOnce(refreshToken).finally(() => {
      if (refreshInflight === p) refreshInflight = null
    })
    refreshInflight = p
  }
  return refreshInflight
}

export async function getAccessToken(): Promise<string | null> {
  let tokens = loadTokens()
  if (!tokens) return null

  if (Date.now() >= tokens.expires_at) {
    if (!tokens.refresh_token) {
      clearSession()
      return null
    }
    tokens = await refreshTokens(tokens.refresh_token)
  }

  return tokens.access_token
}

export function isLoggedIn(): boolean {
  return loadTokens() !== null
}
