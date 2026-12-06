/** Advanced → Call SDK Method: any vector_sdk method by name, for whatever the friendlier operations don't cover. */
import type { IDataObject } from "n8n-workflow";
import { type OpDef, type ResourceDef, bool, options, str } from "./common";

const call: OpDef = {
  value: "call",
  name: "Call SDK Method",
  action: "Call any Vector SDK method",
  description: "Call a vector_sdk method directly with JSON arguments. See the SDK method list in the README.",
  methods: ["*"],
  properties: [
    str("method", "Method", { required: true, placeholder: "e.g. community_audit_log" }),
    { displayName: "Arguments (JSON)", name: "args", type: "json", default: "{}", description: 'e.g. {"community_id": "…"}' },
    bool("sendBinary", "Send Binary Data", false),
    { ...str("binaryPropertyName", "Input Binary Field", { default: "data" }), displayOptions: { show: { sendBinary: [true] } } },
    str("outputBinaryPropertyName", "Put Returned Bytes in Field", { default: "data" }),
  ],
  async run(ctx) {
    const raw = ctx.p("args", "{}");
    const args = (typeof raw === "string" ? JSON.parse(raw || "{}") : raw) as IDataObject;
    const data = ctx.p("sendBinary", false) ? (await ctx.binary(ctx.s("binaryPropertyName"))).data : null;
    const r = await ctx.callRaw(ctx.s("method"), args, data);
    const json: IDataObject = { method: ctx.s("method"), result: r.value ?? null };
    if (r.bytes) return ctx.fileItem(json, r.bytes, `${ctx.s("method")}.bin`, "application/octet-stream", ctx.p("outputBinaryPropertyName", "data"));
    return json;
  },
};

const blossom: OpDef = {
  value: "blossomServers",
  name: "File Servers",
  action: "Choose the Blossom servers files upload to",
  description: "Which Blossom servers the bot uploads files to: Vector's defaults, plus any you add (tried first)",
  methods: ["blossom_servers", "blossom_enabled", "blossom_add", "blossom_remove", "blossom_set", "blossom_reset"],
  properties: [
    options("blossomAction", "Action", [
      { name: "List", value: "list" },
      { name: "Add Server", value: "add" },
      { name: "Remove Server", value: "remove" },
      { name: "Use Only These", value: "set" },
      { name: "Back to Defaults", value: "reset" },
    ], "list"),
    str("url", "Server URL", { placeholder: "https://blossom.example.com", displayOptions: { show: { blossomAction: ["add", "remove"] } } }),
    str("urls", "Server URLs", { placeholder: "https://a.example, https://b.example", description: "Comma-separated", displayOptions: { show: { blossomAction: ["set"] } } }),
    bool("keepDefaults", "Keep Vector's Defaults as Fallback", false, { displayOptions: { show: { blossomAction: ["set"] } } }),
  ],
  async run(ctx) {
    const action = ctx.s("blossomAction");
    if (action === "add") await ctx.call("blossom_add", { url: ctx.s("url") });
    if (action === "remove") await ctx.call("blossom_remove", { url: ctx.s("url") });
    if (action === "set") await ctx.call("blossom_set", { urls: ctx.s("urls").split(",").map((u: string) => u.trim()).filter(Boolean), keep_defaults: ctx.p("keepDefaults", false) });
    if (action === "reset") await ctx.call("blossom_reset", {});
    return { enabled: await ctx.call("blossom_enabled", {}), servers: await ctx.call("blossom_servers", {}) };
  },
};

export const advancedResource: ResourceDef = { value: "advanced", name: "Advanced", ops: [call, blossom] };
