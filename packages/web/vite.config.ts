import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// In dev the API runs separately (npm run dev:server); Vite proxies /api to it.
// Start the server with CO_ALLOWED_ORIGINS=http://localhost:5173 so the Origin check accepts the dev UI.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: { "/api": { target: "http://127.0.0.1:4317", changeOrigin: true } },
  },
  build: { outDir: "dist", emptyOutDir: true, sourcemap: "hidden", target: "es2022" },
});
