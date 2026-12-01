import type {
  IDataObject,
  INodeExecutionData,
  INodeType,
  INodeTypeDescription,
  ITriggerFunctions,
  ITriggerResponse,
} from "n8n-workflow";
import { NodeConnectionTypes, NodeOperationError } from "n8n-workflow";
import { event as flatten, withNames } from "./shared/serialize";
import { getBot, type PooledBot } from "./shared/pool";
import { botCredentials, credentialTest, listSearch, loadOptions } from "./shared/methods";
import { watch } from "./shared/waiting";
import { list } from "./actions/common";

export const EVENTS: { name: string; value: string; description: string }[] = [
  { name: "Message", value: "message", description: "A new message in a channel or DM" },
  { name: "Slash Command", value: "command", description: "Someone used one of the commands set below" },
  { name: "Button Clicked", value: "buttonClick", description: "Someone tapped a button on a message the Vector node sent" },
  { name: "Message Edited", value: "messageUpdate", description: "" },
  { name: "Message Deleted", value: "messageDelete", description: "" },
  { name: "Reaction Added", value: "reactionAdd", description: "" },
  { name: "Reaction Removed", value: "reactionRemove", description: "" },
  { name: "Member Joined", value: "memberJoin", description: "Someone joined a community (with the invite they used)" },
  { name: "Member Left", value: "memberLeave", description: "Someone left or was removed from a community" },
  { name: "Community Invite", value: "communityInvite", description: "The bot was invited to a community" },
  { name: "Community Changed", value: "communityChange", description: "Name, roles, channels or settings changed" },
  { name: "Community Removed", value: "communityRemove", description: "The bot was removed from a community" },
  { name: "Community Dissolved", value: "communityDissolve", description: "" },
  { name: "Channel Ready", value: "channelKeyed", description: "The bot got access to a channel's messages" },
  { name: "Typing", value: "typing", description: "Someone is typing" },
  { name: "Voice Activity", value: "voicePresence", description: "Someone joined or left a voice channel" },
  { name: "Mini App Session", value: "miniAppSession", description: "Someone opened the Mini App the bot hosts (set below)" },
  { name: "Mini App Data", value: "miniAppData", description: "Realtime data (and peers joining or leaving) in hosted Mini App sessions" },
  { name: "Mini App Presence", value: "miniAppPresence", description: "Someone opened or closed a Mini App in a chat" },
  { name: "Connection Lost", value: "disconnect", description: "The bot lost its connection" },
];

const MESSAGE_EVENTS = ["message", "command", "messageUpdate"];

