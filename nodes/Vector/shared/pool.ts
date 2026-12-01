/**
 * One long-lived Vector client per bot key, shared by every Vector node in this n8n process.
 *
 * Logging in to Vector means opening relay connections and syncing state, which takes seconds. Discord's node can
 * make one HTTP call per operation; a Vector bot is a peer that has to stay online. So the first node that uses a
 * credential starts the bot, and every later execution (and the trigger) reuses it.
 */
import { createHash } from "node:crypto";
import * as os from "node:os";
import * as path from "node:path";
import * as fs from "node:fs";
import { Client, nativeModule, type NativeBot } from "vector-sdk-js";

export interface BotCredentials {
  /** nsec1… or 64-char hex secret key. Empty when a mnemonic is used. */
  secretKey?: string;
  mnemonic?: string;
  password?: string;
  dataDir?: string;
  invitePolicy?: "manual" | "public";
  whitelist?: string;
}

export interface PooledBot {
  readonly key: string;
  readonly client: Client;
  readonly native: NativeBot;
  readonly npub: string;
  readonly dataDir: string;
}

interface Entry {
  ready: Promise<PooledBot>;
  bot?: PooledBot;
}

const pool = new Map<string, Entry>();
const READY_TIMEOUT_MS = Number(process.env.VECTOR_N8N_READY_TIMEOUT_MS ?? 120_000);

/** Where a bot keeps its database: the credential's folder, or ~/.n8n/vector/<key>. */
export function defaultDataDir(key: string): string {
  const base = process.env.N8N_USER_FOLDER ? path.join(process.env.N8N_USER_FOLDER, ".n8n") : path.join(os.homedir(), ".n8n");
  return path.join(base, "vector", key);
}

/** A stable, non-secret id for a credential: never the key itself. */
export function poolKey(c: BotCredentials): string {
  const secret = (c.secretKey || c.mnemonic || "").trim();
  return createHash("sha256").update(`${secret}\0${c.dataDir ?? ""}`).digest("hex").slice(0, 16);
}

export function checkCredentials(c: BotCredentials): string | null {
  const key = (c.secretKey ?? "").trim();
  if (!key && !(c.mnemonic ?? "").trim()) return "Enter the bot's secret key (nsec1…) or its recovery phrase.";
  if (key && !key.startsWith("nsec1") && !/^[0-9a-f]{64}$/i.test(key)) {
    return "The secret key should start with nsec1 (or be 64 hex characters). An npub is the public key: use the nsec.";
  }
  return null;
}

/** Get the running bot for these credentials, starting it on first use. */
export function getBot(c: BotCredentials): Promise<PooledBot> {
  const problem = checkCredentials(c);
  if (problem) return Promise.reject(new Error(problem));
  const key = poolKey(c);
  let entry = pool.get(key);
  if (!entry && pool.size) {
    // vector_core keeps process-wide state: a second account in the same process would corrupt the first.
    return Promise.reject(
      new Error(
        "This n8n is already running a different Vector bot. One n8n process can run one Vector bot account: use the same credential everywhere, or run another n8n instance for another bot.",
      ),
    );
  }
  if (!entry) {
    entry = { ready: start(key, c) };
    pool.set(key, entry);
    const e = entry;
    entry.ready.then((b) => (e.bot = b)).catch(() => pool.delete(key));
  }
  return entry.ready;
}

async function start(key: string, c: BotCredentials): Promise<PooledBot> {
  const dataDir = (c.dataDir ?? "").trim() || defaultDataDir(key);
  fs.mkdirSync(dataDir, { recursive: true });
  const whitelist = (c.whitelist ?? "").split(/[\s,]+/).filter(Boolean);
  const client = new Client({
    dataDir,
    invitePolicy: c.invitePolicy ?? "manual",
    whitelist: whitelist.length ? whitelist : undefined,
    mnemonic: (c.mnemonic ?? "").trim() || undefined,
    password: (c.password ?? "") || undefined,
    // Replies are ordered after the message they answer; workflows want prompt sends.
    replyOrdering: false,
  });
  // A client with no 'error' listener would crash n8n on the first relay hiccup.
  client.on("error", () => undefined);
  const ready = new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`Vector didn't finish connecting within ${READY_TIMEOUT_MS / 1000}s`)), READY_TIMEOUT_MS);
    client.once("clientReady", () => (clearTimeout(t), resolve()));
  });
  try {
    await client.login((c.secretKey ?? "").trim() || undefined);
    await ready;
  } catch (e) {
    await client.destroy().catch(() => undefined);
    throw e;
  }
  return { key, client, native: client._native(), npub: client.user!.id, dataDir };
}

/** Stop every pooled bot (tests, and n8n shutdown). */
export async function stopAll(): Promise<void> {
  const all = [...pool.values()];
  pool.clear();
  for (const e of all) {
    const b = await e.ready.catch(() => null);
    await b?.client.destroy().catch(() => undefined);
  }
}

/** Running bots, for tests. */
export function pooled(): string[] {
  return [...pool.keys()];
}

/** The SDK version and compiled features, or why the native addon didn't load. */
export function sdkInfo(): { version: string; features: string[] } | { error: string } {
  try {
    const n = nativeModule();
    return { version: n.sdkVersion(), features: n.features() };
  } catch (e) {
    return { error: (e as Error).message };
  }
}
