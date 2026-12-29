// Checks the Instagram token (INSTAGRAM_TOKEN) without publishing anything: only reads which account it opens, whether
// it may publish, and how many posts are left today. The token goes in a header and is never printed.
const API = "https://graph.facebook.com/v27.0";
const token = process.env.INSTAGRAM_TOKEN?.trim();
if (!token) throw new Error("INSTAGRAM_TOKEN est absent.");

async function read(path: string): Promise<any> {
  const response = await fetch(`${API}/${path}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) });
  const body: any = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${path.split("?")[0]} : réponse ${response.status}, code ${body.error?.code ?? "?"}, ${body.error?.message ?? "sans détail"}`);
  return body;
}

const accounts = (await read("me/assigned_instagram_accounts?fields=id,username")).data ?? [];
if (!accounts.length) throw new Error("Le jeton marche, mais aucun compte Instagram ne lui est attribué.");
for (const { id, username } of accounts) console.log(`Compte : @${username} (${id})`);

const granted = ((await read("me/permissions")).data ?? []).filter((p: any) => p.status === "granted").map((p: any) => p.permission);
console.log(`Autorisations : ${granted.join(", ")}`);
if (!granted.includes("instagram_content_publish")) throw new Error("Il manque l’autorisation instagram_content_publish.");

const limit = (await read(`${accounts[0].id}/content_publishing_limit?fields=quota_usage,config`)).data?.[0];
console.log(`Posts des dernières 24 h : ${limit?.quota_usage ?? "?"} sur ${limit?.config?.quota_total ?? "?"}`);
console.log("Le jeton est prêt à publier. Rien n’a été publié.");
