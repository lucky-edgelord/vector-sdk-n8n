import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { IDataObject } from "n8n-workflow";
import { type Ctx, type OpDef, type ResourceDef, binaryProp, bool, collection, num, options, str, text, userRLC } from "./common";
import { profile } from "../shared/serialize";
import { sdkInfo } from "../shared/pool";

// ---- other people -------------------------------------------------------------------------------------------------

const getProfile: OpDef = {
  value: "get",
  name: "Get Profile",
  action: "Get a user's profile",
  methods: ["fetch_profile", "cached_profile"],
  properties: [userRLC(), bool("refresh", "Fetch Latest", true, { description: "Whether to ask the relays instead of using the bot's cached copy" })],
  async run(ctx) {
    const npub = ctx.s("npub");
    const p = await ctx.call(ctx.p("refresh", true) ? "fetch_profile" : "cached_profile", { npub });
    return profile(npub, p);
  },
};

const block = (on: boolean): OpDef => ({
  value: on ? "block" : "unblock",
  name: on ? "Block" : "Unblock",
  action: on ? "Block a user" : "Unblock a user",
  methods: [on ? "block" : "unblock"],
  properties: [userRLC()],
  async run(ctx) {
    await ctx.call(on ? "block" : "unblock", { npub: ctx.s("npub") });
    return { npub: ctx.s("npub"), blocked: on };
  },
});

const blocked: OpDef = {
  value: "getBlocked",
  name: "Get Blocked",
  action: "Get the users the bot blocked",
  methods: ["blocked_users"],
  properties: [],
  async run(ctx) {
    const list = (await ctx.call<any[]>("blocked_users")) ?? [];
    return list.map((b) => (typeof b === "string" ? { npub: b } : b));
  },
};

const localNickname: OpDef = {
  value: "setLocalNickname",
  name: "Set Private Nickname",
  action: "Set the bot's private nickname for a user",
  description: "Only the bot sees it",
  methods: ["set_local_nickname"],
  properties: [userRLC(), str("nickname", "Nickname")],
  async run(ctx) {
    await ctx.call("set_local_nickname", { npub: ctx.s("npub"), nickname: String(ctx.p("nickname", "")) });
    return { npub: ctx.s("npub"), nickname: ctx.p("nickname", "") || null };
  },
};

export const userResource: ResourceDef = {
  value: "user",
  name: "User",
  ops: [getProfile, block(true), block(false), blocked, localNickname],
};

// ---- the bot itself -----------------------------------------------------------------------------------------------