export class VectorTrigger implements INodeType {
  description: INodeTypeDescription = {
    displayName: "Vector Trigger",
    name: "vectorTrigger",
    icon: "file:vector.svg",
    group: ["trigger"],
    version: 1,
    subtitle: '={{ ($parameter["events"] || []).join(", ") }}',
    description: "Starts the workflow on Vector messenger events",
    defaults: { name: "Vector Trigger" },
    inputs: [],
    outputs: [NodeConnectionTypes.Main],
    credentials: [{ name: "vectorBotApi", required: true, testedBy: "vectorBotTest" }],
    properties: [
      {
        displayName: "Trigger On",
        name: "events",
        type: "multiOptions",
        options: EVENTS,
        default: ["message"],
        required: true,
      },
      {
        displayName: "Commands",
        name: "commands",
        type: "fixedCollection",
        typeOptions: { multipleValues: true },
        placeholder: "Add Command",
        default: {},
        displayOptions: { show: { events: ["command"] } },
        description: "Slash commands the bot offers. They stay registered until n8n restarts.",
        options: [
          {
            displayName: "Command",
            name: "values",
            values: [
              { displayName: "Name", name: "name", type: "string", default: "", required: true, placeholder: "e.g. weather" },
              { displayName: "Description", name: "description", type: "string", default: "", required: true },
              {
                displayName: "Arguments (JSON)",
                name: "args",
                type: "json",
                default: "[]",
                description:
                  'e.g. [{"name": "city", "type": "string", "required": true, "description": "Which city"}]. Types: string, int, number, flag, user, choice (with "choices": [...]).',
              },
            ],
          },
        ],
      },
      {
        displayName: "Mini App to Host",
        name: "miniApp",
        type: "fixedCollection",
        placeholder: "Set Mini App",
        default: {},
        displayOptions: { show: { events: ["miniAppSession", "miniAppData"] } },
        options: [
          {
            displayName: "Mini App",
            name: "values",
            values: [
              { displayName: "App", name: "app", type: "string", default: "", required: true, description: "The Mini App's name, ID or .xdc hash" },
              { displayName: "Match by Hash", name: "byHash", type: "boolean", default: false },
              {
                displayName: "Join When",
                name: "joinWhen",
                type: "options",
                options: [
                  { name: "Someone Opens It", value: "opened" },
                  { name: "It Is Shared", value: "shared" },
                ],
                default: "opened",
              },
            ],
          },
        ],
      },
      {
        displayName: "Filters",
        name: "filters",
        type: "collection",
        placeholder: "Add Filter",
        default: {},
        options: [
          {
            displayName: "Where",
            name: "where",
            type: "options",
            options: [
              { name: "Anywhere", value: "any" },
              { name: "Communities Only", value: "community" },
              { name: "DMs Only", value: "dm" },
            ],
            default: "any",
          },
          {
            displayName: "Community IDs",
            name: "communities",
            type: "string",
            default: "",
            description: "Only these communities (IDs, comma separated)",
          },
          {
            displayName: "Channel IDs",
            name: "channels",
            type: "string",
            default: "",
            description: "Only these channels (IDs, comma separated)",
          },
          {
            displayName: "From npubs",
            name: "authors",
            type: "string",
            default: "",
            description: "Only events by these people (comma separated)",
          },
          {
            displayName: "Starts With",
            name: "prefix",
            type: "string",
            default: "",
            placeholder: "e.g. !",
            description: "Messages only: only those starting with this text",
          },
          {
            displayName: "Contains",
            name: "contains",
            type: "string",
            default: "",
            description: "Messages only: only those containing this text (case-insensitive)",
          },
          {
            displayName: "Mentions the Bot",
            name: "mentionsBot",
            type: "boolean",
            default: false,
            description: "Whether to only trigger on messages that mention the bot or reply to it",
          },
          {
            displayName: "Include the Bot's Own Events",
            name: "includeSelf",
            type: "boolean",
            default: false,
          },
          {
            displayName: "Emoji",
            name: "emoji",
            type: "string",
            default: "",
            description: "Reactions only: only these emoji (comma separated)",
          },
          {
            displayName: "Button IDs",
            name: "buttons",
            type: "string",
            default: "",
            description: "Buttons only: only these button IDs (comma separated)",
          },
        ],
      },
      {
        displayName: "Options",
        name: "options",
        type: "collection",
        placeholder: "Add option",
        default: {},
        options: [
          {
            displayName: "Download Attachments",
            name: "download",
            type: "boolean",
            default: false,
            description: "Whether to put message files in binary fields (attachment_0, attachment_1, …)",
          },
          {
            displayName: "Accept Invites",
            name: "acceptInvites",
            type: "boolean",
            default: false,
            description: "Whether to join communities the bot is invited to (the event still fires)",
          },
          {
            displayName: "Add Names",
            name: "names",
            type: "boolean",
            default: true,
            description: "Whether to add display names next to npubs",
          },
          {
            displayName: "Include Raw Event",
            name: "raw",
            type: "boolean",
            default: false,
            description: "Whether to add the SDK's original event JSON",
          },
        ],
      },
    ],
  };

  methods = { listSearch, loadOptions, credentialTest };

