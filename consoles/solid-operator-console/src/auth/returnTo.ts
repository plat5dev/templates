const SINGLE_LEADING_SLASH = /^\/([^/\\]|$)/

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

/**
 * Validates a post-login redirect target so open redirects cannot escape this origin.
 * Rejects protocol-relative URLs (`//evil.com`), backslashes (`/\evil.com`), control
 * characters, whitespace-padded strings, and cross-origin absolute URLs.
 */
export function safeReturnTo(
  candidate: string | null | undefined,
  fallback = "/",
  origin = typeof window !== "undefined" ? window.location.origin : "http://localhost",
): string {
  if (typeof candidate !== "string" || candidate.length === 0) return fallback
  if (candidate !== candidate.trim()) return fallback
  if (hasControlChar(candidate)) return fallback
  if (candidate.includes("\\")) return fallback
  if (!SINGLE_LEADING_SLASH.test(candidate)) return fallback

  try {
    const base = new URL(origin)
    const resolved = new URL(candidate, base)
    if (resolved.origin !== base.origin) return fallback
    if (!SINGLE_LEADING_SLASH.test(resolved.pathname)) return fallback
    return `${resolved.pathname}${resolved.search}${resolved.hash}`
  } catch {
    return fallback
  }
}