/** Write input bytes to a temp file (some SDK calls take a path). */
export function tempFile(data: Buffer, name: string): { file: string; done: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "n8n-vector-"));
  const file = path.join(dir, path.basename(name || "file"));
  fs.writeFileSync(file, data);
  return { file, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

async function uploaded(ctx: Ctx, prop: string): Promise<string> {
  const { data, meta } = await ctx.binary(prop);
  const t = tempFile(data, meta.fileName ?? "image.png");
  try {
    const r = await ctx.call("upload_image", { path: t.file });
    return typeof r === "string" ? r : (r?.url ?? String(r));
  } finally {
    t.done();
  }
}

const info: OpDef = {
  value: "getInfo",
  name: "Get Info",
  action: "Get the bot's own account",
  methods: ["fetch_profile", "subscription_ready"],
  properties: [],
  async run(ctx) {
    const npub = ctx.bot.npub;
    return {
      ...profile(npub, await ctx.call("fetch_profile", { npub }).catch(() => null)),
      sdk: sdkInfo() as unknown as IDataObject,
      subscribed: await ctx.call("subscription_ready").catch(() => null),
    };
  },
};

const updateProfile: OpDef = {
  value: "updateProfile",
  name: "Update Profile",
  action: "Update the bot's profile",
  methods: ["update_profile", "upload_image", "fetch_profile"],
  properties: [
    collection("updateFields", "Update Fields", [
      str("name", "Name"),
      text("about", "About"),
      options("avatarFrom", "Avatar From", [{ name: "URL", value: "url" }, { name: "Binary File", value: "binary" }], "url"),
      str("avatar", "Avatar", { description: "An image URL, or the input binary field when Avatar From is Binary File" }),
      options("bannerFrom", "Banner From", [{ name: "URL", value: "url" }, { name: "Binary File", value: "binary" }], "url"),
      str("banner", "Banner", { description: "An image URL, or the input binary field when Banner From is Binary File" }),
    ], { placeholder: "Add Field" }),
  ],
  async run(ctx) {
    const f = ctx.opts("updateFields");
    const current = (await ctx.call("fetch_profile", { npub: ctx.bot.npub }).catch(() => null)) ?? {};
    const img = async (from: unknown, v: unknown, cur: string) => (v ? (from === "binary" ? uploaded(ctx, String(v)) : String(v)) : cur);
    const next = {
      name: (f.name as string) ?? current.name ?? "",
      about: (f.about as string) ?? current.about ?? "",
      avatar: await img(f.avatarFrom, f.avatar, current.avatar ?? ""),
      banner: await img(f.bannerFrom, f.banner, current.banner ?? ""),
    };
    await ctx.call("update_profile", next);
    return profile(ctx.bot.npub, next);
  },
};

const status: OpDef = {
  value: "setStatus",
  name: "Set Status",
  action: "Set the bot's status",
  methods: ["set_status"],
  properties: [str("status", "Status", { placeholder: "e.g. Watching the build", description: "Empty clears it" })],
  async run(ctx) {
    await ctx.call("set_status", { status: String(ctx.p("status", "")) });
    return { status: ctx.p("status", "") || null };
  },
};

const upload: OpDef = {
  value: "uploadImage",
  name: "Upload Image",
  action: "Upload an image and get its URL",
  methods: ["upload_image"],
  properties: [binaryProp()],
  async run(ctx) {
    return { url: await uploaded(ctx, ctx.s("binaryPropertyName")) };
  },
};

const syncDms: OpDef = {
  value: "syncDMs",
  name: "Sync DMs",
  action: "Fetch missed direct messages",
  methods: ["sync_dms"],
  properties: [num("sinceDays", "Days Back", 7, { typeOptions: { minValue: 0 } })],
  async run(ctx) {
    const r = await ctx.call("sync_dms", { since_days: ctx.p("sinceDays", 7) });
    return { synced: true, result: r ?? null };
  },
};

const generate: OpDef = {
  value: "generateKey",
  name: "Generate New Key",
  action: "Generate a new Vector secret key",
  description: "Make an nsec for another bot. Treat it like a password.",
  methods: ["generate_nsec"],
  properties: [],
  async run(ctx) {
    return { nsec: await ctx.call("generate_nsec") };
  },
};

export const botResource: ResourceDef = {
  value: "bot",
  name: "Bot",
  description: "The bot's own account",
  ops: [info, updateProfile, status, upload, syncDms, generate],
};

// ---- custom emoji -----------------------------------------------------------------------------------------------

const emojis: OpDef = {
  value: "getAll",
  name: "Get Many",
  action: "Get the custom emoji the bot can use",
  methods: ["emojis"],
  properties: [],
  async run(ctx) {
    return ((await ctx.call<any[]>("emojis")) ?? []).map((e) => (typeof e === "object" ? e : { shortcode: e }));
  },
};

const packs: OpDef = {
  value: "getPacks",
  name: "Get Packs",
  action: "Get subscribed emoji packs",
  methods: ["emoji_packs", "refresh_emoji_packs"],
  properties: [bool("refresh", "Refresh First", false)],
  async run(ctx) {
    if (ctx.p("refresh", false)) await ctx.call("refresh_emoji_packs");
    return ((await ctx.call<any[]>("emoji_packs")) ?? []).map((p) => (typeof p === "object" ? p : { naddr: p }));
  },
};

const sub = (on: boolean): OpDef => ({
  value: on ? "subscribe" : "unsubscribe",
  name: on ? "Subscribe to Pack" : "Unsubscribe From Pack",
  action: on ? "Subscribe to an emoji pack" : "Unsubscribe from an emoji pack",
  methods: [on ? "subscribe_emoji_pack" : "unsubscribe_emoji_pack"],
  properties: [str("naddr", "Pack Address", { required: true, placeholder: "naddr1…" })],
  async run(ctx) {
    const r = await ctx.call(on ? "subscribe_emoji_pack" : "unsubscribe_emoji_pack", { naddr: ctx.s("naddr") });
    return { naddr: ctx.s("naddr"), subscribed: on, result: r ?? null };
  },
});

export const emojiResource: ResourceDef = { value: "emoji", name: "Emoji", ops: [emojis, packs, sub(true), sub(false)] };
