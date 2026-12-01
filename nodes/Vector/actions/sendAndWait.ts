/**
 * Message → Send and Wait for Response, like n8n's Discord node: post a message, pause the execution, resume it with
 * the answer. People answer in Vector (react ✅/❌, or reply) or through the link in the message.
 */
import type { IDataObject, INodeProperties, IWebhookFunctions, IWebhookResponseData } from "n8n-workflow";
import { WAIT_INDEFINITELY } from "n8n-workflow";
import { type OpDef, bool, chatOf, collection, num, options, sendToFields, str, text, list } from "./common";
import { sendMessage } from "./message";
import { add } from "../shared/waiting";

const formFieldsField: INodeProperties = {
  displayName: "Form Fields",
  name: "formFields",
  type: "fixedCollection",
  placeholder: "Add Form Field",
  typeOptions: { multipleValues: true, sortable: true },
  default: { values: [{ fieldLabel: "", fieldType: "text" }] },
  displayOptions: { show: { responseType: ["customForm"] } },
  options: [
    {
      displayName: "Field",
      name: "values",
      values: [
        str("fieldLabel", "Field Name", { required: true }),
        options(
          "fieldType",
          "Element Type",
          [
            { name: "Text", value: "text" },
            { name: "Textarea", value: "textarea" },
            { name: "Number", value: "number" },
            { name: "Email", value: "email" },
            { name: "Date", value: "date" },
            { name: "Dropdown List", value: "dropdown" },
            { name: "Checkbox", value: "checkbox" },
          ],
          "text",
        ),
        str("fieldOptions", "Options", {
          description: "Choices for the dropdown, separated by commas",
          displayOptions: { show: { fieldType: ["dropdown"] } },
        }),
        bool("requiredField", "Required Field", false),
      ],
    },
  ],
} as INodeProperties;

const properties: INodeProperties[] = [
  ...sendToFields(),
  text("message", "Message", { required: true }),
  options(
    "responseType",
    "Response Type",
    [
      { name: "Approval", value: "approval", description: "Approve (and optionally decline) with a reaction or a link" },
      { name: "Free Text", value: "freeText", description: "Answer by replying in Vector, or in a form" },
      { name: "Custom Form", value: "customForm", description: "Fill in a form behind a link" },
    ],
    "approval",
  ),
  {
    displayName: "Approval Options",
    name: "approvalOptions",
    type: "fixedCollection",
    placeholder: "Add option",
    default: {},
    displayOptions: { show: { responseType: ["approval"] } },
    options: [
      {
        displayName: "Values",
        name: "values",
        values: [
          options(
            "approvalType",
            "Type of Approval",
            [
              { name: "Approve Only", value: "single" },
              { name: "Approve and Decline", value: "double" },
            ],
            "double",
          ),
          str("approveLabel", "Approve Button Label", { default: "✓ Approve" }),
          str("approveEmoji", "Approve Reaction", { default: "✅" }),
          str("disapproveLabel", "Decline Button Label", { default: "✗ Decline", displayOptions: { show: { approvalType: ["double"] } } }),
          str("disapproveEmoji", "Decline Reaction", { default: "❌", displayOptions: { show: { approvalType: ["double"] } } }),
        ],
      },
    ],
  } as INodeProperties,
  formFieldsField,
  collection("options", "Options", [
    {
      displayName: "Limit Wait Time",
      name: "limitWaitTime",
      type: "fixedCollection",
      default: { values: { limitType: "afterTimeInterval", resumeAmount: 45, resumeUnit: "minutes" } },
      description: "Whether the workflow continues on its own after a while, without an answer",
      options: [
        {
          displayName: "Values",
          name: "values",
          values: [
            options(
              "limitType",
              "Limit Type",
              [
                { name: "After Time Interval", value: "afterTimeInterval" },
                { name: "At Specified Time", value: "atSpecifiedTime" },
              ],
              "afterTimeInterval",
            ),
            num("resumeAmount", "Amount", 1, { typeOptions: { minValue: 0, numberPrecision: 2 }, displayOptions: { show: { limitType: ["afterTimeInterval"] } } }),
            options(
              "resumeUnit",
              "Unit",
              [
                { name: "Minutes", value: "minutes" },
                { name: "Hours", value: "hours" },
                { name: "Days", value: "days" },
              ],
              "hours",
              { displayOptions: { show: { limitType: ["afterTimeInterval"] } } },
            ),
            { displayName: "Max Date and Time", name: "maxDateAndTime", type: "dateTime", default: "", displayOptions: { show: { limitType: ["atSpecifiedTime"] } } } as INodeProperties,
          ],
        },
      ],
    } as INodeProperties,
    str("onlyFrom", "Only Accept Answers From", { placeholder: "npub1…, npub1…", description: "In Vector, ignore reactions and replies from anyone else" }),
    bool("includeLinks", "Include Links", true, { description: "Whether to add links to answer in a browser. Custom forms always have one." }),
    str("messageButtonLabel", "Form Link Label", { default: "Respond", displayOptions: { show: { "/responseType": ["freeText", "customForm"] } } }),
    str("responseFormTitle", "Form Title"),
    str("responseFormDescription", "Form Description"),
    str("responseFormButtonLabel", "Form Button Label", { default: "Submit" }),
    bool("appendAttribution", "Append n8n Attribution", true, { description: 'Whether to add "Sent automatically with n8n" to the message' }),
  ]),
];

