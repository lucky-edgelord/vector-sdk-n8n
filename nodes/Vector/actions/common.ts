/**
 * The building blocks every operation uses: field builders (so the same field looks the same everywhere), the
 * per-item context with typed parameter access, and the native call helpers.
 */
import type {
  IBinaryData,
  IDataObject,
  IExecuteFunctions,
  INodeExecutionData,
  INodeProperties,
  INodePropertyOptions,
} from "n8n-workflow";
import { NodeOperationError } from "n8n-workflow";
import type { PooledBot } from "../shared/pool";

// ---- operation definitions ---------------------------------------------------------------------------------------

export type OpResult = IDataObject | IDataObject[] | INodeExecutionData | INodeExecutionData[] | null | undefined;

export interface OpDef {
  /** Operation value (unique within the resource). */
  value: string;
  name: string;
  /** Shown in the node picker, e.g. "Send a message". */
  action: string;
  description?: string;
  /** Native SDK methods this operation calls (the coverage test checks every method is reachable). */
  methods: string[];
  properties: INodeProperties[];
  /** Webhook-only operations run without a bot. */
  noBot?: boolean;
  run(ctx: Ctx): Promise<OpResult>;
}

export interface ResourceDef {
  value: string;
  name: string;
  description?: string;
  ops: OpDef[];
}

// ---- per-item context --------------------------------------------------------------------------------------------

export class Ctx {
  constructor(
    readonly fn: IExecuteFunctions,
    readonly i: number,
    private readonly botOrNull: PooledBot | null,
  ) {}

  get bot(): PooledBot {
    if (!this.botOrNull) throw new NodeOperationError(this.fn.getNode(), "This operation needs the Vector Bot credential");
    return this.botOrNull;
  }

  /** A parameter, with resource locators reduced to their value. */
  p<T = any>(name: string, fallback?: T): T {
    return this.fn.getNodeParameter(name, this.i, fallback as any, { extractValue: true }) as T;
  }

  /** A required, trimmed string parameter. */
  s(name: string): string {
    const v = String(this.p(name, "") ?? "").trim();
    if (!v) throw this.error(`"${name}" is empty`);
    return v;
  }

  /** An optional string parameter (undefined when empty). */
  os(name: string): string | undefined {
    const v = String(this.p(name, "") ?? "").trim();
    return v || undefined;
  }

  /** A collection parameter ("Options", "Update Fields"). */
  opts(name = "options"): IDataObject {
    return (this.p<IDataObject>(name, {}) ?? {}) as IDataObject;
  }

  error(message: string, description?: string): NodeOperationError {
    return new NodeOperationError(this.fn.getNode(), message, { itemIndex: this.i, description });
  }

  /** Call a native SDK method and return its JSON value. */
  async call<T = any>(method: string, args: Record<string, unknown> = {}, data?: Buffer | null): Promise<T> {
    return (await this.callRaw(method, args, data)).value as T;
  }

  /** Call a native SDK method and return its JSON value and bytes. */
  async callRaw(method: string, args: Record<string, unknown> = {}, data?: Buffer | null): Promise<{ value: any; bytes?: Buffer | null }> {
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(args)) if (v !== undefined && v !== "") clean[k] = v;
    try {
      return await this.bot.native.call(method, clean, data ?? null);
    } catch (e) {
      throw this.error(friendly((e as Error).message), `While calling ${method}`);
    }
  }

  /** The community a channel belongs to. */
  async communityOf(channelId: string): Promise<string> {
    const id = await this.call<string | null>("channel_community", { id: channelId }).catch(() => null);
    if (!id) throw this.error("That channel isn't in a community the bot has joined", channelId);
    return id;
  }

  /** Read an input binary property. */
  async binary(property: string): Promise<{ data: Buffer; meta: IBinaryData }> {
    const meta = this.fn.helpers.assertBinaryData(this.i, property);
    const data = await this.fn.helpers.getBinaryDataBuffer(this.i, property);
    return { data, meta };
  }

  /** Make an output item carrying a file. */
  async fileItem(json: IDataObject, data: Buffer, fileName: string, mimeType?: string, property = "data"): Promise<INodeExecutionData> {
    const bin = await this.fn.helpers.prepareBinaryData(data, fileName, mimeType);
    return { json, binary: { [property]: bin }, pairedItem: { item: this.i } };
  }
}

/** Rust error strings → something a workflow author can act on. */
export function friendly(msg: string): string {
  const m = msg.replace(/^Error:\s*/, "");
  if (/permission|not allowed|forbidden|lacks/i.test(m)) return `The bot isn't allowed to do that: ${m}`;
  if (/not found|unknown (channel|community|role|message)/i.test(m)) return `Not found: ${m}`;
  return m;
}

