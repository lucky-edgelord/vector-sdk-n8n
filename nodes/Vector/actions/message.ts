import type { IDataObject, INodeProperties } from "n8n-workflow";
import {
  type Ctx,
  type OpDef,
  type ResourceDef,
  binaryProp,
  bool,
  chatOf,
  collection,
  messageIdField,
  num,
  options,
  sendToFields,
  str,
  text,
} from "./common";
import { message, withNames } from "../shared/serialize";
import { sendAndWaitOp } from "./sendAndWait";

// ---- what a message can carry (shared by Send, Edit and Send and Wait) -------------------------------------------

export const embedsField: INodeProperties = {
  displayName: "Embeds",
  name: "embeds",
  type: "fixedCollection",
  placeholder: "Add Embed",
  typeOptions: { multipleValues: true },
  default: [],
  description: "Rich cards. Vector shows them as formatted text and images.",
  options: [
    {
      displayName: "Embed",
      name: "values",
      values: [
        options("inputMethod", "Input Method", [{ name: "Enter Fields", value: "fields" }, { name: "Enter JSON", value: "json" }], "fields"),
        {
          displayName: "JSON",
          name: "json",
          type: "json",
          default: '{\n  "title": "",\n  "description": ""\n}',
          displayOptions: { show: { inputMethod: ["json"] } },
        },
        ...[
          str("title", "Title"),
          text("description", "Description"),
          str("url", "URL"),
          { displayName: "Color", name: "color", type: "color", default: "" } as INodeProperties,
          str("author", "Author"),
          str("authorUrl", "Author URL"),
          str("authorIcon", "Author Icon URL"),
          str("footer", "Footer"),
          str("footerIcon", "Footer Icon URL"),
          str("image", "Image URL"),
          str("thumbnail", "Thumbnail URL"),
          { displayName: "Timestamp", name: "timestamp", type: "dateTime", default: "" } as INodeProperties,
          {
            displayName: "Fields",
            name: "fields",
            type: "json",
            default: "[]",
            description: 'An array like [{"name": "Status", "value": "OK", "inline": true}]',
          } as INodeProperties,
        ].map((p) => ({ ...p, displayOptions: { show: { inputMethod: ["fields"] } } })),
      ],
    },
  ],
} as INodeProperties;

export const filesField: INodeProperties = {
  displayName: "Files",
  name: "files",
  type: "fixedCollection",
  placeholder: "Add File",
  typeOptions: { multipleValues: true },
  default: [],
  options: [{ displayName: "File", name: "values", values: [binaryProp("inputFieldName", "Input Binary Field")] }],
} as INodeProperties;

export const buttonsField: INodeProperties = {
  displayName: "Buttons",
  name: "buttons",
  type: "fixedCollection",
  placeholder: "Add Button",
  typeOptions: { multipleValues: true },
  default: [],
  description:
    "Vector shows each button as a reaction under the message. When someone taps it, a Vector Trigger set to Button Clicked fires with the button's ID.",
  options: [
    {
      displayName: "Button",
      name: "values",
      values: [
        str("label", "Label", { required: true }),
        str("emoji", "Emoji", { placeholder: "e.g. 👍", description: "The reaction people tap. Leave empty for 1️⃣, 2️⃣, …" }),
        str("customId", "Button ID", { required: true, description: "Reported by the trigger when the button is tapped" }),
      ],
    },
  ],
} as INodeProperties;

export function embeds(ctx: Ctx): IDataObject[] {
  const list = ((ctx.p<IDataObject>("embeds", {}) as any)?.values ?? []) as IDataObject[];
  return list.map((e) => {
    if (e.inputMethod === "json") return typeof e.json === "string" ? JSON.parse(e.json) : (e.json as IDataObject);
    const out: IDataObject = {};
    if (e.title) out.title = e.title;
    if (e.description) out.description = e.description;
    if (e.url) out.url = e.url;
    if (e.color) out.color = parseInt(String(e.color).replace("#", ""), 16);
    if (e.author) out.author = { name: e.author, url: e.authorUrl || undefined, icon_url: e.authorIcon || undefined };
    if (e.footer) out.footer = { text: e.footer, icon_url: e.footerIcon || undefined };
    if (e.image) out.image = { url: e.image };
    if (e.thumbnail) out.thumbnail = { url: e.thumbnail };
    if (e.timestamp) out.timestamp = new Date(String(e.timestamp)).toISOString();
    const fields = typeof e.fields === "string" ? JSON.parse(e.fields || "[]") : e.fields;
    if (Array.isArray(fields) && fields.length) out.fields = fields;
    return out;
  });
}

