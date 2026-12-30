// The Facebook Page of the morning post: the same picture as Instagram, sent directly. Tested in facebook.test.ts.
import { Graph, isPostOfDay, Refused, type Fetch } from "./graph.ts";

export interface Page { id: string; name: string; token: string; tasks: string[] }
const address = (post: string) => `https://www.facebook.com/${post}`;

export class Facebook extends Graph {
  constructor(token: string | undefined, fetcher?: Fetch, wait?: (ms: number) => Promise<unknown>) { super("FACEBOOK_TOKEN", token, fetcher, wait); }

  /** The one Page the token opens, with the Page's own token, needed to publish in its name. */
  async page(): Promise<Page> {
    const pages = (await this.call("me/accounts?fields=id,name,access_token,tasks")).data ?? [];
    if (pages.length !== 1) throw new Error(`Le jeton doit ouvrir une seule Page Facebook, il en ouvre ${pages.length}.`);
    const { id, name, access_token: token, tasks = [] } = pages[0];
    if (!token) throw new Error(`Facebook ne donne pas le jeton de la Page ${name}.`);
    return { id, name, token, tasks };
  }

  async postOfDay(page: Page, caption: string, at: number): Promise<string | undefined> {
    const posts = (await this.call(`${page.id}/published_posts?fields=id,message,created_time&limit=25`, undefined, page.token)).data ?? [];
    return posts.find((p: any) => isPostOfDay(p.message, p.created_time, caption, at))?.id;
  }

  /** Publishes once. */
  async publish(caption: string, altText: string, at: number, image: Uint8Array<ArrayBuffer>): Promise<{ already: boolean; name: string; permalink: string }> {
    const page = await this.page(), { name } = page;
    const existing = await this.postOfDay(page, caption, at);
    if (existing) return { already: true, name, permalink: address(existing) };

    const form = new FormData();
    form.set("caption", caption);
    form.set("alt_text_custom", altText);
    form.set("source", new Blob([image], { type: "image/jpeg" }), "image.jpg");
    try {
      const { id, post_id: post } = await this.call(`${page.id}/photos`, form, page.token);
      return { already: false, name, permalink: address(post ?? id) };
    } catch (error) {
      if (error instanceof Refused) throw error;
      // No clear answer: the post may be online. Never sent again, only looked for.
      await this.wait(30_000);
      const found = await this.postOfDay(page, caption, at).catch(() => undefined);
      if (!found) throw new Error(`Publication incertaine, à vérifier sur la Page ${name} : ${(error as Error).message}`);
      return { already: false, name, permalink: address(found) };
    }
  }
}
