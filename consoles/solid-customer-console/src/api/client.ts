import { config } from "../config"
import type { ApiErrorBody } from "./types"

export type FieldError = {
  path: string
  message: string
}

/** Extracts `details.fields` validation errors from a Plat5 error envelope. */
export function extractFieldErrors(body: unknown): FieldError[] {
  const details = (body as { error?: { details?: unknown } } | null)?.error?.details
  if (!details || typeof details !== "object") return []
  const fields = (details as { fields?: unknown }).fields
  if (Array.isArray(fields)) {
    const out: FieldError[] = []
    for (const item of fields) {
      if (typeof item === "string" && item.trim()) {
        out.push({ path: "", message: item.trim() })
      } else if (item && typeof item === "object") {
        const rec = item as { path?: unknown; field?: unknown; message?: unknown }
        const path =
          typeof rec.path === "string" ? rec.path : typeof rec.field === "string" ? rec.field : ""
        const message = typeof rec.message === "string" ? rec.message : ""
        if (path || message) out.push({ path, message: message || `Invalid value for ${path}` })
      }
    }
    return out
  }
  if (fields && typeof fields === "object") {
    return Object.entries(fields as Record<string, unknown>).map(([path, val]) => ({
      path,
      message: Array.isArray(val) ? val.map(String).join(", ") : String(val),
    }))
  }
  return []
}

export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly requestId: string | null
  readonly body: ApiErrorBody | null
  readonly fieldErrors: readonly FieldError[]

  constructor(
    status: number,
    message: string,
    code = "UNKNOWN",
    requestId: string | null = null,
    body: ApiErrorBody | null = null,
    options?: ErrorOptions,
  ) {
    super(message, options)
    this.name = "ApiError"
    this.status = status
    this.code = code
    this.requestId = requestId
    this.body = body
    this.fieldErrors = extractFieldErrors(body)
  }

  get isNetworkError(): boolean {
    return this.status === 0 && this.code === "NETWORK_ERROR"
  }

  /**
   * On a 403: the permissions any one of which would have worked. A route open to
   * any member of the tree answers `"any_member"`, which names none.
   */
  get requiredPermissions(): string[] {
    const details = this.body?.error.details as { permissions?: string[] | "any_member" } | null | undefined
    const required = details?.permissions
    return Array.isArray(required) ? required : []
  }
}

/** Builds an ApiError from a non-2xx HTTP response body and `X-Request-ID` header. */
export function parseApiErrorResponse(
  status: number,
  statusText: string,
  text: string,
  headerRequestId: string | null = null,
): ApiError {
  let data: unknown = null
  if (text) {
    try {
      data = JSON.parse(text)
    } catch {
      data = null
    }
  }
  const err = data as ApiErrorBody | null
  const requestId = err?.error?.request_id ?? headerRequestId
  if (status === 401) {
    return new ApiError(
      401,
      "Your session has expired. Please sign in again.",
      err?.error?.code || "UNAUTHORIZED",
      requestId,
      err?.error ? err : null,
    )
  }
  if (err?.error) {
    return new ApiError(
      status,
      err.error.message || statusText || `HTTP ${status}`,
      err.error.code || "UNKNOWN",
      requestId,
      err,
    )
  }
  return new ApiError(status, text || statusText || `HTTP ${status}`, "HTTP_ERROR", headerRequestId)
}

/** Converts a browser `fetch` network error into a friendly, user-readable `ApiError`. */
export function networkApiError(cause: unknown, offline = typeof navigator !== "undefined" && navigator.onLine === false): ApiError {
  const message = offline
    ? "You appear to be offline. Check your internet connection and try again."
    : "Unable to reach the server. Check your connection or try again in a moment."
  return new ApiError(0, message, "NETWORK_ERROR", null, null, { cause })
}

/** Whether `err` is the API's error with this `code` (`errors.md` in Plat5's reference). */
export function hasCode(err: unknown, code: string): err is ApiError {
  return err instanceof ApiError && err.code === code
}

/**
 * Whether a redeem was refused by the invite itself, so trying it again can't work:
 * an unknown token (404), or one that's redeemed, revoked, expired or whose node is
 * deleted (409 `INVITE_NOT_REDEEMABLE`).
 */
export function inviteRefused(err: unknown): err is ApiError {
  return err instanceof ApiError && (err.status === 404 || err.code === "INVITE_NOT_REDEEMABLE")
}

export type TokenProvider = () => Promise<string | null>

/** `bearer` sends that credential instead of the person's sign-in token. */
export type ApiFetchInit = RequestInit & { bearer?: string }

let getAccessToken: TokenProvider = async () => null
let onUnauthorized: () => void = () => {}

export function setTokenProvider(provider: TokenProvider): void {
  getAccessToken = provider
}

export function setUnauthorizedHandler(fn: () => void): void {
  onUnauthorized = fn
}

/** Calls the gateway with `Authorization: Bearer`: the sign-in token, or `bearer`. */
export async function apiFetch<T>(path: string, init: ApiFetchInit = {}): Promise<T> {
  const { bearer, ...fetchInit } = init
  const headers = new Headers(fetchInit.headers)
  if (!headers.has("Accept")) headers.set("Accept", "application/json")
  if (fetchInit.body !== undefined && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json")
  }

  const token = bearer ?? (await getAccessToken())
  if (token) headers.set("Authorization", `Bearer ${token}`)

  let res: Response
  try {
    res = await fetch(`${config.gatewayUrl}${path}`, {
      ...fetchInit,
      headers,
    })
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err
    throw networkApiError(err)
  }

  if (res.status === 204) {
    return undefined as T
  }

  const text = await res.text()
  if (!res.ok) {
    const apiErr = parseApiErrorResponse(res.status, res.statusText, text, res.headers.get("X-Request-ID"))
    if (res.status === 401 && !bearer) onUnauthorized()
    throw apiErr
  }

  if (!text) return undefined as T
  try {
    return JSON.parse(text) as T
  } catch {
    return null as T
  }
}

/**
 * Every item of a paginated list, page by page. A filtered page can be short with
 * `has_more: true`, so it walks until `has_more` is false.
 */
export async function listAll<T extends { id: string }>(path: string, key: string): Promise<T[]> {
  const items: T[] = []
  const sep = path.includes("?") ? "&" : "?"
  let after: string | undefined
  for (;;) {
    const q = new URLSearchParams({ limit: "100" })
    if (after) q.set("starting_after", after)
    const page = await apiFetch<Record<string, T[]> & { has_more: boolean }>(`${path}${sep}${q}`)
    const list = page[key] ?? []
    items.push(...list)
    if (!page.has_more || list.length === 0) return items
    after = list[list.length - 1]!.id
  }
}