async function files(ctx: Ctx): Promise<{ attachment: Buffer; name: string }[]> {
  const list = ((ctx.p<IDataObject>("files", {}) as any)?.values ?? []) as IDataObject[];
  const out = [];
  for (const f of list) {
    for (const prop of String(f.inputFieldName ?? "data").split(",").map((s) => s.trim()).filter(Boolean)) {
      const { data, meta } = await ctx.binary(prop);
      out.push({ attachment: data, name: meta.fileName ?? `${prop}.${meta.fileExtension ?? "bin"}` });
    }
  }
  return out;
}

function components(ctx: Ctx): IDataObject[] {
  const list = ((ctx.p<IDataObject>("buttons", {}) as any)?.values ?? []) as IDataObject[];
  if (!list.length) return [];
  const buttons = list.map((b) => ({ type: 2, style: 1, label: b.label, custom_id: b.customId, emoji: b.emoji ? { name: b.emoji } : undefined }));
  const rows = [];
  for (let i = 0; i < buttons.length; i += 5) rows.push({ type: 1, components: buttons.slice(i, i + 5) });
  return rows;
}

/** Send through vector-sdk-js so embeds, files and buttons render the same as in a discord.js-style bot. */
export async function sendMessage(ctx: Ctx, chatId: string, content: string, extra: IDataObject = {}): Promise<IDataObject> {
  const o = ctx.opts();
  const channel: any = await ctx.bot.client.channels.fetch(chatId);
  if (!channel?.send) throw ctx.error("Can't send there: not a channel or DM the bot can see", chatId);
  const payload: IDataObject = { content: content || undefined, ...extra };
  if (o.replyTo) payload.reply = { messageReference: String(o.replyTo), failIfNotExists: false };
  if (o.expiresIn) payload.expiresIn = Number(o.expiresIn);
  const sent = await channel.send(payload);
  return { id: sent.id, chatId, channelId: chatId.startsWith("npub1") ? null : chatId, content: sent.content ?? content, sent: true };
}

const sendOptions = (extra: INodeProperties[] = []) =>
  collection("options", "Options", [
    str("replyTo", "Reply To Message ID", { description: "Send as a reply to this message" }),
    num("expiresIn", "Disappear After (Seconds)", 0, { description: "Delete the message for everyone after this many seconds. 0 keeps it." }),
    ...extra,
  ]);

// ---- operations ---------------------------------------------------------------------------------------------------

const send: OpDef = {
  value: "send",
  name: "Send",
  action: "Send a message",
  description: "Send a message to a channel or a user",
  methods: ["channel_send", "channel_send_bytes"],
  properties: [...sendToFields(), text("content", "Message", { description: "Markdown and :emoji: shortcodes work" }), embedsField, filesField, buttonsField, sendOptions()],
  async run(ctx) {
    const content = String(ctx.p("content", "") ?? "");
    const extra: IDataObject = {};
    const e = embeds(ctx);
    if (e.length) extra.embeds = e;
    const f = await files(ctx);
    if (f.length) extra.files = f as any;
    const c = components(ctx);
    if (c.length) extra.components = c;
    if (!content && !e.length && !f.length) throw ctx.error("Nothing to send: add a message, an embed or a file");
    return sendMessage(ctx, chatOf(ctx), content, extra);
  },
};

