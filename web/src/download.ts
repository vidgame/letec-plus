// Downloads that do not wait for ever. On a bad signal a connection can go silent without being cut: no answer, no error,
// and fetch() alone would wait for minutes. The time a file takes does not matter, only silence does.

/** Long on purpose: at 100 kbit/s, a small file can wait more than a minute behind the map, which this code cannot see
 *  coming. The page offers to try again after 15 s (main.ts); this is for what nobody is looking at. */
export const SILENCE_MS = 180_000;

/** Nothing came for SILENCE_MS, or the user would rather ask again (`asked`). */
export class SilentConnection extends Error {
  readonly asked: boolean;
  constructor(url: string, asked = false) {
    super(`SilentConnection: ${url}`);
    this.name = "SilentConnection";
    this.asked = asked;
  }
}

/** The downloads under way. Those from one server share a connection: while one of them moves on, the others are only
 *  waiting their turn. Another server that answers (live data, every 20 s) says nothing about them. */
const running = new Map<() => void, string>();
const drops = new Set<() => void>();
/** Drops the downloads under way, for them to be asked again. */
export const askAgain = () => { for (const drop of [...drops]) drop(); };
const serverOf = (url: string) => /^https?:\/\/[^/]+/.exec(url)?.[0] ?? "";

/** Like fetch(), once the whole answer is here; SilentConnection when nothing comes any more. */
export async function download(url: string, init?: RequestInit): Promise<Response> {
  const stop = new AbortController(), server = serverOf(url);
  let timer: ReturnType<typeof setTimeout> | undefined, asked = false;
  const drop = () => { asked = true; stop.abort(); };
  const again = () => { clearTimeout(timer); timer = setTimeout(() => stop.abort(), SILENCE_MS); };
  const heard = () => { for (const [other, from] of running) if (from === server) other(); };
  running.set(again, server);
  drops.add(drop);
  again();
  try {
    const response = await fetch(url, { ...init, signal: stop.signal });
    heard();
    if (!response.ok || !response.body) return response;
    const parts: BlobPart[] = [], reader = response.body.getReader();
    for (let read = await reader.read(); !read.done; read = await reader.read()) { parts.push(read.value); heard(); }
    return new Response(new Blob(parts), { status: response.status, headers: response.headers });
  } catch (error) {
    throw stop.signal.aborted ? new SilentConnection(url, asked) : error;
  } finally {
    clearTimeout(timer);
    running.delete(again);
    drops.delete(drop);
  }
}
