// Publishes on the Facebook Page the post prepared by morning.ts. Only run by the « Instagram » workflow, once the
// FACEBOOK_PUBLISH variable is "true" (web/README.md).   node --experimental-strip-types social/publish-facebook.ts <folder>
import { Facebook } from "./facebook.ts";
import { readPost, report } from "./post.ts";

if (process.env.FACEBOOK_PUBLISH !== "true") throw new Error("Publication désactivée (variable FACEBOOK_PUBLISH).");
const { at, altText, caption, image } = readPost(process.argv[2] ?? "social-out", "-facebook");
const { already, name, permalink } = await new Facebook(process.env.FACEBOOK_TOKEN).publish(caption, altText, at, new Uint8Array(image));
report(already, `la Page ${name}`, permalink);
