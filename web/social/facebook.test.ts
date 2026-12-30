// Publication against a made-up Facebook: one post a day, whatever goes wrong. Run with: npm test.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Facebook } from "./facebook.ts";

const AT = Date.parse("2026-12-30T05:02:00Z");
const CAPTION = "Perturbations sur le réseau TEC, mercredi 30 décembre.\n\nDétail";
const IMAGE = new Uint8Array([0xff, 0xd8, 0xff]);

function fake({ publish = "ok", pages = 1, posts = [] as any[] } = {}) {
  const online = [...posts];
  let sent = 0;
  const fetcher = async (url: string, options: RequestInit = {}) => {
    const { pathname, search } = new URL(url), path = pathname.replace("/v27.0/", ""), headers = options.headers as any;
    assert.ok(!search.includes("jeton"));
    // Everything on the Page goes through its own token.
    assert.equal(headers.Authorization, path.startsWith("me/") ? "Bearer jeton-secret" : "Bearer jeton-page");
    if (path === "me/accounts") return Response.json({ data: Array.from({ length: pages }, (_, i) => ({ id: `p${i}`, name: "Essai", access_token: "jeton-page", tasks: ["CREATE_CONTENT"] })) });
    if (path === "p0/published_posts") return Response.json({ data: online });
    if (path === "p0/photos" && options.method === "POST") {
      sent++;
      const form = options.body as FormData;
      assert.equal(headers["Content-Type"], undefined); // fetch writes it, with the form's boundary
      assert.deepEqual([form.get("caption"), form.get("alt_text_custom")], [CAPTION, "alt"]);
      assert.deepEqual(new Uint8Array(await (form.get("source") as File).arrayBuffer()), IMAGE);
      if (publish === "refused") return Response.json({ error: { code: 200, message: "interdit" } }, { status: 403 });
      if (publish !== "lost") online.push({ id: "p0_1", message: CAPTION, created_time: "2026-12-30T05:03:00+0000" });
      return publish === "ok" ? Response.json({ id: "photo", post_id: "p0_1" }) : new Response("", { status: 502 });
    }
    throw new Error(`appel inattendu : ${path}`);
  };
  const facebook = new Facebook("jeton-secret", fetcher as any, async () => {});
  return { run: () => facebook.publish(CAPTION, "alt", AT, IMAGE), sent: () => sent };
}

test("publishes once, a second run finds the post", async () => {
  const f = fake(), permalink = "https://www.facebook.com/p0_1";
  assert.deepEqual(await f.run(), { already: false, name: "Essai", permalink });
  assert.deepEqual(await f.run(), { already: true, name: "Essai", permalink });
  assert.equal(f.sent(), 1);
});

test("yesterday's post, last year's or one without text do not count", async () => {
  const f = fake({ posts: [
    { id: "a", message: "Perturbations sur le réseau TEC, mardi 29 décembre.", created_time: "2026-12-29T05:03:00+0000" },
    { id: "b", message: CAPTION, created_time: "2020-12-30T05:03:00+0000" }, { id: "c", created_time: "2026-12-30T05:00:00+0000" },
  ] });
  assert.equal((await f.run()).already, false);
});

test("no clear answer: looked for, never sent twice", async () => {
  const online = fake({ publish: "unclear" });
  assert.equal((await online.run()).permalink, "https://www.facebook.com/p0_1");
  assert.equal(online.sent(), 1);
  const lost = fake({ publish: "lost" });
  await assert.rejects(lost.run(), /incertaine, à vérifier sur la Page Essai/);
  assert.equal(lost.sent(), 1);
});

test("a refusal or an unexpected number of Pages stops everything, without a token in the message", async () => {
  await assert.rejects(fake({ publish: "refused" }).run(), (e: Error) => /interdit/.test(e.message) && !/jeton-/.test(e.message));
  for (const pages of [0, 2]) {
    const f = fake({ pages });
    await assert.rejects(f.run(), /une seule Page/);
    assert.equal(f.sent(), 0);
  }
  assert.throws(() => new Facebook(undefined), /FACEBOOK_TOKEN est absent/);
});
