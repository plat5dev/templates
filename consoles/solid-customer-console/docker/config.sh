#!/bin/sh
# Writes /tmp/config.js from the environment, so one image serves any stack
# (served at /config.js by nginx; writable by non-root UID 101).
# The nginx image runs /docker-entrypoint.d/*.sh before it starts.
set -eu

js() {
  VAL="$1" awk 'BEGIN {
    s = ENVIRON["VAL"]
    out = "\""
    n = length(s)
    for (i = 1; i <= n; i++) {
      c = substr(s, i, 1)
      if (c == "\\") out = out "\\\\"
      else if (c == "\"") out = out "\\\""
      else if (c == "\n") out = out "\\n"
      else if (c == "\r") out = out "\\r"
      else if (c == "\t") out = out "\\t"
      else if (c == "<") out = out "\\u003c"
      else if (c == ">") out = out "\\u003e"
      else out = out c
    }
    printf "%s\"", out
  }'
}

TARGET="${CONFIG_PATH:-/tmp/config.js}"

cat > "$TARGET" <<CONFIG
window.__PLAT5_WEB_CONFIG__ = {
  gatewayUrl: $(js "${GATEWAY_URL:-}"),
  authIssuer: $(js "${AUTH_ISSUER:-}"),
  authClientId: $(js "${AUTH_CLIENT_ID:-}"),
  authRedirectUri: $(js "${AUTH_REDIRECT_URI:-}"),
  authAudience: $(js "${AUTH_AUDIENCE:-}"),
  authScopes: $(js "${AUTH_SCOPES:-}"),
  authSubjectClaim: $(js "${AUTH_SUBJECT_CLAIM:-}"),
}
CONFIG
