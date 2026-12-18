import { defineConfig } from "vite";

export default defineConfig({
  build: {
    lib: { entry: "src/worker.ts", formats: ["es"], fileName: () => "worker.js" },
    outDir: "dist",
    emptyOutDir: true,
    target: "es2022",
    minify: true,
    sourcemap: false,
    rollupOptions: {
      external: [/^cloudflare:/],
      output: { format: "es" },
    },
  },
  resolve: { conditions: ["workerd", "worker", "browser"] },
});
