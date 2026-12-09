// Verifies a GitHub Actions OIDC token (RS256 JWT signed by token.actions.githubusercontent.com).
// A workflow with `permissions: id-token: write` asks GitHub for one; the relay checks the signature and the claims,
// so no shared secret has to be copied between Cloudflare and GitHub.

const ISSUER = "https://token.actions.githubusercontent.com";
const JWKS_URL = `${ISSUER}/.well-known/jwks`;
const JWKS_TTL_MS = 60 * 60 * 1000;
const CLOCK_SKEW_SECONDS = 60;
// An unknown key id fetches the key set again, but not more often than this: a forged token cannot make the relay
// call GitHub on every request.
const JWKS_MIN_REFETCH_MS = 60 * 1000;

let jwks = { at: 0, keys: [] };

export function resetGitHubKeys() {
  jwks = { at: 0, keys: [] };
}

function base64url(text) {
  const base64 = text.replaceAll("-", "+").replaceAll("_", "/").padEnd(Math.ceil(text.length / 4) * 4, "=");
  return Uint8Array.from(atob(base64), char => char.charCodeAt(0));
}

const json = part => JSON.parse(new TextDecoder().decode(base64url(part)));

async function signingKey(kid) {
  let jwk = Date.now() - jwks.at < JWKS_TTL_MS ? jwks.keys.find(key => key.kid === kid) : null;
  if (!jwk && Date.now() - jwks.at >= JWKS_MIN_REFETCH_MS) {
    // Unknown key: GitHub may have rotated them. One fetch, then the cached set again.
    const response = await fetch(JWKS_URL, { headers: { Accept: "application/json" } });
    if (!response.ok) throw new Error(`Clés GitHub indisponibles (${response.status})`);
    jwks = { at: Date.now(), keys: (await response.json()).keys || [] };
    jwk = jwks.keys.find(key => key.kid === kid);
  }
  if (!jwk || jwk.kty !== "RSA") throw new Error("Clé de signature inconnue");
  return crypto.subtle.importKey("jwk", { kty: "RSA", n: jwk.n, e: jwk.e }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false, ["verify"]);
}

/** Returns the claims, or throws. `expected`: { repository, audience, ref }. */
export async function verifyGitHubToken(token, expected, now = Date.now() / 1000) {
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("Jeton mal formé");
  const header = json(parts[0]);
  if (header.alg !== "RS256" || typeof header.kid !== "string") throw new Error("Algorithme refusé");
  const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", await signingKey(header.kid), base64url(parts[2]),
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
  if (!valid) throw new Error("Signature invalide");
  const claims = json(parts[1]);
  if (claims.iss !== ISSUER) throw new Error("Émetteur refusé");
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!audiences.includes(expected.audience)) throw new Error("Audience refusée");
  if (!(claims.exp > now - CLOCK_SKEW_SECONDS) || (claims.nbf && claims.nbf > now + CLOCK_SKEW_SECONDS)) {
    throw new Error("Jeton expiré");
  }
  if (claims.repository !== expected.repository) throw new Error("Dépôt refusé");
  if (expected.ref && claims.ref !== expected.ref) throw new Error("Branche refusée");
  return claims;
}
