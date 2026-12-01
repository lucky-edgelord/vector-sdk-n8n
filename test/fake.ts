/**
 * Test doubles: a fake native Vector bot (records calls, answers from handlers, lets tests push events) and minimal
 * n8n execute / trigger / webhook contexts. No network anywhere.
 */
import { setNativeModule, type NativeBot, type NativeModule } from "vector-sdk-js";

type CallResult = { value: any; bytes?: Buffer | null };
import type { IDataObject, INodeExecutionData } from "n8n-workflow";

export const BOT = "npub1" + "b".repeat(58);
export const ALICE = "npub1" + "a".repeat(58);
export const COMMUNITY = "c".repeat(64);
export const CHANNEL = "d".repeat(64);
export const NSEC = "nsec1" + "x".repeat(58);

export class FakeBot implements NativeBot {
  readonly npub = BOT;
  calls: { method: string; args: any; data?: Buffer | null }[] = [];
  commands: { name: string; description: string; args: any }[] = [];
  xdc: any[] = [];
  handlers: Record<string, (args: any, data?: Buffer | null) => any> = {};
  bytes: Record<string, (args: any) => Buffer | null> = {};
  private queue: any[] = [];
  private waiters: ((ev: any) => void)[] = [];
  private nextId = 1;
  stopped = false;

  constructor() {
    this.handlers = {
      communities: () => [COMMUNITY],
      community_name: () => "Test Community",
      community_description: () => "A test",
      community_owner: () => BOT,
      community_channel_infos: () => [
        { channel_id: CHANNEL, name: "bot-test", category_id: null, private: false, topic: "", view: "chat" },
        { channel_id: "e".repeat(64), name: "lounge", category_id: null, private: false, topic: "", view: "voice" },
      ],
      community_channels: () => [{ channel_id: CHANNEL, name: "bot-test", private: false, readable: true }],
      community_categories: () => [{ category_id: "f".repeat(64), name: "Main" }],
      community_roles: () => [{ id: "r1", name: "Mod", color: 0xff0000, permissions: 8 }],
      community_everyone_permissions: () => 0,
      community_members: () => [ALICE, BOT],
      community_admins: () => [],
      member_roles: () => [],
      community_nicknames: () => ({}),
      community_timeouts: () => ({}),
      channel_community: () => COMMUNITY,
      channel_send: () => `m${this.nextId++}`,
      channel_send_bytes: () => `m${this.nextId++}`,
      channel_react: () => null,
      message: () => null,
      cached_profile: (a) => ({ name: a.npub === ALICE ? "alice" : "bot" }),
      fetch_profile: (a) => ({ name: a.npub === ALICE ? "alice" : "bot" }),
      emojis: () => [],
      channel_typing: () => null,
      community_create_role: () => "r2",
      community_create_channel: () => "9".repeat(64),
      channel_info: (a) => ({ channel_id: a.id, name: "bot-test", view: "chat" }),
      role_info: (a) => ({ id: a.role_id, name: "Mod", permissions: 2 ** 3 + 2 ** 4 }),
      channel_join_voice: () => ({ call: 7, channel_id: "e".repeat(64) }),
    };
  }

  async start(): Promise<void> {
    queueMicrotask(() => this.push({ type: "ready", communities: [COMMUNITY] }));
    await new Promise<void>((r) => {
      const check = () => (this.stopped ? r() : setTimeout(check, 20));
      check();
    });
  }
  push(ev: any): void {
    const w = this.waiters.shift();
    if (w) w(ev);
    else this.queue.push(ev);
  }
  async nextEvent(): Promise<any> {
    if (this.queue.length) return this.queue.shift();
    if (this.stopped) return null;
    return new Promise((r) => this.waiters.push(r));
  }
  stop(): void {
    this.stopped = true;
    for (const w of this.waiters.splice(0)) w(null);
  }
  async logout(): Promise<void> {}
  registerCommand(name: string, description: string, args: unknown): void {
    this.commands.push({ name, description, args });
  }
  registerXdc(options: unknown): number {
    this.xdc.push(options);
    return this.xdc.length;
  }
  async call(method: string, args?: any, data?: Buffer | null): Promise<CallResult> {
    this.calls.push({ method, args, data });
    const h = this.handlers[method];
    const b = this.bytes[method];
    return { value: h ? h(args ?? {}, data) : null, bytes: b ? b(args ?? {}) : null };
  }
  called(method: string): any[] {
    return this.calls.filter((c) => c.method === method).map((c) => c.args);
  }
}

