// Puts the two builds together for interligne.norlide.com: the presentation page at the root (dist-site, already built
// by `vite build --mode site`) and the app (dist) in app/. GitHub Pages publishes dist alone, the app at its old address.
import { cpSync, existsSync, rmSync } from "node:fs";

const [app = "dist", site = "dist-site"] = process.argv.slice(2);
for (const file of [`${app}/index.html`, `${site}/index.html`]) if (!existsSync(file)) throw new Error(`${file} is missing: build it first`);
rmSync(`${site}/app`, { recursive: true, force: true });
cpSync(app, `${site}/app`, { recursive: true });