function waitTill(o: IDataObject): Date {
  const v = (o.limitWaitTime as IDataObject | undefined)?.values as IDataObject | undefined;
  if (!v) return WAIT_INDEFINITELY;
  if (v.limitType === "atSpecifiedTime") {
    const d = new Date(String(v.maxDateAndTime));
    if (isNaN(d.getTime())) throw new Error("Limit Wait Time: invalid date");
    return d;
  }
  const unit = { minutes: 60_000, hours: 3_600_000, days: 86_400_000 }[String(v.resumeUnit ?? "hours")] ?? 3_600_000;
  return new Date(Date.now() + Number(v.resumeAmount ?? 1) * unit);
}

export const sendAndWaitOp: OpDef = {
  value: "sendAndWait",
  name: "Send and Wait for Response",
  action: "Send message and wait for response",
  description: "Send a message and pause the workflow until someone answers",
  methods: ["channel_send", "channel_react"],
  properties,
  async run(ctx) {
    const fn = ctx.fn;
    const o = ctx.opts();
    const type = ctx.p<"approval" | "freeText" | "customForm">("responseType", "approval");
    const a = ((ctx.p<IDataObject>("approvalOptions", {}) as any)?.values ?? {}) as IDataObject;
    const double = (a.approvalType ?? "double") === "double";
    const approve = String(a.approveEmoji || "✅");
    const decline = String(a.disapproveEmoji || "❌");
    const approveUrl = fn.getSignedResumeUrl({ approved: "true" });
    const declineUrl = fn.getSignedResumeUrl({ approved: "false" });
    const links = o.includeLinks !== false;

    const lines = [String(ctx.p("message", ""))];
    lines.push("");
    if (type === "approval") {
      lines.push(double ? `React ${approve} to approve or ${decline} to decline.` : `React ${approve} to approve.`);
      if (links) {
        lines.push(`${a.approveLabel || "✓ Approve"}: ${approveUrl}`);
        if (double) lines.push(`${a.disapproveLabel || "✗ Decline"}: ${declineUrl}`);
      }
    } else if (type === "freeText") {
      lines.push("Reply to this message to answer.");
      if (links) lines.push(`${o.messageButtonLabel || "Respond"}: ${approveUrl}`);
    } else {
      lines.push(`${o.messageButtonLabel || "Respond"}: ${approveUrl}`);
    }
    if (o.appendAttribution !== false) lines.push("", "_Sent automatically with n8n_");

    const chatId = chatOf(ctx);
    const until = waitTill(o);
    const sent = await sendMessage(ctx, chatId, lines.join("\n"));
    if (type !== "customForm") {
      add(ctx.bot, {
        messageId: String(sent.id),
        chatId,
        responseType: type,
        approve,
        decline: double ? decline : undefined,
        approveUrl,
        declineUrl: double ? declineUrl : undefined,
        allowed: list(o.onlyFrom),
        until: until.getTime() >= WAIT_INDEFINITELY.getTime() ? Date.now() + 365 * 86_400_000 : until.getTime(),
      });
    }
    if (type === "approval") {
      await ctx.call("channel_react", { id: chatId, message_id: sent.id, emoji: approve }).catch(() => undefined);
      if (double) await ctx.call("channel_react", { id: chatId, message_id: sent.id, emoji: decline }).catch(() => undefined);
    }
    await fn.putExecutionToWait(until);
    return ctx.fn.getInputData()[ctx.i]; // passed through while waiting; the answer replaces it on resume
  },
};

