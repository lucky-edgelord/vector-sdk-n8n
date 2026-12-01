/**
 * Webhook: post through a Discord-compatible Vector webhook URL (vector-sdk-js's `vector-webhooks` server). No bot
 * runs in n8n for these; the Vector Webhook credential holds the URL.
 */
import type { IDataObject, IHttpRequestOptions } from "n8n-workflow";
import { type Ctx, type OpDef, type ResourceDef, bool, collection, str, text } from "./common";
import { embeds as embedsOf, embedsField, filesField } from "./message";

async function hook(ctx: Ctx, method: IHttpRequestOptions["method"], suffix = "", body?: unknown, qs: IDataObject = {}): Promise<any> {
  const cred = await ctx.fn.getCredentials("vectorWebhookApi", ctx.i);
  const url = String(cred.webhookUri).replace(/\/+$/, "") + suffix;
  return ctx.fn.helpers.httpRequest({ method, url, body: body as any, qs, json: !(body instanceof FormData) });
}

const send: OpDef = {
  value: "send",
  name: "Send",
  action: "Send a message through a webhook",
  noBot: true,
  methods: [],
  properties: [
    text("content", "Message"),
    embedsField,
    filesField,
    collection("options", "Options", [
      str("username", "Username", { description: "Override the name shown for this message" }),
      str("avatarUrl", "Avatar URL"),
      bool("wait", "Wait for Message", true, { description: "Whether to return the sent message (with its ID)" }),
    ]),
  ],
  async run(ctx) {
    const o = ctx.opts();
    const payload: IDataObject = { content: String(ctx.p("content", "")) || undefined, embeds: embedsOf(ctx) };
    if (o.username) payload.username = o.username;
    if (o.avatarUrl) payload.avatar_url = o.avatarUrl;
    const files = ((ctx.p<IDataObject>("files", {}) as any)?.values ?? []) as IDataObject[];
    const qs = { wait: o.wait === false ? "false" : "true" };
    if (!files.length) return (await hook(ctx, "POST", "", payload, qs)) ?? { sent: true };
    const form = new FormData();
    form.append("payload_json", JSON.stringify(payload));
    let n = 0;
    for (const f of files) {
      const { data, meta } = await ctx.binary(String(f.inputFieldName ?? "data"));
      form.append(`files[${n++}]`, new Blob([data], { type: meta.mimeType }), meta.fileName ?? `file${n}`);
    }
    return (await hook(ctx, "POST", "", form, qs)) ?? { sent: true };
  },
};

const msgOp = (value: string, name: string, action: string, method: "GET" | "PATCH" | "DELETE"): OpDef => ({
  value,
  name,
  action,
  noBot: true,
  methods: [],
  properties: [str("messageId", "Message ID", { required: true }), ...(method === "PATCH" ? [text("content", "New Text", { required: true })] : [])],
  async run(ctx) {
    const r = await hook(ctx, method, `/messages/${encodeURIComponent(ctx.s("messageId"))}`, method === "PATCH" ? { content: ctx.s("content") } : undefined);
    return r ?? { id: ctx.s("messageId"), [method === "DELETE" ? "deleted" : "ok"]: true };
  },
});

const info: OpDef = {
  value: "get",
  name: "Get",
  action: "Get the webhook",
  noBot: true,
  methods: [],
  properties: [],
  async run(ctx) {
    return hook(ctx, "GET");
  },
};

const update: OpDef = {
  value: "update",
  name: "Update",
  action: "Rename the webhook",
  noBot: true,
  methods: [],
  properties: [collection("updateFields", "Update Fields", [str("name", "Name"), str("avatar", "Avatar URL")], { placeholder: "Add Field" })],
  async run(ctx) {
    return hook(ctx, "PATCH", "", ctx.opts("updateFields"));
  },
};

const del: OpDef = {
  value: "delete",
  name: "Delete",
  action: "Delete the webhook",
  noBot: true,
  methods: [],
  properties: [],
  async run(ctx) {
    await hook(ctx, "DELETE");
    return { deleted: true };
  },
};

export const webhookResource: ResourceDef = {
  value: "webhook",
  name: "Webhook",
  description: "Post with a webhook URL, no bot needed",
  ops: [send, msgOp("getMessage", "Get Message", "Get a message the webhook sent", "GET"), msgOp("editMessage", "Edit Message", "Edit a message the webhook sent", "PATCH"), msgOp("deleteMessage", "Delete Message", "Delete a message the webhook sent", "DELETE"), info, update, del],
};
