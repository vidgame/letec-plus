// Downloads on a bad signal: given up when nothing comes any more, never because they are slow.
import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { askAgain, download, SILENCE_MS, SilentConnection } from "./download.ts";

const real = globalThis.fetch, text = new TextEncoder();
/** Lets what is waiting run: only setTimeout is faked. */
const settle = () => new Promise(resolve => setImmediate(resolve));
const pass = async (ms: number) => { await settle(); mock.timers.tick(ms); await settle(); };
/** Answers of which the test sends each piece itself. */
function serve() {
  const sent = new Map<string, ReadableStreamDefaultController<Uint8Array>>();
  globalThis.fetch = (async (url: string, init: RequestInit) => new Response(new ReadableStream<Uint8Array>({
    start(page) { sent.set(url, page); init.signal!.addEventListener("abort", () => page.error(new Error("aborted"))); },
  }))) as typeof fetch;
  return { piece: (url: string, body: string) => sent.get(url)!.enqueue(text.encode(body)), end: (url: string) => sent.get(url)!.close() };
}
beforeEach(() => mock.timers.enable({ apis: ["setTimeout"] }));
afterEach(() => { mock.timers.reset(); globalThis.fetch = real; });

test("a slow download goes on for as long as something comes", async () => {
  const server = serve(), file = download("a").then(r => r.text());
  for (let i = 0; i < 10; i++) { await pass(SILENCE_MS - 1000); server.piece("a", String(i)); }
  await settle();
  server.end("a");
  assert.equal(await file, "0123456789");
});

test("a silent connection is given up, whether it answered or not", async () => {
  const server = serve(), begun = assert.rejects(download("a"), SilentConnection);
  await settle();
  server.piece("a", "beginning");
  await pass(SILENCE_MS);
  await begun;
  globalThis.fetch = ((_: string, init: RequestInit) => new Promise((_, fail) => init.signal!.addEventListener("abort", () => fail(new Error("aborted"))))) as typeof fetch;
  const nothing = assert.rejects(download("b"), SilentConnection);
  await pass(SILENCE_MS);
  await nothing;
});

test("a file waiting for its turn behind another one is not given up", async () => {
  const server = serve(), big = download("big").then(r => r.text()), waiting = download("waiting").then(r => r.text());
  for (let i = 0; i < 4; i++) { await pass(SILENCE_MS - 1000); server.piece("big", "x"); }
  await settle();
  server.end("big");
  server.piece("waiting", "here");
  server.end("waiting");
  assert.deepEqual(await Promise.all([big, waiting]), ["xxxx", "here"]);
});

test("another server that answers does not keep a silent connection waiting", async () => {
  const server = serve(), silent = assert.rejects(download("https://site.invalid/a"), SilentConnection);
  const other = download("https://relay.invalid/b").then(r => r.text());
  await pass(SILENCE_MS - 1000);
  server.piece("https://relay.invalid/b", "live");
  await pass(1000);
  await silent;
  server.end("https://relay.invalid/b");
  assert.equal(await other, "live");
});

test("dropped when the user asks again", async () => {
  serve();
  const file = assert.rejects(download("a"), error => error instanceof SilentConnection && error.asked);
  await settle();
  askAgain();
  await file;
});

test("a network error stays what it is", async () => {
  globalThis.fetch = (async () => { throw new TypeError("Failed to fetch"); }) as typeof fetch;
  await assert.rejects(download("a"), TypeError);
});
