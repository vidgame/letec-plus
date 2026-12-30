// Meta's Graph API, shared by the Instagram and Facebook posts of the morning.
import { brusselsNow } from "../src/time.ts";

const API = "https://graph.facebook.com/v27.0";
export type Fetch = (url: string, options?: RequestInit) => Promise<Response>;

/** A refusal by Meta: nothing was done. Any other error (network, 5xx) leaves a doubt. */
export class Refused extends Error {}

export class Graph {
  protected readonly token: string;
  protected readonly fetch: Fetch;
  protected readonly wait: (ms: number) => Promise<unknown>;
  /** `secret`: name of the GitHub secret, for the message when it is missing. */
  constructor(secret: string, token: string | undefined, fetcher: Fetch = fetch, wait = (ms: number) => new Promise(done => setTimeout(done, ms))) {
    if (!token?.trim()) throw new Error(`${secret} est absent.`);
    this.token = token.trim();
    this.fetch = fetcher;
    this.wait = wait;
  }

  /** The token goes in a header, never in an address or a message. A form carries a file. */
  async call(path: string, body?: object | FormData, token = this.token): Promise<any> {
    const form = body instanceof FormData;
    const response = await this.fetch(`${API}/${path}`, {
      method: body ? "POST" : "GET", signal: AbortSignal.timeout(form ? 60_000 : 30_000),
      headers: { Authorization: `Bearer ${token}`, ...(body && !form ? { "Content-Type": "application/json" } : {}) },
      ...(body ? { body: form ? body : JSON.stringify(body) } : {}),
    });
    const answer: any = await response.json().catch(() => ({}));
    if (response.ok && !answer.error) return answer;
    const message = `${path.split("?")[0]} : réponse ${response.status}, code ${answer.error?.code ?? "?"}, ${answer.error?.message ?? "sans détail"}`;
    throw response.status >= 400 && response.status < 500 ? new Refused(message) : new Error(message);
  }
}

/** Is it today's post? Recognised by the first line of its text, which names the day, and by its date. */
export function isPostOfDay(text: string | undefined, time: string, caption: string, at: number) {
  return !!text?.startsWith(caption.split("\n")[0]) && brusselsNow(Date.parse(time.replace(/\+0000$/, "Z"))).date === brusselsNow(at).date;
}
