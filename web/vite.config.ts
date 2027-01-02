import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineConfig, loadEnv, type Plugin, type UserConfig } from "vite";
import { ANDROID_APP_NAME, APP_NAME, APP_TAGLINE, APP_TAGLINES, APP_TITLE, APP_URL, SITE_URL } from "./src/app.ts";
import { RELAY } from "./src/relay.ts";
import { WORDS } from "./src/words.ts";

const TILES = "https://tiles.openfreemap.org";

/**
 * Content-Security-Policy for the built page, as a <meta> tag (static hosts such as GitHub Pages cannot send headers).
 * Scripts: only this site's files and the inline scripts of index.html, allowed by their hash. Network: this site,
 * the relay and the map tiles. No plugins, no forms, no <base> tricks.
 */
function contentSecurityPolicy(relay?: string): Plugin {
  return {
    name: "letec-csp",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler(html) {
        const hashes = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
          // Browsers hash the script as parsed, with line breaks turned into "\n" (a Windows checkout has "\r\n").
          .map(([, code]) => `'sha256-${createHash("sha256").update(code.replace(/\r\n?/g, "\n")).digest("base64")}'`);
        // Without a relay: the presentation page, which loads nothing but its own files (langue.js).
        const policy = !relay ? ["default-src 'none'", `script-src ${["'self'", ...hashes].join(" ")}`, "style-src 'self'", "img-src 'self'", "font-src 'self'",
          "worker-src 'self'", "base-uri 'none'", "form-action 'none'"].join("; ") : [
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

const MANIFEST = "manifest.webmanifest";

/** The manifest in English and Dutch, written beside the French one: same app ("id"), so an installed one keeps its place. */
function translatedManifests(): Plugin {
  const translate = (lang: "en" | "nl") => {
    const manifest = JSON.parse(readFileSync(join("public", MANIFEST), "utf8").replaceAll("%APP_NAME%", APP_NAME));
    const say = (text: string) => WORDS[text as keyof typeof WORDS][lang === "en" ? 0 : 1];
    for (const shortcut of manifest.shortcuts) shortcut.name = shortcut.short_name = say(shortcut.name);
    return JSON.stringify({ ...manifest, lang, description: APP_TAGLINES[lang] }, null, 2);
  };
  return {
    name: "translated-manifests",
    writeBundle({ dir }) { for (const lang of ["en", "nl"] as const) writeFileSync(join(dir!, `manifest.${lang}.webmanifest`), translate(lang)); },
    configureServer(server) {
      for (const lang of ["en", "nl"] as const) server.middlewares.use(`/manifest.${lang}.webmanifest`, (_request, response) => {
        response.setHeader("Content-Type", "application/manifest+json");
        response.end(translate(lang));
      });
    },
  };
}

/** Files of public/ that name the app or its address: the app's, and the presentation page's. */
const APP_FILES = { [MANIFEST]: "application/manifest+json" };
const SITE_FILES = { "robots.txt": "text/plain", "sitemap.xml": "application/xml" };

/** Writes the name, title, tagline and address of src/app.ts into the pages and the files above (%APP_NAME%…). */
function appIdentity(files: Record<string, string>, publicDir: string): Plugin {
  const fill = (text: string) => text.replaceAll("%APP_NAME%", APP_NAME).replaceAll("%APP_TAGLINE%", APP_TAGLINE)
    .replaceAll("%APP_TITLE%", APP_TITLE).replaceAll("%SITE_URL%", SITE_URL).replaceAll("%APP_URL%", APP_URL)
    .replaceAll("%ANDROID_APP_NAME%", ANDROID_APP_NAME);
  return {
    name: "app-identity",
    transformIndexHtml: { order: "pre", handler: fill },
    // Files of public/ are copied as they are: the copy is filled in once written.
    writeBundle({ dir }) {
      for (const name of Object.keys(files)) {
        const file = join(dir!, name);
        writeFileSync(file, fill(readFileSync(file, "utf8")));
      }
    },
    configureServer(server) {
      for (const [name, type] of Object.entries(files)) {
        server.middlewares.use(`/${name}`, (_request, response) => {
          response.setHeader("Content-Type", type);
          response.end(fill(readFileSync(join(publicDir, name), "utf8")));
        });
      }
    },
  };
}

// `vite build --mode site`: the presentation and privacy pages, in French, English and Dutch (site/), at the root of the address.
// tools/assemble_site.mjs adds the app.
const site: UserConfig = {
  root: "site",
  plugins: [appIdentity(SITE_FILES, join("site", "public")), contentSecurityPolicy()],
  // Not "assets": that name still leads old pages to the files of the app (site/public/_redirects).
  build: { outDir: "../dist-site", emptyOutDir: true, target: "es2022", assetsDir: "page",
    rolldownOptions: { input: ["index.html", "en/index.html", "nl/index.html", "confidentialite/index.html", "en/privacy/index.html", "nl/privacy/index.html", "404.html"].map(page => join("site", page)) } },
};

// Relative base: the same build works under /app/ or under /letec-plus/ on GitHub Pages.
export default defineConfig(({ mode }) => mode === "site" ? site : ({
  base: "./",
  define: { __APP_VERSION__: JSON.stringify(JSON.parse(readFileSync("package.json", "utf8")).version) },
  plugins: [appIdentity(APP_FILES, "public"), translatedManifests(), contentSecurityPolicy(loadEnv(mode, process.cwd(), "VITE_").VITE_LETEC_API_BASE_URL || RELAY)],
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
