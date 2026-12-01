/** Advanced → Call SDK Method: any vector_sdk method by name, for whatever the friendlier operations don't cover. */
import type { IDataObject } from "n8n-workflow";
import { type OpDef, type ResourceDef, bool, str } from "./common";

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

export const advancedResource: ResourceDef = { value: "advanced", name: "Advanced", ops: [call] };
