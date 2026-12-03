import solid from "@solidjs/vite-plugin"
import tailwindcss from "@tailwindcss/vite"
import { defineConfig } from "vite"

// :3001 is the starter's web port, beside its API on :3000 (the template contract).
// @ui-sdk/core must stay excluded from Vite dependency pre-bundling so @ui-sdk/solid
// and app code share a single core instance in development.
const host = process.env.PLAT5_BIND_HOST || "127.0.0.1"

export default defineConfig({
  plugins: [tailwindcss(), solid()],
  optimizeDeps: {
    exclude: ["@ui-sdk/core"],
  },
  server: { host, port: 3001, strictPort: true },
  preview: { host, port: 3001, strictPort: true },
})