  async trigger(this: ITriggerFunctions): Promise<ITriggerResponse> {
    const bot = await getBot(botCredentials(await this.getCredentials("vectorBotApi")));
    watch(bot);
    const events = new Set(this.getNodeParameter("events", []) as string[]);
    const filters = this.getNodeParameter("filters", {}) as IDataObject;
    const opts = this.getNodeParameter("options", {}) as IDataObject;
    if (!events.size) throw new NodeOperationError(this.getNode(), "Choose at least one event");

    if (events.has("command")) registerCommands(this, bot);
    if (events.has("miniAppSession") || events.has("miniAppData")) hostMiniApp(this, bot);

    const pass = passFilter(bot, filters);
    const emit = async (item: IDataObject, rawEv?: unknown) => {
      if (!pass(item)) return;
      if (opts.names !== false) await withNames(bot.native, item, ["author", "npub", "deletedBy", "invitedBy"]);
      const out: INodeExecutionData = { json: stripRaw(item, opts.raw ? rawEv : undefined) };
      if (opts.download && Array.isArray(item.attachments) && item.attachments.length) out.binary = await download(this, bot, item);
      this.emit([[out]]);
    };

    const onRaw = (ev: any) => {
      const item = flatten(ev);
      if (!events.has(String(item.event))) return;
      if (item.event === "communityInvite" && opts.acceptInvites) {
        void bot.native.call("accept_invite", { community_id: item.communityId }, null).catch(() => undefined);
      }
      void emit(item, ev).catch((e) => this.logger?.warn?.(`Vector Trigger: ${(e as Error).message}`));
    };

    const onInteraction = (i: any) => {
      if (!events.has("buttonClick")) return;
      const item: IDataObject = {
        event: "buttonClick",
        customId: i.customId,
        values: i.values ?? null,
        messageId: i.message?.id ?? null,
        chatId: i.channelId ?? i.message?.channelId ?? null,
        channelId: i.guildId ? (i.channelId ?? null) : null,
        communityId: i.guildId ?? null,
        isDM: !i.guildId,
        author: i.user?.id ?? null,
      };
      void emit(item).catch(() => undefined);
    };

    const onSession = (s: any) => {
      if (events.has("miniAppSession")) void emit({ event: "miniAppSession", session: s.handle, handler: s.handler, app: s.app, selfAddr: s.selfAddr });
      if (!events.has("miniAppData")) return;
      const base = { session: s.handle, app: s.app?.name ?? s.app?.id ?? null };
      s.on("data", (d: any) => {
        const text = Buffer.isBuffer(d.data) ? d.data.toString("utf8") : String(d.data ?? "");
        let json: unknown = null;
        try {
          json = JSON.parse(text);
        } catch {
          /* not JSON */
        }
        void emit({ event: "miniAppData", ...base, from: d.from?.npub ?? d.from ?? null, peer: d.from ?? null, direct: !!d.direct, text, json: json as IDataObject });
      });
      s.on("peerJoin", (p: any) => void emit({ event: "miniAppPeerJoin", ...base, npub: p?.npub ?? null, peer: p }));
      s.on("peerLeave", (p: any) => void emit({ event: "miniAppPeerLeave", ...base, npub: p?.npub ?? null, peer: p }));
      s.on("end", () => void emit({ event: "miniAppEnd", ...base }));
    };

    bot.client.on("raw", onRaw);
    bot.client.on("interactionCreate", onInteraction);
    bot.client.on("miniAppSession", onSession);
    return {
      closeFunction: async () => {
        bot.client.off("raw", onRaw);
        bot.client.off("interactionCreate", onInteraction);
        bot.client.off("miniAppSession", onSession);
      },
    };
  }
}

function stripRaw(item: IDataObject, raw: unknown): IDataObject {
  const strip = (v: any): any => {
    if (Array.isArray(v)) return v.map(strip);
    if (v && typeof v === "object" && !Buffer.isBuffer(v)) {
      const o: IDataObject = {};
      for (const [k, x] of Object.entries(v)) if (k !== "raw") o[k] = strip(x);
      return o;
    }
    return v;
  };
  const out = strip(item) as IDataObject;
  if (raw !== undefined) out.raw = raw as IDataObject;
  return out;
}

