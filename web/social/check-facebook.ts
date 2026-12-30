// Checks the Facebook token (FACEBOOK_TOKEN) without publishing anything: which Page it opens, and whether it may publish.
import { Facebook } from "./facebook.ts";

if (!process.env.FACEBOOK_TOKEN?.trim() && process.env.FACEBOOK_PUBLISH !== "true") {
  console.log("Facebook n’est pas encore réglé (secret FACEBOOK_TOKEN absent) : rien à contrôler.");
} else {
  const facebook = new Facebook(process.env.FACEBOOK_TOKEN);
  const granted = ((await facebook.call("me/permissions")).data ?? []).filter((p: any) => p.status === "granted").map((p: any) => p.permission);
  console.log(`Autorisations : ${granted.join(", ")}`);
  const missing = ["pages_show_list", "pages_read_engagement", "pages_manage_posts"].filter(p => !granted.includes(p));
  if (missing.length) throw new Error(`Autorisations manquantes : ${missing.join(", ")}.`);

  const page = await facebook.page();
  console.log(`Page : ${page.name} (${page.id})`);
  if (!page.tasks.includes("CREATE_CONTENT")) throw new Error("Le jeton n’a pas le droit de créer du contenu sur la Page.");
  // Also what the publication reads to avoid a second post.
  await facebook.postOfDay(page, "Perturbations", Date.now());
  console.log("Le jeton est prêt à publier. Rien n’a été publié.");
}
