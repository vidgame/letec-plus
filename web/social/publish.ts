// Publishes on Instagram the post prepared by morning.ts. Only run by the « Instagram » workflow, once the INSTAGRAM_PUBLISH
// variable is "true" (web/README.md).   node --experimental-strip-types social/publish.ts <folder of the post>
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { brusselsNow } from "../src/time.ts";
import { Instagram } from "./instagram.ts";
import { dateText, tripsText, type Morning } from "./select.ts";

if (process.env.INSTAGRAM_PUBLISH !== "true") throw new Error("Publication désactivée (variable INSTAGRAM_PUBLISH).");
const folder = process.argv[2] ?? "social-out";
const HOST = (process.env.IMAGE_HOST || "https://halte-post.zanoni-louis.workers.dev").replace(/\/$/, "");
const morning: Morning = JSON.parse(readFileSync(join(folder, "selection.json"), "utf8"));
const caption = readFileSync(join(folder, "legende.txt"), "utf8"), image = readFileSync(join(folder, "image.jpg"));
if (!morning.publish) throw new Error("Matin calme : rien à publier.");
if (Date.now() - morning.at > 60 * 60_000 || brusselsNow().date !== brusselsNow(morning.at).date) throw new Error("Post préparé il y a trop longtemps.");

/** Puts the picture on the Worker (server/social), which knows this workflow by its GitHub token: no shared secret. */
async function upload(): Promise<string> {
  const request = process.env.ACTIONS_ID_TOKEN_REQUEST_URL, secret = process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  if (!request || !secret) throw new Error("Jeton GitHub indisponible : à lancer dans le workflow.");
  const identity = await fetch(`${request}&audience=halte-post`, { headers: { Authorization: `Bearer ${secret}` }, signal: AbortSignal.timeout(30_000) });
  if (!identity.ok) throw new Error(`Jeton GitHub refusé : ${identity.status}`);
  const { value } = await identity.json() as { value: string };
  const response = await fetch(`${HOST}/image`, { method: "PUT", body: image, headers: { Authorization: `Bearer ${value}` }, signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`Image refusée par ${HOST} : ${response.status} ${(await response.text()).trim()}`);
  const { url } = await response.json() as { url: string };
  const seen = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!seen.ok || !Buffer.from(await seen.arrayBuffer()).equals(image)) throw new Error("L’image n’est pas lisible à son adresse publique.");
  return url;
}

const altText = [`Perturbations TEC du ${dateText(morning.at)}`, ...morning.items.map(i => [i.place, i.reason, i.lines].filter(Boolean).join(", ")),
  ...(morning.cancelled.total ? [tripsText(morning.cancelled.total)] : [])].join(". ").slice(0, 900);
const { already, username, permalink } = await new Instagram(process.env.INSTAGRAM_TOKEN).publish(caption, altText, morning.at, upload);
const verdict = `${already ? "Déjà publié aujourd’hui, rien de plus envoyé" : "Publié"} sur @${username}${permalink ? ` : ${permalink}` : ""}`;
console.log(verdict);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## ${verdict}\n`);
