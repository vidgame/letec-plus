// Checks the Instagram token (INSTAGRAM_TOKEN) without publishing anything: only reads which account it opens, whether
// it may publish, and how many posts are left today.
import { Instagram } from "./instagram.ts";

const instagram = new Instagram(process.env.INSTAGRAM_TOKEN);
const { id, username } = await instagram.account();
console.log(`Compte : @${username} (${id})`);

const granted = ((await instagram.call("me/permissions")).data ?? []).filter((p: any) => p.status === "granted").map((p: any) => p.permission);
console.log(`Autorisations : ${granted.join(", ")}`);
if (!granted.includes("instagram_content_publish")) throw new Error("Il manque l’autorisation instagram_content_publish.");

const limit = (await instagram.call(`${id}/content_publishing_limit?fields=quota_usage,config`)).data?.[0];
console.log(`Posts des dernières 24 h : ${limit?.quota_usage ?? "?"} sur ${limit?.config?.quota_total ?? "?"}`);
// Also what the publication reads to avoid a second post.
await instagram.postOfDay(id, "Perturbations", Date.now());
console.log("Le jeton est prêt à publier. Rien n’a été publié.");
