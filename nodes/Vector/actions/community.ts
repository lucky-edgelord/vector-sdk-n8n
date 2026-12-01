import type { IDataObject } from "n8n-workflow";
import {
  type Ctx,
  type OpDef,
  type ResourceDef,
  binaryProp,
  bool,
  collection,
  communityRLC,
  fromBits,
  list,
  npubs,
  num,
  options,
  permissionsField,
  str,
  text,
  toBits,
} from "./common";

export async function communityInfo(ctx: Ctx, id: string, full = true): Promise<IDataObject> {
  const c = (m: string) => ctx.call(m, { community_id: id }).catch(() => null);
  const out: IDataObject = { id, name: await c("community_name"), description: await c("community_description"), owner: await c("community_owner") };
  if (!full) return out;
  const everyone = await c("community_everyone_permissions");
  Object.assign(out, {
    admins: (await c("community_admins")) ?? [],
    primaryChannelId: await c("community_primary_channel"),
    memberCount: ((await c("community_members")) ?? []).length,
    dissolved: !!(await c("community_is_dissolved")),
    everyonePermissions: everyone,
    everyonePermissionNames: fromBits(everyone),
    botCan: await c("community_capabilities"),
  });
  return out;
}

const get: OpDef = {
  value: "get",
  name: "Get",
  action: "Get a community",
  methods: [
    "community_name",
    "community_description",
    "community_owner",
    "community_admins",
    "community_primary_channel",
    "community_members",
    "community_is_dissolved",
    "community_everyone_permissions",
    "community_capabilities",
  ],
  properties: [communityRLC()],
  async run(ctx) {
    return communityInfo(ctx, ctx.s("communityId"));
  },
};

const getAll: OpDef = {
  value: "getAll",
  name: "Get Many",
  action: "Get the bot's communities",
  methods: ["communities"],
  properties: [bool("details", "Include Details", false, { description: "Whether to add admins, member count and the bot's own permissions (slower)" })],
  async run(ctx) {
    const ids = (await ctx.call<string[]>("communities")) ?? [];
    const out = [];
    for (const id of ids) out.push(await communityInfo(ctx, id, !!ctx.p("details", false)));
    return out;
  },
};

const create: OpDef = {
  value: "create",
  name: "Create",
  action: "Create a community",
  description: "The bot becomes its owner",
  methods: ["create_community"],
  properties: [
    str("name", "Name", { required: true }),
    collection("options", "Options", [
      text("description", "Description"),
      str("firstChannel", "First Channel Name", { placeholder: "general" }),
      str("relays", "Relays", { placeholder: "wss://…, wss://…", description: "Leave empty for the defaults" }),
    ]),
  ],
  async run(ctx) {
    const o = ctx.opts();
    const r = await ctx.call("create_community", {
      name: ctx.s("name"),
      description: o.description || undefined,
      first_channel: o.firstChannel || undefined,
      relays: o.relays ? list(o.relays) : undefined,
    });
    const id = typeof r === "string" ? r : (r?.id ?? r?.community_id);
    return { id, name: ctx.s("name"), ...(typeof r === "object" && r ? { result: r } : {}) };
  },
};

const update: OpDef = {
  value: "update",
  name: "Update",
  action: "Update a community",
  methods: ["community_edit", "community_set_everyone_permissions"],
  properties: [
    communityRLC(),
    collection("updateFields", "Update Fields", [str("name", "Name"), text("description", "Description"), permissionsField("everyonePermissions", "Everyone's Permissions")], { placeholder: "Add Field" }),
  ],
  async run(ctx) {
    const id = ctx.s("communityId");
    const f = ctx.opts("updateFields");
    if (f.name !== undefined || f.description !== undefined) {
      await ctx.call("community_edit", { community_id: id, name: f.name as string | undefined, description: f.description as string | undefined });
    }
    if (f.everyonePermissions !== undefined) await ctx.call("community_set_everyone_permissions", { community_id: id, permissions: toBits(f.everyonePermissions) });
    return communityInfo(ctx, id);
  },
};

