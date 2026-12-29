// The Worker of the morning Instagram post (web/README.md), apart from the relay so that it can never disturb the live
// feeds. It does two things: start the GitHub workflow at 6:00 Belgian time (GitHub's own schedule is often late), and
// hold the picture at a public address for the few seconds Instagram needs to fetch it.
import { verifyGitHubToken } from "../cloudflare/github-oidc.mjs";

const REPOSITORY = "vidgame/letec-plus";
const WORKFLOW = "instagram.yml";
const HOUR = 6;
const MAX_BYTES = 1_500_000; // a Durable Object value holds 2 MB
const KEPT = 3;
const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
const text = (body, status) => new Response(`${body}\n`, { status, headers });

const belgianHour = at => Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Brussels", hour: "2-digit", hourCycle: "h23" }).format(at));

/** Only the Instagram workflow, on the main branch, may store a picture. */
async function allowed(request) {
  const supplied = request.headers.get("Authorization") || "";
  if (!/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/.test(supplied)) return false;
  try {
    const claims = await verifyGitHubToken(supplied.slice(7), { repository: REPOSITORY, audience: "halte-post", ref: "refs/heads/main" });
    return claims.workflow_ref === `${REPOSITORY}/.github/workflows/${WORKFLOW}@refs/heads/main`;
  } catch (error) {
    console.warn("Jeton GitHub refusé", error.message);
    return false;
  }
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    const reading = request.method === "GET" || request.method === "HEAD";
    if (!(pathname === "/image" && request.method === "PUT") && !(reading && /^\/image\/[\w-]+\.jpg$/.test(pathname))) return text("Introuvable", 404);
    if (!reading && !(await allowed(request))) return text("Jeton requis", 401);
    return env.IMAGES.get(env.IMAGES.idFromName("images")).fetch(request);
  },

  // Runs at 4:00 and 5:00 UTC (wrangler.toml): one of them is 6:00 in Belgium, in summer or in winter.
  // Without the GITHUB_DISPATCH_TOKEN secret the signal is off.
  async scheduled(controller, env) {
    if (belgianHour(controller.scheduledTime) !== HOUR) return;
    if (!env.GITHUB_DISPATCH_TOKEN) return console.log("Signal désactivé : pas de GITHUB_DISPATCH_TOKEN");
    let error = "";
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt) await new Promise(done => setTimeout(done, env.RETRY_MS ?? 5000));
      try {
        const response = await fetch(`https://api.github.com/repos/${REPOSITORY}/actions/workflows/${WORKFLOW}/dispatches`, {
          method: "POST", signal: AbortSignal.timeout(10_000),
          headers: { Authorization: `Bearer ${env.GITHUB_DISPATCH_TOKEN}`, Accept: "application/vnd.github+json",
            "Content-Type": "application/json", "User-Agent": "halte-post", "X-GitHub-Api-Version": "2022-11-28" },
          body: JSON.stringify({ ref: "main", inputs: { publier: "true" } }),
        });
        await response.body?.cancel();
        if (response.ok) return;
        error = `réponse ${response.status}`;
      } catch (e) { error = e.message; }
    }
    // A signal sent twice is harmless: the workflow looks for the day's post before publishing.
    throw new Error(`Signal de 6h non transmis : ${error}`);
  },
};

export class PostImages {
  constructor(state) { this.storage = state.storage; }

  async fetch(request) {
    const url = new URL(request.url);
    if (request.method !== "PUT") {
      const bytes = await this.storage.get(url.pathname);
      if (!bytes) return text("Introuvable", 404);
      return new Response(request.method === "HEAD" ? null : bytes, { headers: { ...headers, "Content-Type": "image/jpeg", "Content-Length": String(bytes.byteLength) } });
    }
    if (Number(request.headers.get("Content-Length")) > MAX_BYTES) return text("Image trop lourde", 413);
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.byteLength > MAX_BYTES) return text("Image trop lourde", 413);
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) return text("JPEG attendu", 415);
    // Named after its time, so that the oldest go first, and its content, so that no cache serves another picture.
    const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].slice(0, 6).map(b => b.toString(16).padStart(2, "0")).join("");
    const path = `/image/${new Date().toISOString().replace(/\D/g, "").slice(0, 14)}-${hash}.jpg`;
    await this.storage.put(path, bytes);
    const paths = [...(await this.storage.list({ prefix: "/image/" })).keys()].sort();
    if (paths.length > KEPT) await this.storage.delete(paths.slice(0, -KEPT));
    return Response.json({ url: `${url.origin}${path}` }, { status: 201, headers });
  }
}