const get: OpDef = {
  value: "get",
  name: "Get",
  action: "Get a message",
  methods: ["message"],
  properties: [messageIdField()],
  async run(ctx) {
    const m = await ctx.call("message", { message_id: ctx.s("messageId") });
    if (!m) throw ctx.error("Message not found (the bot only knows messages it has seen)");
    return withNames(ctx.bot.native, message(m));
  },
};

const getAll: OpDef = {
  value: "getAll",
  name: "Get Many",
  action: "Get many messages",
  description: "Recent messages in a channel or DM, newest first",
  methods: ["channel_history", "channel_sync"],
  properties: [
    ...sendToFields().map((p) => (p.name === "sendTo" ? { ...p, displayName: "From" } : p)),
    bool("returnAll", "Return All", false),
    num("limit", "Limit", 50, { typeOptions: { minValue: 1 }, displayOptions: { show: { returnAll: [false] } } }),
    collection("options", "Options", [
      str("before", "Before Message ID", { description: "Only messages older than this one" }),
      bool("fetchOlder", "Fetch Older From Relays", false, { description: "Whether to download history the bot hasn't stored yet before reading" }),
      bool("simplify", "Simplify", false, { description: "Whether to return only ID, author, content and time" }),
    ]),
  ],
  async run(ctx) {
    const chat = chatOf(ctx);
    const o = ctx.opts();
    const limit = ctx.p("returnAll", false) ? 10_000 : Number(ctx.p("limit", 50));
    if (o.fetchOlder) await ctx.call("channel_sync", { id: chat, max_events: limit, before: o.before || undefined });
    const raw = await ctx.call<any[]>("channel_history", { id: chat, limit, before: o.before || undefined });
    const out = [];
    for (const m of raw ?? []) {
      const item = await withNames(ctx.bot.native, message(m, chat));
      out.push(o.simplify ? { id: item.id, author: item.author, authorName: item.authorName, content: item.content, createdAt: item.createdAt } : item);
    }
    return out;
  },
};

const edit: OpDef = {
  value: "edit",
  name: "Edit",
  action: "Edit a message",
  description: "Change the text of a message the bot sent",
  methods: ["channel_edit"],
  properties: [...sendToFields(), messageIdField(), text("content", "New Text", { required: true })],
  async run(ctx) {
    await ctx.call("channel_edit", { id: chatOf(ctx), message_id: ctx.s("messageId"), text: ctx.s("content") });
    return { id: ctx.s("messageId"), edited: true };
  },
};

const del: OpDef = {
  value: "deleteMessage",
  name: "Delete",
  action: "Delete a message",
  description: "Delete for everyone: the bot's own messages, or anyone's with Manage Messages",
  methods: ["channel_delete_message"],
  properties: [...sendToFields(), messageIdField()],
  async run(ctx) {
    await ctx.call("channel_delete_message", { id: chatOf(ctx), message_id: ctx.s("messageId") });
    return { id: ctx.s("messageId"), deleted: true };
  },
};

const hide: OpDef = {
  value: "hide",
  name: "Hide",
  action: "Hide a message for the bot",
  description: "Remove a message from the bot's own view only",
  methods: ["channel_hide"],
  properties: [...sendToFields(), messageIdField()],
  async run(ctx) {
    await ctx.call("channel_hide", { id: chatOf(ctx), message_id: ctx.s("messageId") });
    return { id: ctx.s("messageId"), hidden: true };
  },
};

const react: OpDef = {
  value: "react",
  name: "React",
  action: "React to a message",
  methods: ["channel_react"],
  properties: [
    ...sendToFields(),
    messageIdField(),
    str("emoji", "Emoji", { required: true, placeholder: "e.g. 👍 or :party:" }),
    collection("options", "Options", [str("imageUrl", "Custom Emoji Image URL", { description: "For a :shortcode: emoji that isn't in the bot's packs" })]),
  ],
  async run(ctx) {
    await ctx.call("channel_react", { id: chatOf(ctx), message_id: ctx.s("messageId"), emoji: ctx.s("emoji"), image_url: ctx.opts().imageUrl || undefined });
    return { id: ctx.s("messageId"), emoji: ctx.s("emoji"), reacted: true };
  },
};

