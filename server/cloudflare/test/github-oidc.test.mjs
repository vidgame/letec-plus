// GitHub Actions OIDC tokens: signature, claims and key-set fetching, with a local RSA key and a fake JWKS endpoint.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { resetGitHubKeys, verifyGitHubToken } from "../github-oidc.mjs";

const ISSUER = "https://token.actions.githubusercontent.com";
const expected = { repository: "vidgame/letec-plus", audience: "letec-relay", ref: "refs/heads/main" };
const now = 1_800_000_000;

const pair = await crypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
  true, ["sign", "verify"]);
const other = await crypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
  true, ["sign", "verify"]);
const publicJwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "k1" };

const b64 = data => Buffer.from(typeof data === "string" ? data : JSON.stringify(data)).toString("base64url");
async function sign(claims, { header = { alg: "RS256", kid: "k1" }, key = pair.privateKey } = {}) {
  const body = `${b64(header)}.${b64(claims)}`;
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(body));
  return `${body}.${Buffer.from(signature).toString("base64url")}`;
}
const claims = (extra = {}) => ({
  iss: ISSUER, aud: "letec-relay", exp: now + 300, nbf: now - 10,
  repository: "vidgame/letec-plus", ref: "refs/heads/main", ...extra,
});

let fetches = 0;
let jwksResponse = () => Response.json({ keys: [publicJwk] });
globalThis.fetch = async url => {
  assert.equal(url, `${ISSUER}/.well-known/jwks`);
  fetches++;
  return jwksResponse();
};
beforeEach(() => {
  resetGitHubKeys();
  fetches = 0;
  jwksResponse = () => Response.json({ keys: [publicJwk] });
});

const rejects = (token, message, exp = expected) => assert.rejects(verifyGitHubToken(token, exp, now), { message });

test("a valid token returns its claims, and the key set is fetched once", async () => {
  const result = await verifyGitHubToken(await sign(claims()), expected, now);
  assert.equal(result.repository, "vidgame/letec-plus");
  await verifyGitHubToken(await sign(claims({ aud: ["autre", "letec-relay"] })), expected, now);
  assert.equal(fetches, 1);
});

test("malformed tokens and other algorithms are refused before any network call", async () => {
  await rejects("abc", "Jeton mal formé");
  await rejects("a.b.c.d", "Jeton mal formé");
  await rejects(await sign(claims(), { header: { alg: "none", kid: "k1" } }), "Algorithme refusé");
  await rejects(await sign(claims(), { header: { alg: "HS256", kid: "k1" } }), "Algorithme refusé");
  await rejects(await sign(claims(), { header: { alg: "RS256" } }), "Algorithme refusé");
  assert.equal(fetches, 0);
});

test("a token signed by another key, or altered, is refused", async () => {
  await rejects(await sign(claims(), { key: other.privateKey }), "Signature invalide");
  const [h, , s] = (await sign(claims())).split(".");
  await rejects(`${h}.${b64(claims({ repository: "attaquant/depot" }))}.${s}`, "Signature invalide");
});

test("every claim is checked", async () => {
  await rejects(await sign(claims({ iss: "https://example.invalid" })), "Émetteur refusé");
  await rejects(await sign(claims({ aud: "autre" })), "Audience refusée");
  await rejects(await sign(claims({ aud: ["a", "b"] })), "Audience refusée");
  await rejects(await sign(claims({ exp: now - 61 })), "Jeton expiré");
  await rejects(await sign(claims({ exp: undefined })), "Jeton expiré");
  await rejects(await sign(claims({ nbf: now + 61 })), "Jeton expiré");
  await rejects(await sign(claims({ repository: "vidgame/track" })), "Dépôt refusé");
  await rejects(await sign(claims({ ref: "refs/heads/feature" })), "Branche refusée");
  await rejects(await sign(claims({ ref: "refs/pull/1/merge" })), "Branche refusée");
});

test("a minute of clock skew is tolerated, and the branch is optional", async () => {
  await verifyGitHubToken(await sign(claims({ exp: now - 59, nbf: now + 59 })), expected, now);
  await verifyGitHubToken(await sign(claims({ ref: "refs/heads/feature" })), { ...expected, ref: undefined }, now);
});

test("unknown key ids refetch the key set at most once a minute", async () => {
  await verifyGitHubToken(await sign(claims()), expected, now);
  await rejects(await sign(claims(), { header: { alg: "RS256", kid: "inconnu" } }), "Clé de signature inconnue");
  await rejects(await sign(claims(), { header: { alg: "RS256", kid: "autre" } }), "Clé de signature inconnue");
  assert.equal(fetches, 1, "a forged kid cannot make the relay call GitHub on every request");
});

test("key-set outages and non-RSA keys are reported", async () => {
  jwksResponse = () => new Response("", { status: 503 });
  await rejects(await sign(claims()), "Clés GitHub indisponibles (503)");
  resetGitHubKeys();
  jwksResponse = () => Response.json({ keys: [{ ...publicJwk, kty: "EC" }] });
  await rejects(await sign(claims()), "Clé de signature inconnue");
  resetGitHubKeys();
  jwksResponse = () => Response.json({});
  await rejects(await sign(claims()), "Clé de signature inconnue");
});
