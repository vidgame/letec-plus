// End-to-end tests (npm run test:e2e): the production build with the made-up network of tools/fixture_gtfs.py,
// served by `vite preview` and driven in Chromium. The relay, the map tiles and Photon are answered by the tests
// (e2e/helpers.ts): nothing leaves the machine, and live delays are the same at every run.
import { defineConfig, devices } from "@playwright/test";

const port = 4190;

export default defineConfig({
  testDir: "e2e",
  testMatch: "**/*.spec.ts",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["github"], ["list"]] : "list",
  use: {
    baseURL: `http://localhost:${port}/`,
    locale: "fr-BE",
    timezoneId: "Europe/Brussels",
    trace: "off",
    // Most tests do not want the offline cache between them and the routes they answer; offline.spec.ts allows it.
    serviceWorkers: "block",
  },
  projects: [
    { name: "phone", use: { ...devices["Pixel 7"] } },
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } } },
  ],
  webServer: [{
    // A build of its own, the fixture network copied beside it: real timetables in public/data never reach it.
    command: `npx vite build --outDir dist-e2e --emptyOutDir && rm -rf dist-e2e/data && python3 tools/fixture_gtfs.py --output dist-e2e/data && npx vite preview --outDir dist-e2e --port ${port} --strictPort`,
    port,
    env: { VITE_LETEC_API_BASE_URL: "https://relay.e2e.invalid" },
    reuseExistingServer: false,
    timeout: 120_000,
  }, {
    // The presentation page (site.spec.ts), as published on its own address.
    command: `npx vite build --mode site --outDir ../dist-e2e-site && npx vite preview --mode site --outDir ../dist-e2e-site --port ${port + 1} --strictPort`,
    port: port + 1,
    reuseExistingServer: false,
    timeout: 120_000,
  }],
});
