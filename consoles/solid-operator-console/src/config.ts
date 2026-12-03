// Settings resolution order:
// 1. Runtime /config.js (written at container start by docker/config.sh)
// 2. Build-time VITE_* env vars
// 3. In Vite dev only: local `plat5 start` operator stack defaults (:5410, :5411, operator-console)
// Production builds fail in vite.config.ts if required VITE_* are missing unless `--mode runtime`,
// and main.tsx refuses to boot if runtime /config.js left required settings empty.
export type Settings = {
  gatewayUrl?: string
  issuer?: string
  clientId?: string
  scopes?: string
  audience?: string
}

export type ResolvedConfig = {
  readonly gatewayUrl: string
  readonly issuer: string
  readonly clientId: string
  readonly scopes: string
  readonly audience: string
  readonly redirectUri: string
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
    gatewayUrl: setting("gatewayUrl", "VITE_GATEWAY_URL", "http://localhost:5410").replace(/\/$/, ""),
    issuer: setting("issuer", "VITE_AUTH_ISSUER", "http://localhost:5411").replace(/\/$/, ""),
    clientId: setting("clientId", "VITE_AUTH_CLIENT_ID", "operator-console"),
    scopes: setting("scopes", "VITE_AUTH_SCOPES") || "openid profile email",
    audience: setting("audience", "VITE_AUTH_AUDIENCE"),
    redirectUri: origin ? `${origin}/callback` : "/callback",
  }

  const missingSettings = (
    [
      ["gatewayUrl", "GATEWAY_URL"],
      ["issuer", "AUTH_ISSUER"],
      ["clientId", "AUTH_CLIENT_ID"],
    ] as const
  )
    .filter(([key]) => !config[key])
    .map(([, name]) => name)

  return { config, missingSettings }
}

const initial = resolveConfig({
  runtime:
    typeof window !== "undefined"
      ? (window as { __CONSOLE_CONFIG__?: Settings }).__CONSOLE_CONFIG__
      : undefined,
  env: (import.meta.env ?? {}) as Record<string, string | boolean | undefined>,
  dev: Boolean(import.meta.env?.DEV),
  origin: typeof window !== "undefined" ? window.location.origin : "",
})

export const config: ResolvedConfig = initial.config

/** Required settings that are empty: the console would point at nothing. */
export const missingSettings: readonly string[] = initial.missingSettings