export function install(): FakeBot {
  const bot = new FakeBot();
  const mod: NativeModule = {
    NativeBot: { build: async () => bot },
    sdkVersion: () => "0.0.0-test",
    features: () => ["voice", "xdc"],
    generateNsec: () => "nsec1generated",
  };
  setNativeModule(mod);
  return bot;
}

let n = 0;
export function messageEvent(content: string, author = ALICE, extra: Record<string, unknown> = {}, chat = CHANNEL) {
  n++;
  return {
    type: "message",
    message: {
      chat_id: chat,
      is_group: !chat.startsWith("npub1"),
      is_file: false,
      author,
      community_id: chat.startsWith("npub1") ? null : COMMUNITY,
      message: { id: `in${n}`, content, at: Date.now(), mine: false, npub: author, attachments: [], reactions: [], replied_to: "", ...extra },
    },
  };
}

export const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

// ---- n8n contexts -----------------------------------------------------------------------------------------------

function param(params: IDataObject, name: string, fallback: unknown, extract?: boolean): any {
  let v: any = params;
  for (const part of name.split(".")) v = v?.[part];
  if (v === undefined) return fallback;
  if (extract && v && typeof v === "object" && "__rl" in v) return v.value;
  if (extract && v && typeof v === "object" && "mode" in v && "value" in v) return v.value;
  return v;
}

export const rl = (value: string, mode = "id") => ({ __rl: true, mode, value });

export interface ExecResult {
  out: INodeExecutionData[][];
  waited: Date | null;
}

export function execContext(params: IDataObject, opts: { items?: INodeExecutionData[]; credentials?: IDataObject; binary?: Record<string, Buffer>; http?: (o: any) => any } = {}) {
  const state = { waited: null as Date | null, http: [] as any[] };
  const items = opts.items ?? [{ json: {} }];
  const ctx: any = {
    state,
    getInputData: () => items,
    getNodeParameter: (name: string, _i: number, fallback?: unknown, o?: { extractValue?: boolean }) => param(params, name, fallback, o?.extractValue),
    getCredentials: async (name: string) => (name === "vectorWebhookApi" ? { webhookUri: "https://hooks.test/api/webhooks/1/tok" } : (opts.credentials ?? { loginWith: "nsec", secretKey: NSEC, dataDir: testDir() })),
    getNode: () => ({ id: "node-1", name: "Vector", type: "vector", typeVersion: 1, position: [0, 0], parameters: {} }),
    continueOnFail: () => false,
    getSignedResumeUrl: (p: Record<string, string>) => `https://n8n.test/webhook-waiting/42/node-1?approved=${p.approved}&signature=sig`,
    putExecutionToWait: async (d: Date) => {
      state.waited = d;
    },
    logger: { warn: () => undefined },
    helpers: {
      assertBinaryData: (_i: number, prop: string) => {
        if (!opts.binary?.[prop]) throw new Error(`no binary ${prop}`);
        return { fileName: `${prop}.wav`, mimeType: "audio/wav", data: "" };
      },
      getBinaryDataBuffer: async (_i: number, prop: string) => opts.binary![prop],
      prepareBinaryData: async (data: Buffer, fileName?: string, mimeType?: string) => ({ data: data.toString("base64"), fileName, mimeType: mimeType ?? "application/octet-stream" }),
      httpRequest: async (o: any) => {
        state.http.push(o);
        return opts.http ? opts.http(o) : { id: "w1" };
      },
    },
  };
  return ctx;
}

let dir: string | null = null;
/** One temp data folder per test process. */
export function testDir(): string {
  if (!dir) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require("node:fs") as typeof import("node:fs");
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const os = require("node:os") as typeof import("node:os");
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const path = require("node:path") as typeof import("node:path");
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "vector-n8n-test-"));
  }
  return dir;
}

export function triggerContext(params: IDataObject) {
  const emitted: INodeExecutionData[][][] = [];
  const ctx: any = {
    emitted,
    getNodeParameter: (name: string, fallback?: unknown) => param(params, name, fallback, true),
    getCredentials: async () => ({ loginWith: "nsec", secretKey: NSEC, dataDir: testDir() }),
    getNode: () => ({ id: "trigger-1", name: "Vector Trigger", type: "vectorTrigger", typeVersion: 1, position: [0, 0], parameters: {} }),
    emit: (data: INodeExecutionData[][]) => emitted.push(data),
    logger: { warn: () => undefined },
    helpers: {
      prepareBinaryData: async (data: Buffer, fileName?: string) => ({ data: data.toString("base64"), fileName }),
    },
  };
  return ctx;
}
