// Publishes on Instagram the post prepared by morning.ts. Only run by the « Instagram » workflow, once the INSTAGRAM_PUBLISH
// variable is "true" (web/README.md).   node --experimental-strip-types social/publish.ts <folder of the post>
import { Instagram } from "./instagram.ts";
import { readPost, report } from "./post.ts";

if (process.env.INSTAGRAM_PUBLISH !== "true") throw new Error("Publication désactivée (variable INSTAGRAM_PUBLISH).");
const HOST = (process.env.IMAGE_HOST || "https://halte-post.zanoni-louis.workers.dev").replace(/\/$/, "");
const { at, altText, caption, image } = readPost(process.argv[2] ?? "social-out");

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

const { already, username, permalink } = await new Instagram(process.env.INSTAGRAM_TOKEN).publish(caption, altText, at, upload);
report(already, `@${username}`, permalink);