// ---- field builders -----------------------------------------------------------------------------------------------

type Extra = Partial<INodeProperties>;

export function str(name: string, displayName: string, extra: Extra = {}): INodeProperties {
  return { displayName, name, type: "string", default: "", ...extra } as INodeProperties;
}
export function text(name: string, displayName: string, extra: Extra = {}): INodeProperties {
  return str(name, displayName, { typeOptions: { rows: 4 }, ...extra });
}
export function num(name: string, displayName: string, def: number, extra: Extra = {}): INodeProperties {
  return { displayName, name, type: "number", default: def, ...extra } as INodeProperties;
}
export function bool(name: string, displayName: string, def: boolean, extra: Extra = {}): INodeProperties {
  return { displayName, name, type: "boolean", default: def, ...extra } as INodeProperties;
}
export function options(name: string, displayName: string, opts: INodePropertyOptions[], def: string, extra: Extra = {}): INodeProperties {
  return { displayName, name, type: "options", options: opts, default: def, ...extra } as INodeProperties;
}
export function collection(name: string, displayName: string, fields: INodeProperties[], extra: Extra = {}): INodeProperties {
  return { displayName, name, type: "collection", placeholder: "Add option", default: {}, options: fields, ...extra } as INodeProperties;
}
export function binaryProp(name = "binaryPropertyName", displayName = "Input Binary Field", extra: Extra = {}): INodeProperties {
  return str(name, displayName, { default: "data", required: true, hint: "The name of the input binary field holding the file", ...extra });
}
export function npubs(name: string, displayName: string, extra: Extra = {}): INodeProperties {
  return str(name, displayName, { placeholder: "npub1…, npub1…", description: "One or more npubs, separated by commas, spaces or new lines", ...extra });
}
export function list(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String).map((s) => s.trim()).filter(Boolean);
  return String(v ?? "").split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
}

const HEX64 = "^[0-9a-fA-F]{64}$";
const NPUB = "^npub1[02-9ac-hj-np-z]{58}$";

/** A resource locator: pick from a list, or paste an id. */
function locator(name: string, displayName: string, search: string, idPlaceholder: string, regex: string, extra: Extra = {}): INodeProperties {
  return {
    displayName,
    name,
    type: "resourceLocator",
    default: { mode: "list", value: "" },
    required: true,
    modes: [
      { displayName: "From List", name: "list", type: "list", typeOptions: { searchListMethod: search, searchable: true } },
      {
        displayName: "By ID",
        name: "id",
        type: "string",
        placeholder: idPlaceholder,
        validation: [{ type: "regex", properties: { regex, errorMessage: `Not a valid ${displayName.toLowerCase()} ID` } }],
      },
    ],
    ...extra,
  } as INodeProperties;
}

export const communityRLC = (extra: Extra = {}) =>
  locator("communityId", "Community", "communitySearch", "64 hex characters", HEX64, { description: "A community the bot has joined", ...extra });
export const channelRLC = (extra: Extra = {}) =>
  locator("channelId", "Channel", "channelSearch", "64 hex characters", HEX64, { description: "A community channel", ...extra });
export const voiceChannelRLC = (extra: Extra = {}) =>
  locator("channelId", "Voice Channel", "voiceChannelSearch", "64 hex characters", HEX64, extra);
export const memberRLC = (name = "npub", displayName = "Member", extra: Extra = {}) =>
  locator(name, displayName, "memberSearch", "npub1…", NPUB, { description: "Pick a member of the community, or paste an npub", ...extra });
export const userRLC = (name = "npub", displayName = "User", extra: Extra = {}) =>
  ({
    displayName,
    name,
    type: "resourceLocator",
    default: { mode: "npub", value: "" },
    required: true,
    modes: [
      {
        displayName: "By npub",
        name: "npub",
        type: "string",
        placeholder: "npub1…",
        validation: [{ type: "regex", properties: { regex: NPUB, errorMessage: "Not a valid npub" } }],
      },
      { displayName: "From List", name: "list", type: "list", typeOptions: { searchListMethod: "userSearch", searchable: true } },
    ],
    ...extra,
  }) as INodeProperties;

export const roleField = (name = "roleId", displayName = "Role", extra: Extra = {}) =>
  ({
    displayName,
    name,
    type: "options",
    typeOptions: { loadOptionsMethod: "getRoles", loadOptionsDependsOn: ["communityId.value"] },
    default: "",
    required: true,
    description: 'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
    ...extra,
  }) as INodeProperties;