// ---- the resume webhook ------------------------------------------------------------------------------------------

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><style>
body{font:16px/1.5 system-ui,sans-serif;background:#f4f2fb;color:#1d1a2b;margin:0;display:grid;place-items:center;min-height:100vh}
main{background:#fff;border-radius:14px;padding:28px;max-width:440px;width:calc(100% - 48px);box-shadow:0 2px 12px rgba(40,20,90,.08)}
h1{font-size:20px;margin:0 0 8px}p{margin:0 0 16px;color:#4b4660}label{display:block;font-weight:600;margin:14px 0 6px}
input,textarea,select{width:100%;box-sizing:border-box;font:inherit;padding:9px 10px;border:1px solid #cfc8e6;border-radius:8px}
textarea{min-height:110px}.check{display:flex;gap:8px;align-items:center}.check input{width:auto}
button{margin-top:18px;font:inherit;font-weight:600;border:0;border-radius:8px;padding:10px 18px;background:#6d4aff;color:#fff;cursor:pointer}
button.secondary{background:#e9e4fb;color:#3b2d7a}button:focus-visible,input:focus-visible,textarea:focus-visible,select:focus-visible{outline:3px solid #ffd34d}
</style></head><body><main>${body}</main></body></html>`;
}

const DONE = page("Response recorded", "<h1>Got it, thanks</h1><p>Your answer was recorded. You can close this page.</p>");

function fields(fn: IWebhookFunctions): IDataObject[] {
  return (((fn.getNodeParameter("formFields", {}) as IDataObject)?.values ?? []) as IDataObject[]).filter((f) => f.fieldLabel);
}

function formHtml(fn: IWebhookFunctions, inputs: string): string {
  const o = (fn.getNodeParameter("options", {}) ?? {}) as IDataObject;
  const title = o.responseFormTitle || "Your answer";
  const desc = o.responseFormDescription ? `<p>${esc(o.responseFormDescription)}</p>` : "";
  return page(String(title), `<h1>${esc(title)}</h1>${desc}<form method="post">${inputs}<button type="submit">${esc(o.responseFormButtonLabel || "Submit")}</button></form>`);
}

function input(f: IDataObject, i: number): string {
  const name = `field-${i}`;
  const req = f.requiredField ? " required" : "";
  const label = `<label for="${name}">${esc(f.fieldLabel)}</label>`;
  switch (f.fieldType) {
    case "textarea":
      return `${label}<textarea id="${name}" name="${name}"${req}></textarea>`;
    case "dropdown":
      return `${label}<select id="${name}" name="${name}"${req}><option value=""></option>${list(f.fieldOptions)
        .map((c) => `<option>${esc(c)}</option>`)
        .join("")}</select>`;
    case "checkbox":
      return `<div class="check"><input type="checkbox" id="${name}" name="${name}" value="true"${req}><label for="${name}">${esc(f.fieldLabel)}</label></div>`;
    default:
      return `${label}<input id="${name}" name="${name}" type="${esc(f.fieldType || "text")}"${req}>`;
  }
}

/** GET shows a page (never answers by itself: link previews fetch URLs); POST records the answer. */
export async function sendAndWaitWebhook(this: IWebhookFunctions): Promise<IWebhookResponseData> {
  const req = this.getRequestObject();
  const res = this.getResponseObject();
  const type = this.getNodeParameter("responseType", "approval") as string;
  const approved = String((req.query as IDataObject)?.approved ?? "true") === "true";
  const html = (s: string) => {
    res.status(200).setHeader("Content-Type", "text/html; charset=utf-8");
    res.send(s);
    return { noWebhookResponse: true } as IWebhookResponseData;
  };

  if (req.method === "GET") {
    if (type === "freeText") return html(formHtml(this, `<label for="field-0">Response</label><textarea id="field-0" name="field-0" required></textarea>`));
    if (type === "customForm") return html(formHtml(this, fields(this).map(input).join("")));
    const word = approved ? "Approve" : "Decline";
    return html(page(word, `<h1>${word}?</h1><p>Confirm your answer.</p><form method="post"><button type="submit"${approved ? "" : ' class="secondary"'}>${word}</button></form>`));
  }

  const body = (this.getBodyData() ?? {}) as IDataObject;
  const by = typeof body.by === "string" ? body.by : null;
  const respondedAt = new Date().toISOString();
  let data: IDataObject;
  if (type === "freeText") {
    data = { text: String(body.text ?? body["field-0"] ?? ""), respondedAt };
  } else if (type === "customForm") {
    data = {};
    fields(this).forEach((f, i) => {
      const v = body[`field-${i}`];
      data[String(f.fieldLabel)] = f.fieldType === "checkbox" ? v === "true" || v === true : f.fieldType === "number" && v !== "" ? Number(v) : (v ?? null);
    });
    data.respondedAt = respondedAt;
  } else {
    data = { approved, respondedAt };
  }
  if (by) data.respondedBy = by;
  data.via = body.via === "vector" ? "vector" : "link";
  return { webhookResponse: DONE, workflowData: [[{ json: { data } }]] };
}
