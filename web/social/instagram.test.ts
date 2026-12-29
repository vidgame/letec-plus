// Publication against a made-up Instagram: one post a day, whatever goes wrong. Run with: npm test.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Instagram } from "./instagram.ts";

const AT = Date.parse("2026-12-30T05:02:00Z");
const CAPTION = "Perturbations sur le réseau TEC, mercredi 30 décembre.\n\nDétail";

/** `publish`: what media_publish does. Posts are kept, so that a second run sees them. */
function fake({ publish = "ok", statuses = ["FINISHED"], accounts = 1, posts = [] as any[] } = {}) {
  const calls: string[] = [], online = [...posts];
  let uploads = 0;
  const fetcher = async (url: string, options: RequestInit = {}) => {
    const { pathname, search } = new URL(url), path = pathname.replace("/v27.0/", "");
    assert.equal((options.headers as any).Authorization, "Bearer jeton-secret");
    assert.ok(!search.includes("jeton"));
    calls.push(`${options.method} ${path}`);
    if (path === "me/assigned_instagram_accounts") return Response.json({ data: Array.from({ length: accounts }, (_, i) => ({ id: `ig${i}`, username: "essai" })) });
    if (path === "ig0/media" && options.method === "GET") return Response.json({ data: online });
    if (path === "ig0/media") {
      assert.deepEqual(JSON.parse(options.body as string), { image_url: "https://post.test/i.jpg", caption: CAPTION, alt_text: "alt" });
      return Response.json({ id: "boite" });
    }
    if (path === "boite") return Response.json({ status_code: statuses.length > 1 ? statuses.shift() : statuses[0] });
    if (path === "ig0/media_publish") {
      if (publish === "refused") return Response.json({ error: { code: 9, message: "limite" } }, { status: 400 });
      if (publish !== "lost") online.push({ id: "post", caption: CAPTION, timestamp: "2026-12-30T05:03:00+0000", permalink: "https://instagram.test/p" });
      return publish === "ok" ? Response.json({ id: "post" }) : new Response("", { status: 502 });
    }
    if (path === "post") return Response.json({ permalink: "https://instagram.test/p" });
    throw new Error(`appel inattendu : ${path}`);
  };
  const instagram = new Instagram("jeton-secret", fetcher as any, async () => {});
  const run = () => instagram.publish(CAPTION, "alt", AT, async () => { uploads++; return "https://post.test/i.jpg"; });
  return { run, calls, uploads: () => uploads, published: () => calls.filter(c => c.endsWith("media_publish")).length };
}

test("publishes once, a second run finds the post", async () => {
  const f = fake({ statuses: ["IN_PROGRESS", "IN_PROGRESS", "FINISHED"] });
  assert.deepEqual(await f.run(), { already: false, username: "essai", permalink: "https://instagram.test/p" });
  assert.deepEqual(await f.run(), { already: true, username: "essai", permalink: "https://instagram.test/p" });
  assert.equal(f.published(), 1);
  assert.equal(f.uploads(), 1);
});

test("yesterday's post, last year's or another one do not count", async () => {
  const f = fake({ posts: [
    { id: "a", caption: "Perturbations sur le réseau TEC, mardi 29 décembre.", timestamp: "2026-12-29T05:03:00+0000" },
    { id: "b", caption: CAPTION, timestamp: "2020-12-30T05:03:00+0000" }, { id: "c", timestamp: "2026-12-30T05:00:00+0000" },
  ] });
  assert.equal((await f.run()).already, false);
});

test("no clear answer: looked for, never sent twice", async () => {
  const online = fake({ publish: "unclear" });
  assert.equal((await online.run()).permalink, "https://instagram.test/p");
  assert.equal(online.published(), 1);
  const lost = fake({ publish: "lost" });
  await assert.rejects(lost.run(), /incertaine, à vérifier sur @essai/);
  assert.equal(lost.published(), 1);
});

test("a refusal, a bad picture or an unexpected account stops everything, without the token in the message", async () => {
  await assert.rejects(fake({ publish: "refused" }).run(), (e: Error) => /limite/.test(e.message) && !/jeton-secret/.test(e.message));
  for (const options of [{ statuses: ["ERROR"] }, { statuses: ["EXPIRED"] }, { statuses: ["IN_PROGRESS"] }, { accounts: 0 }, { accounts: 2 }]) {
    const f = fake(options);
    await assert.rejects(f.run());
    assert.equal(f.published(), 0);
  }
  assert.throws(() => new Instagram(" "), /absent/);
});
