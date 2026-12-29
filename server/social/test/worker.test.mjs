// The Worker of the morning post, with a local RSA key and fake GitHub endpoints: nothing leaves the machine.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import worker, { PostImages } from "../worker.mjs";

const ISSUER = "https://token.actions.githubusercontent.com";
const pair = await crypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
const jwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "k1" };
const b64 = data => Buffer.from(JSON.stringify(data)).toString("base64url");
async function sign(extra = {}) {
  const body = `${b64({ alg: "RS256", kid: "k1" })}.${b64({ iss: ISSUER, aud: "halte-post", exp: Date.now() / 1000 + 300, repository: "vidgame/letec-plus",
    ref: "refs/heads/main", workflow_ref: "vidgame/letec-plus/.github/workflows/instagram.yml@refs/heads/main", ...extra })}`;
  return `${body}.${Buffer.from(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(body))).toString("base64url")}`;
}

let dispatches, answers;
globalThis.fetch = async (url, options) => {
  if (url === `${ISSUER}/.well-known/jwks`) return Response.json({ keys: [jwk] });
  assert.equal(url, "https://api.github.com/repos/vidgame/letec-plus/actions/workflows/instagram.yml/dispatches");
  dispatches.push(options);
  return new Response(null, { status: answers.shift() ?? 204 });
};
beforeEach(() => { dispatches = []; answers = []; });

function environment() {
  const map = new Map();
  const object = new PostImages({ storage: {
    get: async key => map.get(key), put: async (key, value) => { map.set(key, value); },
    list: async () => new Map(map), delete: async keys => { keys.forEach(key => map.delete(key)); },
  } });
  return { map, env: { IMAGES: { idFromName: name => name, get: () => object }, GITHUB_DISPATCH_TOKEN: "secret", RETRY_MS: 0 } };
}
const jpeg = (...rest) => new Uint8Array([0xff, 0xd8, 0xff, ...rest]);
const put = async (env, body, token) => worker.fetch(new Request("https://post.test/image", { method: "PUT", body, headers: token ? { Authorization: `Bearer ${token}` } : {} }), env);
const at = iso => ({ scheduledTime: Date.parse(iso) });

test("the signal leaves once a day, at 6:00 in Belgium in summer and in winter", async () => {
  const { env } = environment();
  for (const time of ["2026-12-30T04:00:00Z", "2026-07-01T05:00:00Z"]) await worker.scheduled(at(time), env);
  assert.equal(dispatches.length, 0);
  for (const time of ["2026-12-30T05:00:00Z", "2026-07-01T04:00:00Z"]) await worker.scheduled(at(time), env);
  assert.equal(dispatches.length, 2);
  assert.deepEqual(JSON.parse(dispatches[0].body), { ref: "main", inputs: { publier: "true" } });
});

test("no signal without the secret, three tries when GitHub is down", async () => {
  const { env } = environment();
  await worker.scheduled(at("2026-12-30T05:00:00Z"), { ...env, GITHUB_DISPATCH_TOKEN: undefined });
  assert.equal(dispatches.length, 0);
  answers = [503, 204];
  await worker.scheduled(at("2026-12-30T05:00:00Z"), env);
  assert.equal(dispatches.length, 2);
  answers = [401, 401, 401];
  await assert.rejects(worker.scheduled(at("2026-12-30T05:00:00Z"), env), /401/);
});

test("only the Instagram workflow on main stores a picture", async () => {
  const { env, map } = environment();
  for (const token of [undefined, "a.b.c", await sign({ ref: "refs/pull/1/merge" }), await sign({ repository: "autre/depot" }),
    await sign({ aud: "letec-relay" }), await sign({ workflow_ref: "vidgame/letec-plus/.github/workflows/web.yml@refs/heads/main" })]) {
    assert.equal((await put(env, jpeg(1), token)).status, 401);
  }
  assert.equal(map.size, 0);
});

test("a picture is public under its own address, and only JPEG of a sane size", async () => {
  const { env } = environment(), token = await sign();
  const { url } = await (await put(env, jpeg(1, 2), token)).json();
  const response = await worker.fetch(new Request(url), env);
  assert.equal(response.headers.get("Content-Type"), "image/jpeg");
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), jpeg(1, 2));
  assert.equal((await put(env, new Uint8Array([1, 2, 3]), token)).status, 415);
  assert.equal((await put(env, jpeg(...new Uint8Array(1)).slice(0, 0), token)).status, 415);
  const big = new Uint8Array(1_500_001); big.set(jpeg());
  assert.equal((await put(env, big, token)).status, 413);
  for (const path of ["/", "/image", "/image/autre.jpg", "/image/../x"]) assert.equal((await worker.fetch(new Request(`https://post.test${path}`), env)).status, 404);
});

test("the oldest pictures go first", async () => {
  const { env, map } = environment(), token = await sign();
  map.set("/image/20200101000000-a.jpg", jpeg());
  for (let i = 0; i < 3; i++) await put(env, jpeg(i), token);
  assert.equal(map.size, 3);
  assert.ok(!map.has("/image/20200101000000-a.jpg"));
});