const image = (kind: "icon" | "banner"): OpDef[] => [
  {
    value: `get${kind === "icon" ? "Icon" : "Banner"}`,
    name: `Get ${kind === "icon" ? "Icon" : "Banner"}`,
    action: `Download a community's ${kind}`,
    methods: [`community_${kind}`],
    properties: [communityRLC(), str("binaryPropertyName", "Put Output File in Field", { default: "data", required: true })],
    async run(ctx) {
      const r = await ctx.callRaw(`community_${kind}`, { community_id: ctx.s("communityId") });
      if (!r.bytes) return { communityId: ctx.s("communityId"), [kind]: null };
      return ctx.fileItem({ communityId: ctx.s("communityId") }, r.bytes, `${kind}.png`, undefined, ctx.p("binaryPropertyName", "data"));
    },
  },
  {
    value: `set${kind === "icon" ? "Icon" : "Banner"}`,
    name: `Set ${kind === "icon" ? "Icon" : "Banner"}`,
    action: `Change a community's ${kind}`,
    methods: [`community_set_${kind}`],
    properties: [communityRLC(), bool("remove", `Remove the ${kind}`, false), { ...binaryProp(), displayOptions: { show: { remove: [false] } } }],
    async run(ctx) {
      const data = ctx.p("remove", false) ? null : (await ctx.binary(ctx.s("binaryPropertyName"))).data;
      await ctx.call(`community_set_${kind}`, { community_id: ctx.s("communityId") }, data);
      return { communityId: ctx.s("communityId"), [kind]: data ? "updated" : "removed" };
    },
  },
];

const join: OpDef = {
  value: "join",
  name: "Join",
  action: "Join a community with an invite link",
  methods: ["join"],
  properties: [str("inviteUrl", "Invite Link", { required: true, placeholder: "https://vectorapp.io/invite/…" })],
  async run(ctx) {
    const id = await ctx.call("join", { invite_url: ctx.s("inviteUrl") });
    return { id, joined: true };
  },
};

const preview: OpDef = {
  value: "previewInvite",
  name: "Preview Invite Link",
  action: "Look at an invite link without joining",
  methods: ["preview_link"],
  properties: [str("inviteUrl", "Invite Link", { required: true })],
  async run(ctx) {
    return { inviteUrl: ctx.s("inviteUrl"), ...((await ctx.call("preview_link", { invite_url: ctx.s("inviteUrl") })) ?? {}) };
  },
};

const pending: OpDef = {
  value: "getPendingInvites",
  name: "Get Pending Invites",
  action: "Get invites waiting for the bot",
  methods: ["pending_invites"],
  properties: [],
  async run(ctx) {
    const list = (await ctx.call<any[]>("pending_invites")) ?? [];
    return list.map((i) => (typeof i === "string" ? { communityId: i } : { communityId: i.community_id ?? i.id, ...i }));
  },
};

const accept: OpDef = {
  value: "acceptInvite",
  name: "Accept Invite",
  action: "Accept an invite to a community",
  methods: ["accept_invite", "process_pending_invites"],
  properties: [
    bool("all", "Accept All Pending", false),
    { ...str("inviteCommunityId", "Community ID", { required: true, description: "From a Community Invite trigger or Get Pending Invites" }), displayOptions: { show: { all: [false] } } },
  ],
  async run(ctx) {
    if (ctx.p("all", false)) {
      await ctx.call("process_pending_invites");
      return { accepted: "all" };
    }
    await ctx.call("accept_invite", { community_id: ctx.s("inviteCommunityId") });
    return { communityId: ctx.s("inviteCommunityId"), accepted: true };
  },
};

const leave: OpDef = {
  value: "leave",
  name: "Leave",
  action: "Leave a community",
  methods: ["community_leave"],
  properties: [communityRLC()],
  async run(ctx) {
    await ctx.call("community_leave", { community_id: ctx.s("communityId") });
    return { id: ctx.s("communityId"), left: true };
  },
};

const dissolve: OpDef = {
  value: "dissolve",
  name: "Dissolve",
  action: "Dissolve a community",
  description: "Permanently close a community the bot owns, for everyone. This can't be undone.",
  methods: ["community_dissolve"],
  properties: [
    communityRLC(),
    bool("confirm", "I Understand This Can't Be Undone", false, { required: true }),
  ],
  async run(ctx) {
    if (!ctx.p("confirm", false)) throw ctx.error("Turn on the confirmation to dissolve a community");
    await ctx.call("community_dissolve", { community_id: ctx.s("communityId") });
    return { id: ctx.s("communityId"), dissolved: true };
  },
};

const audit: OpDef = {
  value: "getAuditLog",
  name: "Get Audit Log",
  action: "Get a community's audit log",
  methods: ["community_audit_log"],
  properties: [communityRLC(), num("limit", "Limit", 100, { typeOptions: { minValue: 1 } })],
  async run(ctx) {
    const log = (await ctx.call<any>("community_audit_log", { community_id: ctx.s("communityId") })) ?? [];
    const entries: any[] = Array.isArray(log) ? log : (log.entries ?? []);
    return entries.slice(0, Number(ctx.p("limit", 100))).map((e) => ({ communityId: ctx.s("communityId"), ...e }));
  },
};

