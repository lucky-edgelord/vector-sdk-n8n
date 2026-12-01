import type { IDataObject, INodeProperties } from "n8n-workflow";
import {
  type Ctx,
  type OpDef,
  type ResourceDef,
  bool,
  categoryField,
  channelRLC,
  collection,
  communityRLC,
  fromBits,
  memberRLC,
  num,
  options,
  permissionsField,
  roleField,
  str,
  toBits,
} from "./common";

const VIEWS = [
  { name: "Text (Chat)", value: "chat" },
  { name: "Voice", value: "voice" },
  { name: "Forum", value: "forum" },
];

export function channelInfo(c: any, communityId?: string): IDataObject {
  return {
    id: c.channel_id ?? c.id,
    name: c.name,
    communityId: communityId ?? c.community_id ?? null,
    type: c.view ?? "chat",
    categoryId: c.category_id ?? null,
    topic: c.topic || null,
    private: !!c.private,
    readOnly: c.read_only ?? null,
    position: c.position ?? c.index ?? null,
    raw: c,
  };
}

/** Who a permission overwrite is for. Shared with categories. */
export const overwriteTarget = (): INodeProperties[] => [
  options(
    "targetKind",
    "For",
    [
      { name: "Everyone", value: "everyone" },
      { name: "Role", value: "role" },
      { name: "Member", value: "member" },
    ],
    "role",
  ),
  { ...roleField("targetRole", "Role"), displayOptions: { show: { targetKind: ["role"] } } },
  { ...memberRLC("targetMember", "Member"), displayOptions: { show: { targetKind: ["member"] } } },
];

export function target(ctx: Ctx): { target_kind: string; target_id?: string } {
  const kind = ctx.p<string>("targetKind", "role");
  if (kind === "role") return { target_kind: kind, target_id: ctx.s("targetRole") };
  if (kind === "member") return { target_kind: kind, target_id: ctx.s("targetMember") };
  return { target_kind: "everyone" };
}

const create: OpDef = {
  value: "create",
  name: "Create",
  action: "Create a channel",
  methods: ["community_create_channel", "community_create_category"],
  properties: [
    communityRLC(),
    str("name", "Name", { required: true, placeholder: "e.g. general" }),
    options("type", "Type", [...VIEWS, { name: "Category", value: "category" }], "chat"),
    collection("options", "Options", [
      bool("private", "Private", false, { description: "Whether only members given access (and admins) can see it" }),
      { ...categoryField("categoryId", "Category"), required: false },
      str("topic", "Topic"),
    ]),
  ],
  async run(ctx) {
    const community = ctx.s("communityId");
    const type = ctx.p<string>("type", "chat");
    if (type === "category") {
      const id = await ctx.call("community_create_category", { community_id: community, name: ctx.s("name") });
      return { id, name: ctx.s("name"), type: "category", communityId: community };
    }
    const o = ctx.opts();
    const id = await ctx.call("community_create_channel", {
      community_id: community,
      name: ctx.s("name"),
      private: !!o.private,
      category_id: o.categoryId || undefined,
      view: type,
      topic: o.topic || undefined,
    });
    return { id, name: ctx.s("name"), type, communityId: community, private: !!o.private, categoryId: o.categoryId || null };
  },
};

const get: OpDef = {
  value: "get",
  name: "Get",
  action: "Get a channel",
  methods: ["channel_info", "channel_community"],
  properties: [channelRLC()],
  async run(ctx) {
    const id = ctx.s("channelId");
    return channelInfo(await ctx.call("channel_info", { id }), await ctx.communityOf(id));
  },
};

