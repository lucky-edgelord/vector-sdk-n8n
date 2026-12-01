import type { IDataObject, INodeExecutionData } from "n8n-workflow";
import { type Ctx, type OpDef, type ResourceDef, binaryProp, chatOf, messageIdField, num, options, sendToFields, text } from "./common";
import { tempFile } from "./user";

const sessionField = () => num("session", "Session Handle", 0, { required: true, description: "From Join Session, or from a Vector Trigger's Mini App Session event" });

const send: OpDef = {
  value: "send",
  name: "Send",
  action: "Send a Mini App",
  description: "Post a .xdc Mini App to a channel or DM",
  methods: ["channel_send_xdc"],
  properties: [...sendToFields(), binaryProp()],
  async run(ctx) {
    const { data, meta } = await ctx.binary(ctx.s("binaryPropertyName"));
    const name = meta.fileName?.endsWith(".xdc") ? meta.fileName : `${meta.fileName ?? "app"}.xdc`;
    const t = tempFile(data, name);
    try {
      const app = await ctx.call("channel_send_xdc", { id: chatOf(ctx), path: t.file });
      return { chatId: chatOf(ctx), ...(app ?? {}) };
    } finally {
      t.done();
    }
  },
};

const get: OpDef = {
  value: "get",
  name: "Get",
  action: "Get the Mini App on a message",
  methods: ["message_xdc", "xdc_manifest"],
  properties: [messageIdField(), options("detail", "Include", [{ name: "Basic Info", value: "basic" }, { name: "Basic Info and Manifest", value: "manifest" }], "basic")],
  async run(ctx) {
    const app = await ctx.call("message_xdc", { message_id: ctx.s("messageId") });
    if (!app) throw ctx.error("That message has no Mini App");
    const out: IDataObject = { messageId: ctx.s("messageId"), ...app };
    if (ctx.p<string>("detail", "basic") === "manifest") out.manifest = await ctx.call("xdc_manifest", { message_id: ctx.s("messageId") });
    return out;
  },
};

const join: OpDef = {
  value: "joinSession",
  name: "Join Session",
  action: "Join a Mini App's live session",
  description: "Join the realtime session of the Mini App on a message; later nodes use the returned handle",
  methods: ["xdc_join"],
  properties: [messageIdField()],
  async run(ctx) {
    const r = await ctx.call("xdc_join", { message_id: ctx.s("messageId") });
    return { messageId: ctx.s("messageId"), session: r.session, app: r.app, selfAddr: r.self_addr };
  },
};

async function sendTo(ctx: Ctx, session: number): Promise<void> {
  const kind = ctx.p<string>("payload", "text");
  if (kind === "binary") await ctx.call("xdc_send", { handle: session }, (await ctx.binary(ctx.s("binaryPropertyName"))).data);
  else if (kind === "json") {
    const v = ctx.p("json", "{}");
    await ctx.call("xdc_send", { handle: session, json: typeof v === "string" ? JSON.parse(v) : v });
  } else await ctx.call("xdc_send", { handle: session, text: String(ctx.p("text", "")) });
}

const payloadFields = () => [
  options("payload", "Send", [{ name: "Text", value: "text" }, { name: "JSON", value: "json" }, { name: "Binary File", value: "binary" }], "text"),
  { ...text("text", "Text"), displayOptions: { show: { payload: ["text"] } } },
  { displayName: "JSON", name: "json", type: "json" as const, default: "{}", displayOptions: { show: { payload: ["json"] } } },
  { ...binaryProp(), displayOptions: { show: { payload: ["binary"] } } },
];

const sendData: OpDef = {
  value: "sendData",
  name: "Send to Session",
  action: "Send realtime data to a Mini App session",
  methods: ["xdc_send"],
  properties: [sessionField(), ...payloadFields()],
  async run(ctx) {
    const session = ctx.p<number>("session");
    await sendTo(ctx, session);
    return { session, sent: true };
  },
};

const broadcast: OpDef = {
  value: "broadcast",
  name: "Send Once",
  action: "Join a Mini App session, send data and leave",
  methods: ["xdc_join", "xdc_send", "xdc_leave"],
  properties: [messageIdField(), ...payloadFields()],
  async run(ctx) {
    const r = await ctx.call("xdc_join", { message_id: ctx.s("messageId") });
    try {
      await sendTo(ctx, r.session);
    } finally {
      await ctx.call("xdc_leave", { handle: r.session }).catch(() => undefined);
    }
    return { messageId: ctx.s("messageId"), sent: true };
  },
};

const receive: OpDef = {
  value: "receive",
  name: "Receive From Session",
  action: "Read realtime data from a Mini App session",
  description: "Collect what peers send for a while: one item per event",
  methods: ["xdc_next"],
  properties: [sessionField(), num("seconds", "Listen For (Seconds)", 10), num("max", "Max Events", 50)],
  async run(ctx) {
    const session = ctx.p<number>("session");
    const until = Date.now() + Number(ctx.p("seconds", 10)) * 1000;
    const out: INodeExecutionData[] = [];
    while (Date.now() < until && out.length < Number(ctx.p("max", 50))) {
      const r = await Promise.race([ctx.callRaw("xdc_next", { handle: session }), new Promise<null>((res) => setTimeout(() => res(null), until - Date.now()))]);
      if (!r) break;
      if (r.value == null) {
        out.push({ json: { session, type: "end" } });
        break;
      }
      const json: IDataObject = { session, ...(r.value as IDataObject) };
      if (r.bytes) {
        const asText = r.bytes.toString("utf8");
        json.text = asText;
        try {
          json.json = JSON.parse(asText);
        } catch {
          /* not JSON */
        }
      }
      out.push({ json });
    }
    return out;
  },
};

const peers: OpDef = {
  value: "getPeers",
  name: "Get Peers",
  action: "Get who is in a Mini App session",
  methods: ["xdc_peers"],
  properties: [sessionField()],
  async run(ctx) {
    return ((await ctx.call<any[]>("xdc_peers", { handle: ctx.p("session") })) ?? []).map((p) => ({ session: ctx.p("session"), ...p }));
  },
};

const leave: OpDef = {
  value: "leaveSession",
  name: "Leave Session",
  action: "Leave a Mini App session",
  methods: ["xdc_leave"],
  properties: [sessionField()],
  async run(ctx) {
    await ctx.call("xdc_leave", { handle: ctx.p("session") });
    return { session: ctx.p("session"), left: true };
  },
};

export const miniAppResource: ResourceDef = {
  value: "miniApp",
  name: "Mini App",
  ops: [send, get, join, sendData, receive, peers, leave, broadcast],
};