const unreact: OpDef = {
  value: "unreact",
  name: "Remove Reaction",
  action: "Remove the bot's reaction",
  methods: ["channel_unreact"],
  properties: [...sendToFields(), messageIdField(), str("emoji", "Emoji", { required: true })],
  async run(ctx) {
    await ctx.call("channel_unreact", { id: chatOf(ctx), message_id: ctx.s("messageId"), emoji: ctx.s("emoji") });
    return { id: ctx.s("messageId"), emoji: ctx.s("emoji"), removed: true };
  },
};

const pin: OpDef = {
  value: "pin",
  name: "Pin",
  action: "Pin a message",
  methods: ["channel_pin"],
  properties: [ { ...sendToFields()[1], displayOptions: undefined }, messageIdField()],
  async run(ctx) {
    await ctx.call("channel_pin", { id: ctx.s("channelId"), message_id: ctx.s("messageId") });
    return { id: ctx.s("messageId"), pinned: true };
  },
};

const unpin: OpDef = {
  value: "unpin",
  name: "Unpin",
  action: "Unpin a message",
  methods: ["channel_unpin"],
  properties: [ { ...sendToFields()[1], displayOptions: undefined }, messageIdField()],
  async run(ctx) {
    await ctx.call("channel_unpin", { id: ctx.s("channelId"), message_id: ctx.s("messageId") });
    return { id: ctx.s("messageId"), pinned: false };
  },
};

const getPins: OpDef = {
  value: "getPins",
  name: "Get Pinned",
  action: "Get pinned messages",
  methods: ["channel_pins"],
  properties: [{ ...sendToFields()[1], displayOptions: undefined }],
  async run(ctx) {
    const chat = ctx.s("channelId");
    const pins = await ctx.call<any[]>("channel_pins", { id: chat });
    return (pins ?? []).map((p) => (typeof p === "string" ? { id: p, channelId: chat } : { ...(p.message ? message(p.message, chat) : p), channelId: chat }));
  },
};

const typing: OpDef = {
  value: "typing",
  name: "Show Typing",
  action: "Show the bot as typing",
  methods: ["channel_typing"],
  properties: [...sendToFields()],
  async run(ctx) {
    await ctx.call("channel_typing", { id: chatOf(ctx) });
    return { chatId: chatOf(ctx), typing: true };
  },
};

const download: OpDef = {
  value: "downloadAttachments",
  name: "Download Attachments",
  action: "Download a message's files",
  description: "Decrypt and download the files on a message, one output item per file",
  methods: ["download_attachment", "message"],
  properties: [
    messageIdField(),
    str("binaryPropertyName", "Put Output File in Field", { default: "data", required: true }),
  ],
  async run(ctx) {
    const raw = await ctx.call("message", { message_id: ctx.s("messageId") });
    if (!raw) throw ctx.error("Message not found");
    const m = message(raw);
    const out = [];
    for (const a of (m.attachments as IDataObject[]) ?? []) {
      const r = await ctx.callRaw("download_attachment", { attachment: a.raw, author_npub: m.author ?? undefined });
      if (!r.bytes) continue;
      const { raw: _raw, ...json } = a;
      out.push(await ctx.fileItem({ ...json, messageId: m.id }, r.bytes, String(a.name), undefined, ctx.p("binaryPropertyName", "data")));
    }
    return out;
  },
};

const byAttachment: OpDef = {
  value: "findByAttachment",
  name: "Find by File",
  action: "Find messages carrying a file",
  description: "Messages whose attachment has this content hash (attachment ID)",
  methods: ["messages_with_attachment"],
  properties: [str("contentHash", "Attachment ID", { required: true })],
  async run(ctx) {
    const list = await ctx.call<any[]>("messages_with_attachment", { content_hash: ctx.s("contentHash") });
    return (list ?? []).map((m) => message(m));
  },
};

export const messageResource: ResourceDef = {
  value: "message",
  name: "Message",
  ops: [send, sendAndWaitOp, get, getAll, edit, del, react, unreact, pin, unpin, getPins, hide, typing, download, byAttachment],
};
