import type {
  IDataObject,
  IExecuteFunctions,
  INodeExecutionData,
  INodeProperties,
  INodeType,
  INodeTypeDescription,
  IWebhookFunctions,
  IWebhookResponseData,
} from "n8n-workflow";
import { NodeConnectionTypes, NodeOperationError } from "n8n-workflow";
import { Ctx, type OpDef, type OpResult, type ResourceDef } from "./actions/common";
import { messageResource } from "./actions/message";
import { channelResource } from "./actions/channel";
import { categoryResource } from "./actions/category";
import { memberResource } from "./actions/member";
import { roleResource } from "./actions/role";
import { communityResource } from "./actions/community";
import { inviteResource } from "./actions/invite";
import { botResource, emojiResource, userResource } from "./actions/user";
import { voiceResource } from "./actions/voice";
import { miniAppResource } from "./actions/miniapp";
import { webhookResource } from "./actions/webhook";
import { advancedResource } from "./actions/advanced";
import { sendAndWaitWebhook } from "./actions/sendAndWait";
import { credentialTest, listSearch, loadOptions, botCredentials } from "./shared/methods";
import { getBot } from "./shared/pool";
import { watch } from "./shared/waiting";

/** Every resource the bot connection offers, in menu order. */
export const BOT_RESOURCES: ResourceDef[] = [
  messageResource,
  channelResource,
  categoryResource,
  memberResource,
  roleResource,
  communityResource,
  inviteResource,
  userResource,
  botResource,
  emojiResource,
  voiceResource,
  miniAppResource,
  advancedResource,
];
export const ALL_RESOURCES: ResourceDef[] = [...BOT_RESOURCES, webhookResource];

function show(p: INodeProperties, resource: string, op: string): INodeProperties {
  const prev = (p.displayOptions?.show ?? {}) as IDataObject;
  return { ...p, displayOptions: { ...p.displayOptions, show: { ...prev, resource: [resource], operation: [op] } } } as INodeProperties;
}

function properties(): INodeProperties[] {
  const out: INodeProperties[] = [
    {
      displayName: "Connection Type",
      name: "authentication",
      type: "options",
      noDataExpression: true,
      options: [
        { name: "Bot", value: "bot", description: "Run a Vector bot inside n8n: messages, communities, members, voice and more" },
        { name: "Webhook", value: "webhook", description: "Post to one channel through a webhook URL" },
      ],
      default: "bot",
    },
    {
      displayName: "Resource",
      name: "resource",
      type: "options",
      noDataExpression: true,
      options: BOT_RESOURCES.map((r) => ({ name: r.name, value: r.value, description: r.description })),
      default: "message",
      displayOptions: { show: { authentication: ["bot"] } },
    },
    {
      displayName: "Resource",
      name: "resource",
      type: "options",
      noDataExpression: true,
      options: [{ name: webhookResource.name, value: webhookResource.value }],
      default: "webhook",
      displayOptions: { show: { authentication: ["webhook"] } },
    },
  ];
  for (const r of ALL_RESOURCES) {
    out.push({
      displayName: "Operation",
      name: "operation",
      type: "options",
      noDataExpression: true,
      displayOptions: { show: { resource: [r.value] } },
      options: r.ops.map((o) => ({ name: o.name, value: o.value, action: o.action, description: o.description })),
      default: r.ops[0].value,
    } as INodeProperties);
  }
  for (const r of ALL_RESOURCES) for (const o of r.ops) for (const p of o.properties) out.push(show(p, r.value, o.value));
  return out;
}

export function findOp(resource: string, operation: string): OpDef | undefined {
  return ALL_RESOURCES.find((r) => r.value === resource)?.ops.find((o) => o.value === operation);
}

/** Drop the SDK's raw JSON from outputs: the flattened fields carry it. */
function strip(v: any): any {
  if (Array.isArray(v)) return v.map(strip);
  if (v && typeof v === "object" && !Buffer.isBuffer(v)) {
    const o: IDataObject = {};
    for (const [k, x] of Object.entries(v)) if (k !== "raw") o[k] = strip(x);
    return o;
  }
  return v;
}

function isItem(v: any): v is INodeExecutionData {
  return v && typeof v === "object" && v.json && typeof v.json === "object" && Object.keys(v).every((k) => ["json", "binary", "pairedItem", "error"].includes(k));
}

export function toItems(r: OpResult, i: number, keepRaw = false): INodeExecutionData[] {
  const clean = (j: IDataObject) => (keepRaw ? j : (strip(j) as IDataObject));
  if (r == null) return [{ json: { success: true }, pairedItem: { item: i } }];
  const list = Array.isArray(r) ? r : [r];
  return list.map((x: any) => (isItem(x) ? { ...x, json: clean(x.json), pairedItem: x.pairedItem ?? { item: i } } : { json: clean(x), pairedItem: { item: i } }));
}

export class Vector implements INodeType {
  description: INodeTypeDescription = {
    displayName: "Vector",
    name: "vector",
    icon: "file:vector.svg",
    group: ["output"],
    version: 1,
    subtitle: '={{ $parameter["operation"] + ": " + $parameter["resource"] }}',
    description: "Send messages, manage communities and run a bot on Vector messenger",
    defaults: { name: "Vector" },
    inputs: [NodeConnectionTypes.Main],
    outputs: [NodeConnectionTypes.Main],
    usableAsTool: true,
    waitingNodeTooltip: '={{ $parameter["operation"] === "sendAndWait" ? "Waiting for an answer in Vector (or through the link in the message)" : "" }}',
    webhooks: [
      { name: "default", httpMethod: "GET", responseMode: "onReceived", responseData: "", path: "={{ $nodeId }}", restartWebhook: true, isFullPath: true },
      { name: "default", httpMethod: "POST", responseMode: "onReceived", responseData: "", path: "={{ $nodeId }}", restartWebhook: true, isFullPath: true },
    ],
    credentials: [
      { name: "vectorBotApi", required: true, testedBy: "vectorBotTest", displayOptions: { show: { authentication: ["bot"] } } },
      { name: "vectorWebhookApi", required: true, displayOptions: { show: { authentication: ["webhook"] } } },
    ],
    properties: properties(),
  };

  methods = { listSearch, loadOptions, credentialTest };

  async webhook(this: IWebhookFunctions): Promise<IWebhookResponseData> {
    return sendAndWaitWebhook.call(this);
  }

  async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
    const items = this.getInputData();
    const resource = this.getNodeParameter("resource", 0) as string;
    const operation = this.getNodeParameter("operation", 0) as string;
    const op = findOp(resource, operation);
    if (!op) throw new NodeOperationError(this.getNode(), `Unknown operation ${resource} → ${operation}`);
    const bot = op.noBot ? null : await getBot(botCredentials(await this.getCredentials("vectorBotApi")));
    if (bot) watch(bot); // answers to earlier "send and wait" messages count from now on
    const keepRaw = resource === "advanced";

    if (operation === "sendAndWait") {
      await op.run(new Ctx(this, 0, bot));
      return [items];
    }

    const out: INodeExecutionData[] = [];
    for (let i = 0; i < items.length; i++) {
      try {
        out.push(...toItems(await op.run(new Ctx(this, i, bot)), i, keepRaw));
      } catch (e) {
        if (this.continueOnFail()) {
          out.push({ json: { error: (e as Error).message }, pairedItem: { item: i } });
          continue;
        }
        if (e instanceof NodeOperationError) throw e;
        throw new NodeOperationError(this.getNode(), e as Error, { itemIndex: i });
      }
    }
    return [out];
  }
}
