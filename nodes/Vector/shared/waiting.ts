/**
 * Send-and-wait answers given inside Vector. The execution is paused in n8n's database; this module remembers which
 * Vector message belongs to which paused execution, watches for a reaction or a reply on it, and resumes the
 * execution by POSTing to its signed resume URL, exactly like a click on the link would.
 *
 * The list is saved in the bot's data folder so answers still count after n8n restarts (as soon as any Vector node
 * starts the bot again).
 */
import * as fs from "node:fs";
import * as path from "node:path";
import type { PooledBot } from "./pool";

export interface Waiting {
  messageId: string;
  chatId: string;
  responseType: "approval" | "freeText" | "customForm";
  /** Emoji that approve / decline (approval only). */
  approve?: string;
  decline?: string;
  /** Signed resume URLs. */
  approveUrl: string;
  declineUrl?: string;
  /** Only these npubs may answer (empty: anyone in the chat). */
  allowed?: string[];
  /** ms since epoch; dropped afterwards. */
  until: number;
}

const watched = new WeakSet<object>();
const lists = new Map<string, Waiting[]>();

const file = (bot: PooledBot) => path.join(bot.dataDir, "n8n-waiting.json");

function load(bot: PooledBot): Waiting[] {
  let list = lists.get(bot.key);
  if (list) return list;
  try {
    list = JSON.parse(fs.readFileSync(file(bot), "utf8")) as Waiting[];
  } catch {
    list = [];
  }
  list = list.filter((w) => w.until > Date.now());
  lists.set(bot.key, list);
  return list;
}

function save(bot: PooledBot): void {
  const list = (lists.get(bot.key) ?? []).filter((w) => w.until > Date.now());
  lists.set(bot.key, list);
  try {
    fs.writeFileSync(file(bot), JSON.stringify(list, null, 1));
  } catch {
    // The folder is gone or read-only: answers still work until n8n restarts.
  }
}

export function add(bot: PooledBot, w: Waiting): void {
  load(bot).push(w);
  save(bot);
  watch(bot);
}

export function pending(bot: PooledBot): Waiting[] {
  return [...load(bot)];
}

/** Hook for tests: how a resume URL is called. */
export let post = async (url: string, body: Record<string, unknown>): Promise<void> => {
  // n8n answers 409 while the execution is still finishing the step that paused it (a very quick answer),
  // so try again for a while before giving up.
  for (let attempt = 0; ; attempt++) {
    const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (r.ok) return;
    if (r.status !== 409 || attempt >= 15) throw new Error(`n8n answered ${r.status}`);
    await new Promise((res) => setTimeout(res, 2000));
  }
};
export function setPost(fn: typeof post): void {
  post = fn;
}

async function answer(bot: PooledBot, w: Waiting, url: string, body: Record<string, unknown>): Promise<void> {
  const list = load(bot);
  const at = list.indexOf(w);
  if (at < 0) return; // answered already
  list.splice(at, 1);
  save(bot);
  try {
    await post(url, { ...body, via: "vector" });
    await bot.native.call("channel_react", { id: w.chatId, message_id: w.messageId, emoji: "👌" }, null).catch(() => undefined);
  } catch (e) {
    bot.client.emit("warn", `couldn't resume the n8n execution waiting on ${w.messageId}: ${(e as Error).message}`);
    list.push(w); // let a later answer try again
    save(bot);
  }
}

/** Start watching this bot's events (once per bot). Called when the bot starts, and on every add(). */
export function watch(bot: PooledBot): void {
  if (watched.has(bot.client)) return;
  watched.add(bot.client);
  load(bot);
  bot.client.on("raw", (ev: any) => {
    const list = lists.get(bot.key);
    if (!list?.length) return;
    if (ev?.type === "reaction_add") {
      const by = ev.reaction?.author_id;
      const id = ev.message?.id ?? ev.reaction?.reference_id;
      const w = list.find((x) => x.messageId === id && x.responseType === "approval");
      if (!w || !by || by === bot.npub || (w.allowed?.length && !w.allowed.includes(by))) return;
      const emoji = ev.reaction?.emoji;
      if (emoji === w.approve) void answer(bot, w, w.approveUrl, { approved: true, by });
      else if (w.declineUrl && emoji === w.decline) void answer(bot, w, w.declineUrl, { approved: false, by });
    } else if (ev?.type === "message") {
      const m = ev.message?.message;
      const by = ev.message?.author;
      if (!m?.replied_to || !by || by === bot.npub) return;
      const w = list.find((x) => x.messageId === m.replied_to && x.responseType === "freeText");
      if (!w || (w.allowed?.length && !w.allowed.includes(by))) return;
      void answer(bot, w, w.approveUrl, { text: m.content ?? "", by });
    }
  });
}
