import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";
import { previewApi } from "../../tooling/preview-api";

export default defineConfig(({ mode }) => ({
  plugins: [react(), tailwind(), mode !== "worker" && previewApi()],
  server: mode === "worker"
    ? { proxy: { "/api": "http://127.0.0.1:8787" } }
    : { host: "127.0.0.1", port: 5173, strictPort: true },
}));
