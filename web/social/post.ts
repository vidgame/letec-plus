// The post prepared by morning.ts, read again by publish.ts (Instagram) and publish-facebook.ts.
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { brusselsNow } from "../src/time.ts";
import { dateText, tripsText, type Morning } from "./select.ts";

/** Refuses a calm morning and a post prepared too long ago. `suffix`: "-facebook" for the files of the Page. */
export function readPost(folder: string, suffix = "") {
  const morning: Morning = JSON.parse(readFileSync(join(folder, "selection.json"), "utf8"));
  if (!morning.publish) throw new Error("Matin calme : rien à publier.");
  if (Date.now() - morning.at > 60 * 60_000 || brusselsNow().date !== brusselsNow(morning.at).date) throw new Error("Post préparé il y a trop longtemps.");
  const altText = [`Perturbations TEC du ${dateText(morning.at)}`, ...morning.items.map(i => [i.place, i.reason, i.lines].filter(Boolean).join(", ")),
    ...(morning.cancelled.total ? [tripsText(morning.cancelled.total)] : [])].join(". ").slice(0, 900);
  return { at: morning.at, altText, caption: readFileSync(join(folder, `legende${suffix}.txt`), "utf8"), image: readFileSync(join(folder, `image${suffix}.jpg`)) };
}

export function report(already: boolean, where: string, permalink?: string) {
  const verdict = `${already ? "Déjà publié aujourd’hui, rien de plus envoyé" : "Publié"} sur ${where}${permalink ? ` : ${permalink}` : ""}`;
  console.log(verdict);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## ${verdict}\n`);
}