const registered = new WeakMap<object, Set<string>>();

function registerCommands(fn: ITriggerFunctions, bot: PooledBot): void {
  const cmds = (((fn.getNodeParameter("commands", {}) as IDataObject)?.values ?? []) as IDataObject[]).filter((c) => c.name);
  const done = registered.get(bot.client) ?? new Set<string>();
  registered.set(bot.client, done);
  for (const c of cmds) {
    const name = String(c.name).replace(/^\//, "").trim().toLowerCase();
    if (done.has(name)) continue;
    const args = typeof c.args === "string" ? JSON.parse(c.args || "[]") : (c.args ?? []);
    try {
      bot.native.registerCommand(name, String(c.description || name), args);
      done.add(name);
    } catch (e) {
      throw new NodeOperationError(fn.getNode(), `Couldn't register /${name}: ${(e as Error).message}`);
    }
  }
}

const hosted = new WeakMap<object, Set<string>>();

function hostMiniApp(fn: ITriggerFunctions, bot: PooledBot): void {
  const v = ((fn.getNodeParameter("miniApp", {}) as IDataObject)?.values ?? null) as IDataObject | null;
  if (!v?.app) return;
  const done = hosted.get(bot.client) ?? new Set<string>();
  hosted.set(bot.client, done);
  const key = `${v.app}|${v.byHash}|${v.joinWhen}`;
  if (done.has(key)) return;
  bot.client.miniApps.register(String(v.app), { byHash: !!v.byHash, joinWhen: (v.joinWhen as "opened" | "shared") ?? "opened" });
  done.add(key);
}

/** Build the filter test once per activation. */
export function passFilter(bot: PooledBot, f: IDataObject): (item: IDataObject) => boolean {
  const communities = new Set(list(f.communities));
  const channels = new Set(list(f.channels));
  const authors = new Set(list(f.authors));
  const emoji = new Set(list(f.emoji));
  const buttons = new Set(list(f.buttons));
  const prefix = String(f.prefix ?? "");
  const contains = String(f.contains ?? "").toLowerCase();
  return (item) => {
    const by = (item.author ?? item.npub) as string | undefined;
    if (!f.includeSelf && by && by === bot.npub) return false;
    if (!f.includeSelf && item.mine === true) return false;
    if (f.where === "dm" && item.isDM === false) return false;
    if (f.where === "community" && (item.isDM === true || (typeof item.chatId === "string" && item.chatId.startsWith("npub1")))) return false;
    if (communities.size && !communities.has(String(item.communityId ?? ""))) return false;
    if (channels.size && !channels.has(String(item.channelId ?? item.chatId ?? ""))) return false;
    if (authors.size && !(by && authors.has(by))) return false;
    if (emoji.size && item.event === "reactionAdd" && !emoji.has(String(item.emoji))) return false;
    if (buttons.size && item.event === "buttonClick" && !buttons.has(String(item.customId))) return false;
    if (MESSAGE_EVENTS.includes(String(item.event))) {
      const content = String(item.content ?? "");
      if (prefix && !content.startsWith(prefix)) return false;
      if (contains && !content.toLowerCase().includes(contains)) return false;
      if (f.mentionsBot && !content.includes(bot.npub) && item.replyToAuthor !== bot.npub) return false;
    }
    return true;
  };
}

async function download(fn: ITriggerFunctions, bot: PooledBot, item: IDataObject): Promise<INodeExecutionData["binary"]> {
  const out: NonNullable<INodeExecutionData["binary"]> = {};
  const raw = (item.raw as any)?.message?.attachments ?? (item.raw as any)?.attachments ?? [];
  let n = 0;
  for (const a of raw) {
    const r = await bot.native.call("download_attachment", { attachment: a, author_npub: item.author ?? undefined }, null).catch(() => null);
    if (!r?.bytes) continue;
    out[`attachment_${n++}`] = await fn.helpers.prepareBinaryData(r.bytes, a.name || `${a.id}.${a.extension}`);
  }
  return out;
}
