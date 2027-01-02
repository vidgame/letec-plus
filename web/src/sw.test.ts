// The service worker (public/sw.js), run here with a made-up browser around it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");
const FILE = "https://site.test/app/data/tec/0123456789ab.json";

/** Asks the worker for FILE, which `body` answers; gives its answer, what it kept, and the end of its work. */
async function ask(body: ReadableStream<Uint8Array>) {
  const kept = new Map<string, Response>(), on: Record<string, (event: unknown) => void> = {};
  const cache = { match: async (r: Request) => kept.get(r.url), put: async (r: Request, answer: Response) => { kept.set(r.url, answer); } };
  const self = { addEventListener: (name: string, go: (event: unknown) => void) => { on[name] = go; },
    location: new URL("https://site.test/app/sw.js"), registration: { scope: "https://site.test/app/" } };
  runInNewContext(source, { self, caches: { open: async () => cache }, fetch: async () => new Response(body), URL, Request, Response, Blob, Map,
    AbortController, ReadableStream, CompressionStream, DecompressionStream, setTimeout, clearTimeout });
  let answer!: Promise<Response>;
  const work: Promise<unknown>[] = [];
  on.fetch({ request: new Request(FILE), respondWith: (r: Promise<Response>) => { answer = r; }, waitUntil: (p: Promise<unknown>) => work.push(p) });
  return { answer: await answer, kept, over: async () => { await Promise.all(work); await new Promise(go => setTimeout(go, 50)); } };
}

const bytes = (text: string) => new TextEncoder().encode(text);

test("a timetable file that came whole is kept", async () => {
  const { answer, kept, over } = await ask(new ReadableStream({ start(c) { c.enqueue(bytes("[1,")); c.enqueue(bytes("2]")); c.close(); } }));
  assert.equal(await answer.text(), "[1,2]");
  await over();
  const copy = kept.get(FILE)!;
  assert.equal(await new Response(copy.body!.pipeThrough(new DecompressionStream("gzip"))).text(), "[1,2]");
});

for (const [name, first] of [["before anything came", ""], ["halfway", "[1,"]]) test(`a page that leaves ${name}: nothing is kept`, async () => {
  const { answer, kept, over } = await ask(new ReadableStream({ start(c) { if (first) c.enqueue(bytes(first)); } }));
  const reader = answer.body!.getReader();
  if (first) await reader.read();
  await new Promise(go => setTimeout(go, 20));
  await reader.cancel();
  await over();
  assert.equal(kept.size, 0);
});
