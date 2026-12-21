import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { defineConfig, loadEnv, type Plugin } from "vite";
import { RELAY } from "./src/relay.ts";

const TILES = "https://tiles.openfreemap.org";

/**
 * Content-Security-Policy for the built page, as a <meta> tag (static hosts such as GitHub Pages cannot send headers).
 * Scripts: only this site's files and the inline scripts of index.html, allowed by their hash. Network: this site,
 * the relay and the map tiles. No plugins, no forms, no <base> tricks.
 */
function contentSecurityPolicy(relay: string): Plugin {
  return {
    name: "letec-csp",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler(html) {
        const hashes = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
          // Browsers hash the script as parsed, with line breaks turned into "\n" (a Windows checkout has "\r\n").
          .map(([, code]) => `'sha256-${createHash("sha256").update(code.replace(/\r\n?/g, "\n")).digest("base64")}'`);
        const policy = [
          "default-src 'self'",
          `script-src 'self' ${hashes.join(" ")}`,
          // MapLibre runs its tile work in a worker built from its own file.
          "worker-src 'self' blob:",
          "style-src 'self'",
          // Photon: address and place search (only the text typed is sent).
          `connect-src 'self' ${new URL(relay).origin} ${TILES} https://photon.komoot.io`,
          `img-src 'self' data: blob: ${TILES}`,
          "font-src 'self'",
          "object-src 'none'",
          "base-uri 'self'",
          "form-action 'none'",
        ].join("; ");
        const charset = '<meta charset="utf-8">';
        if (!html.includes(charset)) throw new Error("index.html: the CSP goes right after the charset tag");
        return html.replace(charset, `${charset}\n  <meta http-equiv="Content-Security-Policy" content="${policy}">`);
      },
    },
  };
}

// Relative base: the same build works at the root of a domain or under /letec-plus/ on GitHub Pages.
export default defineConfig(({ mode }) => ({
  base: "./",
  define: { __APP_VERSION__: JSON.stringify(JSON.parse(readFileSync("package.json", "utf8")).version) },
  plugins: [contentSecurityPolicy(loadEnv(mode, process.cwd(), "VITE_").VITE_LETEC_API_BASE_URL || RELAY)],
  build: {
    target: "es2022",
    chunkSizeWarningLimit: 1200,
    rolldownOptions: {
      // MapLibre in a file of its own: it changes far less often than the app, so a site update only re-downloads
      // the small app file and returning visitors keep the map library from their cache.
      output: { codeSplitting: { groups: [{ name: "maplibre", test: /node_modules[\\/]maplibre-gl/ }] } },
    },
  },
}));