const getAll: OpDef = {
  value: "getAll",
  name: "Get Many",
  action: "Get many channels",
  methods: ["community_channel_infos", "community_channels", "community_primary_channel"],
  properties: [
    communityRLC(),
    bool("returnAll", "Return All", true),
    num("limit", "Limit", 50, { typeOptions: { minValue: 1 }, displayOptions: { show: { returnAll: [false] } } }),
    collection("options", "Options", [
      {
        displayName: "Filter by Type",
        name: "filter",
        type: "multiOptions",
        options: VIEWS,
        default: [],
      } as INodeProperties,
      bool("readableOnly", "Only Channels the Bot Can Read", false),
    ]),
  ],
  async run(ctx) {
    const community = ctx.s("communityId");
    const o = ctx.opts();
    let list = ((await ctx.call<any[]>("community_channel_infos", { community_id: community })) ?? []).map((c) => channelInfo(c, community));
    const primary = await ctx.call("community_primary_channel", { community_id: community }).catch(() => null);
    for (const c of list) c.primary = c.id === primary;
    if (o.readableOnly) {
      const readable = new Set(((await ctx.call<any[]>("community_channels", { community_id: community })) ?? []).filter((c) => c.readable !== false).map((c) => c.channel_id));
      list = list.filter((c) => readable.has(c.id));
    }
    const types = (o.filter as string[] | undefined) ?? [];
    if (types.length) list = list.filter((c) => types.includes(String(c.type)));
    return ctx.p("returnAll", true) ? list : list.slice(0, Number(ctx.p("limit", 50)));
  },
};

const update: OpDef = {
  value: "update",
  name: "Update",
  action: "Update a channel",
  methods: ["channel_rename", "channel_set_topic", "channel_set_view", "channel_set_read_only", "community_set_channel_private", "channel_move"],
  properties: [
    channelRLC(),
    collection("updateFields", "Update Fields", [
      str("name", "Name"),
      str("topic", "Topic", { description: "Empty clears it" }),
      options("type", "Type", VIEWS, "chat"),
      bool("readOnly", "Read-Only (Announcements)", false),
      bool("private", "Private", false),
      { ...categoryField("categoryId", "Move to Category"), required: false, description: "Use the expression {{ '' }} to take it out of its category" },
      num("position", "Position", 0, { description: "Its place in the list (0 is the top)" }),
    ], { placeholder: "Add Field" }),
  ],
  async run(ctx) {
    const id = ctx.s("channelId");
    const f = ctx.opts("updateFields");
    if (f.name !== undefined) await ctx.call("channel_rename", { id, name: String(f.name) });
    if (f.topic !== undefined) await ctx.call("channel_set_topic", { id, topic: String(f.topic) || undefined });
    if (f.type !== undefined) await ctx.call("channel_set_view", { id, view: String(f.type) });
    if (f.readOnly !== undefined) await ctx.call("channel_set_read_only", { id, read_only: !!f.readOnly });
    if (f.private !== undefined) await ctx.call("community_set_channel_private", { community_id: await ctx.communityOf(id), channel_id: id, private: !!f.private });
    if (f.categoryId !== undefined || f.position !== undefined) {
      await ctx.call("channel_move", { id, category_id: f.categoryId || undefined, index: f.position as number | undefined });
    }
    return channelInfo(await ctx.call("channel_info", { id }), await ctx.communityOf(id));
  },
};

const del: OpDef = {
  value: "deleteChannel",
  name: "Delete",
  action: "Delete a channel",
  methods: ["community_delete_channel"],
  properties: [channelRLC()],
  async run(ctx) {
    const id = ctx.s("channelId");
    await ctx.call("community_delete_channel", { community_id: await ctx.communityOf(id), channel_id: id });
    return { id, deleted: true };
  },
};

const getOverwrites: OpDef = {
  value: "getPermissions",
  name: "Get Permission Overwrites",
  action: "Get a channel's permission overwrites",
  methods: ["channel_overwrites"],
  properties: [channelRLC()],
  async run(ctx) {
    const list = await ctx.call<any[]>("channel_overwrites", { id: ctx.s("channelId") });
    return (list ?? []).map((o) => ({ ...o, allowNames: fromBits(o.allow), denyNames: fromBits(o.deny) }));
  },
};

const setOverwrite: OpDef = {
  value: "setPermissions",
  name: "Set Permission Overwrite",
  action: "Set a channel permission overwrite",
  description: "Allow or deny permissions in this channel for everyone, a role or a member",
  methods: ["channel_set_overwrite"],
  properties: [channelRLC(), ...overwriteTarget(), permissionsField("allow", "Allow"), permissionsField("deny", "Deny")],
  async run(ctx) {
    const id = ctx.s("channelId");
    const t = target(ctx);
    await ctx.call("channel_set_overwrite", { id, ...t, allow: toBits(ctx.p("allow", [])), deny: toBits(ctx.p("deny", [])) });
    return { channelId: id, ...t, allow: ctx.p("allow", []), deny: ctx.p("deny", []) };
  },
};