const relays: OpDef = {
  value: "relays",
  name: "Manage Relays",
  action: "Get, check or change a community's relays",
  methods: ["community_relays", "community_check_relays", "community_move_relays", "community_voice_relays", "community_set_voice_relays"],
  properties: [
    communityRLC(),
    options(
      "relayAction",
      "Action",
      [
        { name: "Get Relays", value: "get" },
        { name: "Check Relays", value: "check", description: "Test relays before moving to them" },
        { name: "Move to Relays", value: "move" },
        { name: "Get Voice Relays", value: "getVoice" },
        { name: "Set Voice Relays", value: "setVoice" },
      ],
      "get",
    ),
    { ...str("relays", "Relays", { required: true, placeholder: "wss://…, wss://…" }), displayOptions: { show: { relayAction: ["check", "move", "setVoice"] } } },
  ],
  async run(ctx) {
    const id = ctx.s("communityId");
    const action = ctx.p<string>("relayAction", "get");
    const method = { get: "community_relays", check: "community_check_relays", move: "community_move_relays", getVoice: "community_voice_relays", setVoice: "community_set_voice_relays" }[action]!;
    const r = await ctx.call(method, { community_id: id, relays: ["check", "move", "setVoice"].includes(action) ? list(ctx.p("relays", "")) : undefined });
    return { communityId: id, action, result: r ?? null };
  },
};

const raid: OpDef = {
  value: "raid",
  name: "Raid Protection",
  action: "Contain a raid or read the raid report",
  methods: ["community_contain_raid", "community_raid_report"],
  properties: [
    communityRLC(),
    options("raidAction", "Action", [{ name: "Get Raid Report", value: "report" }, { name: "Contain Raid", value: "contain", description: "Ban the raiders and remove what they posted" }], "report"),
    { ...npubs("npubs", "Raiders", { required: true }), displayOptions: { show: { raidAction: ["contain"] } } },
    {
      ...collection("options", "Options", [
        npubs("cutAlso", "Also Cut Off"),
        num("windowStartSecs", "Remove Their Posts From (Unix Seconds)", 0, { description: "0 removes everything they posted" }),
      ]),
      displayOptions: { show: { raidAction: ["contain"] } },
    },
  ],
  async run(ctx) {
    const id = ctx.s("communityId");
    if (ctx.p("raidAction", "report") === "report") return { communityId: id, report: await ctx.call("community_raid_report", { community_id: id }) };
    const o = ctx.opts();
    const r = await ctx.call("community_contain_raid", {
      community_id: id,
      npubs: list(ctx.p("npubs", "")),
      cut_also: list(o.cutAlso),
      window_start_secs: (o.windowStartSecs as number) || undefined,
    });
    return { communityId: id, contained: list(ctx.p("npubs", "")), result: r ?? null };
  },
};

const repair: OpDef = {
  value: "repair",
  name: "Repair",
  action: "Repair a community's keys or roster",
  description: "Recovery tools for owners: explain or repair a community whose members fell out of sync",
  methods: ["community_explain_epoch", "community_repair_roster", "community_rescue_stranded", "community_refound", "sync_communities"],
  properties: [
    communityRLC(),
    options(
      "repairAction",
      "Action",
      [
        { name: "Explain Key State", value: "explain", description: "Read-only diagnosis" },
        { name: "Sync All Communities", value: "sync", description: "Re-fetch every community's state" },
        { name: "Repair Roster", value: "roster" },
        { name: "Rescue Stranded Members", value: "rescue" },
        { name: "Refound", value: "refound", description: "Re-key the community, keeping only the listed members" },
      ],
      "explain",
    ),
    { ...npubs("npubs", "Members", { required: true }), displayOptions: { show: { repairAction: ["rescue", "refound"] } } },
  ],
  async run(ctx) {
    const id = ctx.s("communityId");
    const action = ctx.p<string>("repairAction", "explain");
    const npubList = list(ctx.p("npubs", ""));
    const r =
      action === "explain"
        ? await ctx.call("community_explain_epoch", { community_id: id })
        : action === "sync"
          ? await ctx.call("sync_communities")
          : action === "roster"
            ? await ctx.call("community_repair_roster", { community_id: id })
            : action === "rescue"
              ? await ctx.call("community_rescue_stranded", { community_id: id, npubs: npubList })
              : await ctx.call("community_refound", { community_id: id, retain: npubList });
    return { communityId: id, action, result: r ?? null };
  },
};

export const communityResource: ResourceDef = {
  value: "community",
  name: "Community",
  ops: [get, getAll, create, update, ...image("icon"), ...image("banner"), join, preview, pending, accept, audit, relays, raid, repair, leave, dissolve],
};