export const rolesField = (name = "roleIds", displayName = "Roles", extra: Extra = {}) =>
  ({
    displayName,
    name,
    type: "multiOptions",
    typeOptions: { loadOptionsMethod: "getRoles", loadOptionsDependsOn: ["communityId.value"] },
    default: [],
    description: 'Choose from the list, or specify IDs using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
    ...extra,
  }) as INodeProperties;
export const categoryField = (name = "categoryId", displayName = "Category", extra: Extra = {}) =>
  ({
    displayName,
    name,
    type: "options",
    typeOptions: { loadOptionsMethod: "getCategories", loadOptionsDependsOn: ["communityId.value", "channelId.value"] },
    default: "",
    required: true,
    description: 'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
    ...extra,
  }) as INodeProperties;
export const messageIdField = (extra: Extra = {}) => str("messageId", "Message ID", { required: true, description: "The ID of the message (from a trigger or a previous node)", ...extra });

/** Where a message goes: a community channel, or a DM with a user. */
export const sendToFields = (): INodeProperties[] => [
  options(
    "sendTo",
    "Send To",
    [
      { name: "Channel", value: "channel", description: "A channel in a community" },
      { name: "User", value: "user", description: "A direct message" },
    ],
    "channel",
  ),
  { ...channelRLC(), displayOptions: { show: { sendTo: ["channel"] } } },
  { ...userRLC("userId", "User"), displayOptions: { show: { sendTo: ["user"] } } },
];

/** The chat id a "Send To" pair points at (channel id or npub). */
export function chatOf(ctx: Ctx): string {
  return ctx.p<string>("sendTo", "channel") === "user" ? ctx.s("userId") : ctx.s("channelId");
}

// ---- permissions ----------------------------------------------------------------------------------------------

/** Vector permission bits (vector-core community/roles.rs). */
export const PERMISSIONS: [string, string, number][] = [
  ["ManageRoles", "Manage Roles", 0],
  ["ManageChannels", "Manage Channels", 1],
  ["ManageCommunity", "Manage Community", 2],
  ["KickMembers", "Kick Members", 3],
  ["BanMembers", "Ban Members", 4],
  ["ManageMessages", "Manage Messages", 5],
  ["CreateInvite", "Create Invites", 6],
  ["ViewAuditLog", "View Audit Log", 8],
  ["MentionEveryone", "Mention Everyone", 9],
  ["PinMessages", "Pin Messages", 11],
  ["ViewChannel", "View Channel", 13],
  ["SendMessages", "Send Messages", 14],
  ["SendInThreads", "Send in Threads", 15],
  ["AttachFiles", "Attach Files", 16],
  ["AddReactions", "Add Reactions", 17],
  ["ReadMessageHistory", "Read Message History", 18],
  ["Connect", "Connect (Voice)", 19],
  ["Speak", "Speak", 20],
  ["Video", "Video", 21],
  ["PrioritySpeaker", "Priority Speaker", 22],
  ["MuteMembers", "Mute Members", 23],
  ["DeafenMembers", "Deafen Members", 24],
  ["MoveMembers", "Move Members", 25],
  ["ModerateMembers", "Time Out Members", 26],
  ["ManageNicknames", "Manage Nicknames", 28],
  ["ChangeNickname", "Change Nickname", 29],
];

export function permissionsField(name: string, displayName: string, extra: Extra = {}): INodeProperties {
  return {
    displayName,
    name,
    type: "multiOptions",
    options: PERMISSIONS.map(([value, n]) => ({ name: n, value })),
    default: [],
    ...extra,
  } as INodeProperties;
}

/** Flag names (or a number, or a numeric string) → the bitfield. */
export function toBits(v: unknown): number {
  if (typeof v === "number") return v;
  if (typeof v === "string" && /^\d+$/.test(v.trim())) return Number(v);
  let bits = 0;
  for (const f of list(v)) {
    const p = PERMISSIONS.find(([key, n]) => key.toLowerCase() === f.toLowerCase() || n.toLowerCase() === f.toLowerCase());
    if (!p) throw new Error(`Unknown permission "${f}"`);
    bits += 2 ** p[2];
  }
  return bits;
}

/** A bitfield → flag names. */
export function fromBits(bits: number | null | undefined): string[] {
  if (bits == null) return [];
  return PERMISSIONS.filter(([, , b]) => Math.floor(bits / 2 ** b) % 2 === 1).map(([key]) => key);
}

/** Wrap a plain value so it can be an output item. */
export function wrap(v: unknown, key = "result"): IDataObject {
  if (v && typeof v === "object" && !Array.isArray(v)) return v as IDataObject;
  return { [key]: v as any };
}
