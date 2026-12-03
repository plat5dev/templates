// Settings resolution order:
// 1. Runtime /config.js (written at container start by docker/config.sh)
// 2. Build-time VITE_* env vars (see .env.example)
// 3. In Vite dev only: local `plat5 start` defaults (:5400, :5401, plat5)
// Production builds refuse to boot (rendering MissingConfig in main.tsx) if required
// settings are empty instead of silently falling back to localhost.
export type Settings = {
  gatewayUrl?: string
  authIssuer?: string
  authClientId?: string
  authRedirectUri?: string
  authAudience?: string
  authScopes?: string
  authSubjectClaim?: string
}

export type ResolvedConfig = {
  readonly gatewayUrl: string
  readonly authIssuer: string
  readonly authClientId: string
  readonly authRedirectUri: string
  readonly authAudience: string | undefined
  readonly authScopes: string
  readonly authSubjectClaim: string
}

export function resolveConfig(opts: {
  runtime?: Settings
  env?: Record<string, string | boolean | undefined>
  dev: boolean
  origin?: string
}): { config: ResolvedConfig; missingSettings: string[] } {
  const runtime = opts.runtime ?? {}
  const env = opts.env ?? {}
  const dev = opts.dev
  const origin = opts.origin ?? ""

  const setting = (name: keyof Settings, envKey: string, devFallback = ""): string => {
    const fromRuntime = runtime[name]?.trim()
    if (fromRuntime) return fromRuntime
    const rawBuild = env[envKey]
    const fromBuild = typeof rawBuild === "string" ? rawBuild.trim() : ""
    if (fromBuild) return fromBuild
    return dev ? devFallback : ""
  }

  const config: ResolvedConfig = {
    gatewayUrl: setting("gatewayUrl", "VITE_GATEWAY_URL", "http://localhost:5400").replace(/\/$/, ""),
    authIssuer: setting("authIssuer", "VITE_AUTH_ISSUER", "http://localhost:5401").replace(/\/$/, ""),
    authClientId: setting("authClientId", "VITE_AUTH_CLIENT_ID", "plat5"),
    authRedirectUri:
      setting("authRedirectUri", "VITE_AUTH_REDIRECT_URI") || (origin ? `${origin}/callback` : "/callback"),
    authAudience: setting("authAudience", "VITE_AUTH_AUDIENCE") || undefined,
    authScopes: setting("authScopes", "VITE_AUTH_SCOPES") || "openid profile email",
    /** Same claim path as the gateway's AUTH_SUBJECT_CLAIM. */
    authSubjectClaim: setting("authSubjectClaim", "VITE_AUTH_SUBJECT_CLAIM") || "sub",
  }

  const missingSettings = (
    [
      ["gatewayUrl", "GATEWAY_URL"],
      ["authIssuer", "AUTH_ISSUER"],
      ["authClientId", "AUTH_CLIENT_ID"],
    ] as const
  )
    .filter(([key]) => !config[key])
    .map(([, name]) => name)

  return { config, missingSettings }
}

const initial = resolveConfig({
  runtime:
    typeof window !== "undefined"
      ? (window as { __PLAT5_WEB_CONFIG__?: Settings }).__PLAT5_WEB_CONFIG__
      : undefined,
  env: (import.meta.env ?? {}) as Record<string, string | boolean | undefined>,
  dev: Boolean(import.meta.env?.DEV),
  origin: typeof window !== "undefined" ? window.location.origin : "",
})

export const config: ResolvedConfig = initial.config

/** Required settings that are empty in non-DEV builds: the console refuses to boot. */
export const missingSettings: readonly string[] = initial.missingSettings
