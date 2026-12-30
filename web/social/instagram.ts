// The Instagram API (Meta "Unified login"): the few calls of the morning post. Tested in instagram.test.ts.
import { Graph, isPostOfDay, Refused, type Fetch } from "./graph.ts";

export class Instagram extends Graph {
  constructor(token: string | undefined, fetcher?: Fetch, wait?: (ms: number) => Promise<unknown>) { super("INSTAGRAM_TOKEN", token, fetcher, wait); }

  /** The one account the token opens. With several, publishing on the wrong one would be too easy. */
  async account(): Promise<{ id: string; username: string }> {
    const accounts = (await this.call("me/assigned_instagram_accounts?fields=id,username")).data ?? [];
    if (accounts.length !== 1) throw new Error(`Le jeton doit ouvrir un seul compte Instagram, il en ouvre ${accounts.length}.`);
    return accounts[0];
  }

  /** Today's post, recognised by the first line of its caption, which names the day. */
  async postOfDay(account: string, caption: string, at: number): Promise<{ id: string; permalink?: string } | undefined> {
    const posts = (await this.call(`${account}/media?fields=id,caption,timestamp,permalink&limit=25`)).data ?? [];
    return posts.find((p: any) => isPostOfDay(p.caption, p.timestamp, caption, at));
  }

  /** Publishes once. `upload` puts the picture at a public address, only when there is something to publish. */
  async publish(caption: string, altText: string, at: number, upload: () => Promise<string>): Promise<{ already: boolean; username: string; permalink?: string }> {
    const { id: account, username } = await this.account();
    const existing = await this.postOfDay(account, caption, at);
    if (existing) return { already: true, username, permalink: existing.permalink };

    const { id: container } = await this.call(`${account}/media`, { image_url: await upload(), caption, alt_text: altText });
    for (let attempt = 0; ; attempt++) {
      const { status_code: status, status: detail } = await this.call(`${container}?fields=status_code,status`);
      if (status === "FINISHED") break;
      if (status !== "IN_PROGRESS") throw new Error(`Instagram refuse l’image : ${status}, ${detail ?? "sans détail"}`);
      if (attempt >= 20) throw new Error("Instagram n’a pas fini de préparer l’image après 5 minutes.");
      await this.wait(15_000);
    }

    let id: string | undefined;
    try {
      ({ id } = await this.call(`${account}/media_publish`, { creation_id: container }));
    } catch (error) {
      if (error instanceof Refused) throw error;
      // No clear answer: the post may be online. Never sent again, only looked for.
      await this.wait(30_000);
      const found = await this.postOfDay(account, caption, at).catch(() => undefined);
      if (!found) throw new Error(`Publication incertaine, à vérifier sur @${username} : ${(error as Error).message}`);
      return { already: false, username, permalink: found.permalink };
    }
    // The post is online: a failure to read its address must not look like a failure to publish.
    const { permalink } = await this.call(`${id}?fields=permalink`).catch(() => ({}));
    return { already: false, username, permalink };
  }
}
