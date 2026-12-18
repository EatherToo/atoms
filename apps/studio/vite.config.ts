import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

/**
 * The fullscreen preview opens via window.open. If its stylesheet request is lost
 * (for example during a deployment), the page renders unstyled. Inline the CSS so
 * HTML and styles can never come from different versions or fail independently.
 */
function inlineCss(): Plugin {
  return {
    name: "atoms-inline-css",
    apply: "build",
    enforce: "post",
    generateBundle(_options, bundle) {
      const htmlAsset = bundle["index.html"];
      if (!htmlAsset || htmlAsset.type !== "asset") return;
      let html =
        typeof htmlAsset.source === "string" ? htmlAsset.source : new TextDecoder().decode(htmlAsset.source);
      for (const [fileName, output] of Object.entries(bundle)) {
        if (output.type !== "asset" || !fileName.endsWith(".css")) continue;
        const escaped = fileName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const link = new RegExp(`<link[^>]*href="[^"]*${escaped}"[^>]*>`);
        if (!link.test(html)) continue;
        const css = typeof output.source === "string" ? output.source : new TextDecoder().decode(output.source);
        html = html.replace(link, `<style>${css.replace(/<\/style/gi, "<\\/style")}</style>`);
      }
      htmlAsset.source = html;
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), inlineCss()],
  build: { outDir: "dist" },
  server: {
    port: 5173, strictPort: true,
    headers: {
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "require-corp",
    },
  },
});