const clearOverwrite: OpDef = {
  value: "clearPermissions",
  name: "Clear Permission Overwrite",
  action: "Clear a channel permission overwrite",
  methods: ["channel_clear_overwrite"],
  properties: [channelRLC(), ...overwriteTarget()],
  async run(ctx) {
    const id = ctx.s("channelId");
    const t = target(ctx);
    await ctx.call("channel_clear_overwrite", { id, ...t });
    return { channelId: id, ...t, cleared: true };
  },
};

const syncPermissions: OpDef = {
  value: "syncPermissions",
  name: "Sync Permissions",
  action: "Sync a channel's permissions with its category",
  methods: ["channel_sync_permissions"],
  properties: [channelRLC()],
  async run(ctx) {
    await ctx.call("channel_sync_permissions", { id: ctx.s("channelId") });
    return { channelId: ctx.s("channelId"), synced: true };
  },
};

const permissionsOf: OpDef = {
  value: "permissionsOf",
  name: "Get Member Permissions",
  action: "Get what a member may do in a channel",
  methods: ["channel_permissions_of", "member_can_read"],
  properties: [channelRLC(), memberRLC()],
  async run(ctx) {
    const id = ctx.s("channelId");
    const npub = ctx.s("npub");
    const bits = await ctx.call<number>("channel_permissions_of", { id, npub });
    const canRead = await ctx.call<boolean>("member_can_read", { community_id: await ctx.communityOf(id), npub, channel_id: id }).catch(() => null);
    return { channelId: id, npub, permissions: bits, permissionNames: fromBits(bits), canRead };
  },
};

const access = (grant: boolean): OpDef => ({
  value: grant ? "grantAccess" : "revokeAccess",
  name: grant ? "Grant Access" : "Revoke Access",
  action: grant ? "Give a member access to a private channel" : "Take a member's access to a private channel",
  methods: [grant ? "community_grant_access" : "community_revoke_access"],
  properties: [channelRLC(), memberRLC()],
  async run(ctx) {
    const id = ctx.s("channelId");
    await ctx.call(grant ? "community_grant_access" : "community_revoke_access", { community_id: await ctx.communityOf(id), channel_id: id, npub: ctx.s("npub") });
    return { channelId: id, npub: ctx.s("npub"), access: grant };
  },
});

const members: OpDef = {
  value: "getMembers",
  name: "Get Members",
  action: "Get who can see a channel",
  methods: ["community_channel_members", "community_channel_access"],
  properties: [channelRLC()],
  async run(ctx) {
    const id = ctx.s("channelId");
    const community = await ctx.communityOf(id);
    const npubs = (await ctx.call<string[]>("community_channel_members", { community_id: community, channel_id: id })) ?? [];
    const accessInfo = await ctx.call("community_channel_access", { community_id: community, channel_id: id }).catch(() => null);
    return npubs.map((npub) => ({ channelId: id, npub, access: accessInfo }));
  },
};

const sync: OpDef = {
  value: "sync",
  name: "Fetch History",
  action: "Download a channel's older history",
  description: "Fetch messages the bot hasn't stored yet from the relays",
  methods: ["channel_sync"],
  properties: [
    channelRLC(),
    collection("options", "Options", [
      num("maxEvents", "Max Messages", 500),
      str("before", "Before Message ID"),
      { displayName: "Since", name: "since", type: "dateTime", default: "" } as INodeProperties,
    ]),
  ],
  async run(ctx) {
    const o = ctx.opts();
    const r = await ctx.call("channel_sync", {
      id: ctx.s("channelId"),
      max_events: o.maxEvents as number | undefined,
      before: o.before || undefined,
      since_ms: o.since ? new Date(String(o.since)).getTime() : undefined,
    });
    return { channelId: ctx.s("channelId"), ...((r && typeof r === "object" ? r : { result: r }) as IDataObject) };
  },
};

export const channelResource: ResourceDef = {
  value: "channel",
  name: "Channel",
  ops: [create, get, getAll, update, del, getOverwrites, setOverwrite, clearOverwrite, syncPermissions, permissionsOf, access(true), access(false), members, sync],
};
