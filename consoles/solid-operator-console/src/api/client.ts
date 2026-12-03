// Every call goes to the operator gateway with the operator token. The path names the target.
import { readSession } from "../auth/session"
import { config } from "../config"

export type ErrorEnvelope = {
  error: {
    type: string
    code: string
    message: string
    request_id: string | null
    details?: unknown
  }
}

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
  readonly body: unknown
  readonly fieldErrors: readonly FieldError[]

  constructor(
    status: number,
    message: string,
    code: string,
    requestId: string | null,
    body: unknown,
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
}

/** Builds an ApiError from a non-2xx gateway response. */
export function parseApiErrorResponse(
  status: number,
  body: unknown,
  text: string,
  headerRequestId: string | null = null,
): ApiError {
  const env = (body as ErrorEnvelope | null)?.error
  const requestId = env?.request_id ?? headerRequestId
  if (status === 401) {
    return new ApiError(
      401,
      "Your session has expired. Please sign in again.",
      env?.code || "UNAUTHORIZED",
      requestId,
      body ?? text,
    )
  }
  return new ApiError(
    status,
    env?.message || text || `HTTP ${status}`,
    env?.code || "HTTP_ERROR",
    requestId,
    body ?? text,
  )
}

/** Converts a browser `fetch` network error into a friendly, user-readable `ApiError`. */
export function networkApiError(
  cause: unknown,
  offline = typeof navigator !== "undefined" && navigator.onLine === false,
): ApiError {
  const message = offline
    ? "You appear to be offline. Check your internet connection and try again."
    : `Unable to reach the operator gateway (${config.gatewayUrl || "configured URL"}). Confirm it is running and allows this origin in CORS_ALLOWED_ORIGINS.`
  return new ApiError(0, message, "NETWORK_ERROR", null, null, { cause })
}

/** Whether `err` is the API's error with this `code` (`errors.md` in Plat5's reference). */
export function hasCode(err: unknown, code: string): err is ApiError {
  return err instanceof ApiError && err.code === code
}

export type RawResponse = {
  status: number
  requestId: string | null
  headers: Headers
  body: unknown
  text: string
  ms: number
}

let onUnauthorized: () => void = () => {}

export function setUnauthorizedHandler(fn: () => void): void {
  onUnauthorized = fn
}

export type RequestOptions = {
  /** Member id sent in `X-Plat5-As-Member` on node-scoped routes. */
  asMember?: string | null
  /** Optional justification sent in `X-Plat5-Operator-Reason` (recorded in the operator log and passed to AuthZEN). */
  reason?: string | null
}

/** Sends one request and returns whatever came back. Never throws on HTTP status. */
export async function send(
  method: string,
  target: string,
  body?: unknown,
  opts?: RequestOptions,
): Promise<RawResponse> {
  const headers = new Headers({ Accept: "application/json" })
  const token = readSession()?.accessToken
  if (token) headers.set("Authorization", `Bearer ${token}`)
  if (opts?.asMember) headers.set("X-Plat5-As-Member", opts.asMember)
  if (opts?.reason) headers.set("X-Plat5-Operator-Reason", opts.reason)
  let payload: string | undefined
  if (body !== undefined) {
    headers.set("Content-Type", "application/json")
    payload = typeof body === "string" ? body : JSON.stringify(body)
  }

  const start = performance.now()
  let res: Response
  try {
    res = await fetch(`${config.gatewayUrl}${target}`, { method, headers, body: payload })
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err
    throw networkApiError(err)
  }
  const text = await res.text()
  const ms = Math.round(performance.now() - start)

  let parsed: unknown = null
  if (text) {
    try {
      parsed = JSON.parse(text)
    } catch {
      parsed = null
    }
  }
  if (res.status === 401) onUnauthorized()
  return { status: res.status, requestId: res.headers.get("X-Request-ID"), headers: res.headers, body: parsed, text, ms }
}

/** Sends one request and returns the JSON body. Non-2xx throws ApiError. */
export async function api<T>(
  method: string,
  target: string,
  body?: unknown,
  opts?: RequestOptions,
): Promise<T> {
  const res = await send(method, target, body, opts)
  if (res.status >= 200 && res.status < 300) return res.body as T
  throw parseApiErrorResponse(res.status, res.body, res.text, res.requestId)
}

/** Builds a path with every interpolated value encoded as one segment. */
export function path(strings: TemplateStringsArray, ...values: string[]): string {
  return strings.reduce((out, s, i) => out + s + (i < values.length ? encodeURIComponent(values[i]!) : ""), "")
}

/** Appends `starting_after` cursor parameter to a gateway path. */
export function withCursor(target: string, after?: string): string {
  if (!after) return target
  const sep = target.includes("?") ? "&" : "?"
  return `${target}${sep}starting_after=${encodeURIComponent(after)}`
}
