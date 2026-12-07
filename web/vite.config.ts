import { defineConfig } from "vite";

// Relative base: the same build works at the root of a domain or under /letec-plus/ on GitHub Pages.
export default defineConfig({
  base: "./",
  build: { target: "es2022", chunkSizeWarningLimit: 1200 },
});
