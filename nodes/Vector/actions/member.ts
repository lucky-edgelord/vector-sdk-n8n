import type { IDataObject, INodeProperties } from "n8n-workflow";
import {
  type Ctx,
  type OpDef,
  type ResourceDef,
  bool,
  collection,
  communityRLC,
  fromBits,
  list,
  memberRLC,
  npubs,
  num,
  options,
  PERMISSIONS,
  rolesField,
  str,
  toBits,
} from "./common";
import { displayName } from "../shared/serialize";

const who = () => [communityRLC(), memberRLC()];

async function memberInfo(ctx: Ctx, community: string, npub: string, extra: { nicknames?: any; timeouts?: any; admins?: string[]; owner?: string } = {}): Promise<IDataObject> {
  const roles = (await ctx.call<any[]>("member_roles", { community_id: community, npub }).catch(() => [])) ?? [];
  const until = extra.timeouts ? extra.timeouts[npub] : await ctx.call("member_timed_out_until", { community_id: community, npub }).catch(() => null);
  const perms = await ctx.call<number>("member_permissions", { community_id: community, npub }).catch(() => null);
  return {
    npub,
    communityId: community,
    name: await displayName(ctx.bot.native, npub),
    nickname: extra.nicknames ? (extra.nicknames[npub] ?? null) : await ctx.call("member_nickname", { community_id: community, npub }).catch(() => null),
    roles: roles.map((r) => (typeof r === "string" ? r : (r.id ?? r.role_id))),
    roleNames: roles.map((r) => (typeof r === "string" ? null : r.name)).filter(Boolean),
    isOwner: extra.owner !== undefined ? extra.owner === npub : await ctx.call("member_is_owner", { community_id: community, npub }).catch(() => null),
    isAdmin: extra.admins ? extra.admins.includes(npub) : await ctx.call("member_is_admin", { community_id: community, npub }).catch(() => null),
    timedOutUntil: until ? new Date(Number(until) < 1e12 ? Number(until) * 1000 : Number(until)).toISOString() : null,
    permissions: perms,
    permissionNames: fromBits(perms),
  };
}

const getAll: OpDef = {
  value: "getAll",
  name: "Get Many",
  action: "Get many members",
  methods: ["community_members", "community_nicknames", "community_timeouts", "community_admins", "community_owner", "member_roles", "member_permissions"],
  properties: [
    communityRLC(),
    bool("returnAll", "Return All", false),
    num("limit", "Limit", 50, { typeOptions: { minValue: 1 }, displayOptions: { show: { returnAll: [false] } } }),
    collection("options", "Options", [
      str("after", "After npub", { description: "Start after this member (for paging)" }),
      bool("simplify", "Simplify", false, { description: "Whether to return only npub, name and roles" }),
    ]),
  ],
  async run(ctx) {
    const community = ctx.s("communityId");
    const o = ctx.opts();
    let npubList = ((await ctx.call<string[]>("community_members", { community_id: community })) ?? []).slice().sort();
    if (o.after) npubList = npubList.filter((n) => n > String(o.after));
    if (!ctx.p("returnAll", false)) npubList = npubList.slice(0, Number(ctx.p("limit", 50)));
    const extra = {
      nicknames: (await ctx.call("community_nicknames", { community_id: community }).catch(() => ({}))) ?? {},
      timeouts: (await ctx.call("community_timeouts", { community_id: community }).catch(() => ({}))) ?? {},
      admins: (await ctx.call<string[]>("community_admins", { community_id: community }).catch(() => [])) ?? [],
      owner: (await ctx.call<string>("community_owner", { community_id: community }).catch(() => "")) ?? "",
    };
    const out = [];
    for (const n of npubList) {
      const m = await memberInfo(ctx, community, n, extra);
      out.push(o.simplify ? { npub: m.npub, name: m.name, nickname: m.nickname, roles: m.roles } : m);
    }
    return out;
  },
};

const get: OpDef = {
  value: "get",
  name: "Get",
  action: "Get a member",
  methods: ["member_roles", "member_nickname", "member_is_owner", "member_is_admin", "member_timed_out_until", "member_permissions", "member_is_banned"],
  properties: who(),
  async run(ctx) {
    const info = await memberInfo(ctx, ctx.s("communityId"), ctx.s("npub"));
    info.isBanned = await ctx.call("member_is_banned", { community_id: ctx.s("communityId"), npub: ctx.s("npub") }).catch(() => null);
    return info;
  },
};

/** One-call moderation operations on a single member. */
function simple(value: string, name: string, action: string, method: string, result: IDataObject, description?: string): OpDef {
  return {
    value,
    name,
    action,
    description,
    methods: [method],
    properties: who(),
    async run(ctx) {
      await ctx.call(method, { community_id: ctx.s("communityId"), npub: ctx.s("npub") });
      return { npub: ctx.s("npub"), communityId: ctx.s("communityId"), ...result };
    },
  };
}

const many = (value: string, name: string, action: string, method: string, key: string): OpDef => ({
  value,
  name,
  action,
  methods: [method],
  properties: [communityRLC(), npubs("npubs", "Members", { required: true })],
  async run(ctx) {
    const npubList = list(ctx.p("npubs", ""));
    const r = await ctx.call(method, { community_id: ctx.s("communityId"), npubs: npubList });
    return { communityId: ctx.s("communityId"), [key]: npubList, result: r ?? null };
  },
});

const timeout: OpDef = {
  value: "timeout",
  name: "Timeout",
  action: "Time out a member",
  description: "Stop a member posting for a while",
  methods: ["member_timeout"],
  properties: [
    ...who(),
    num("duration", "Duration", 10, { typeOptions: { minValue: 0, numberPrecision: 2 } }),
    options(
      "unit",
      "Unit",
      [
        { name: "Seconds", value: "seconds" },
        { name: "Minutes", value: "minutes" },
        { name: "Hours", value: "hours" },
        { name: "Days", value: "days" },
      ],
      "minutes",
    ),
  ],
  async run(ctx) {
    const mult = { seconds: 1, minutes: 60, hours: 3600, days: 86400 }[ctx.p<string>("unit", "minutes")] ?? 60;
    const seconds = Number(ctx.p("duration", 10)) * mult;
    await ctx.call("member_timeout", { community_id: ctx.s("communityId"), npub: ctx.s("npub"), seconds });
    return { npub: ctx.s("npub"), timedOutUntil: new Date(Date.now() + seconds * 1000).toISOString() };
  },
};

const roleChange = (add: boolean): OpDef => ({
  value: add ? "roleAdd" : "roleRemove",
  name: add ? "Add Role" : "Remove Role",
  action: add ? "Add a role to a member" : "Remove a role from a member",
  methods: [add ? "member_add_role" : "member_remove_role"],
  properties: [...who(), rolesField("roleIds", "Roles", { required: true })],
  async run(ctx) {
    const ids = ctx.p<string[] | string>("roleIds", []);
    for (const role_id of list(ids)) await ctx.call(add ? "member_add_role" : "member_remove_role", { community_id: ctx.s("communityId"), npub: ctx.s("npub"), role_id });
    return { npub: ctx.s("npub"), [add ? "added" : "removed"]: list(ids) };
  },
});

const setRoles: OpDef = {
  value: "setRoles",
  name: "Set Roles",
  action: "Replace a member's roles",
  methods: ["member_set_roles"],
  properties: [...who(), rolesField("roleIds", "Roles")],
  async run(ctx) {
    const ids = list(ctx.p("roleIds", []));
    await ctx.call("member_set_roles", { community_id: ctx.s("communityId"), npub: ctx.s("npub"), role_ids: ids });
    return { npub: ctx.s("npub"), roles: ids };
  },
};

const nickname: OpDef = {
  value: "setNickname",
  name: "Set Nickname",
  action: "Set a member's nickname",
  methods: ["member_set_nickname"],
  properties: [...who(), str("nickname", "Nickname", { description: "Empty clears it" })],
  async run(ctx) {
    await ctx.call("member_set_nickname", { community_id: ctx.s("communityId"), npub: ctx.s("npub"), nickname: String(ctx.p("nickname", "")) });
    return { npub: ctx.s("npub"), nickname: ctx.p("nickname", "") || null };
  },
};

const can: OpDef = {
  value: "checkPermission",
  name: "Check Permission",
  action: "Check whether a member has a permission",
  methods: ["member_can"],
  properties: [
    ...who(),
    {
      displayName: "Permission",
      name: "permission",
      type: "options",
      options: PERMISSIONS.map(([value, n]) => ({ name: n, value })),
      default: "SendMessages",
    } as INodeProperties,
  ],
  async run(ctx) {
    const permission = ctx.p<string>("permission");
    const allowed = await ctx.call("member_can", { community_id: ctx.s("communityId"), npub: ctx.s("npub"), permission: toBits([permission]) });
    return { npub: ctx.s("npub"), permission, allowed: !!allowed };
  },
};

const banned: OpDef = {
  value: "getBanned",
  name: "Get Banned",
  action: "Get banned members",
  methods: ["community_banned"],
  properties: [communityRLC()],
  async run(ctx) {
    return ((await ctx.call<string[]>("community_banned", { community_id: ctx.s("communityId") })) ?? []).map((npub) => ({ npub, communityId: ctx.s("communityId") }));
  },
};

const invite: OpDef = {
  value: "invite",
  name: "Invite",
  action: "Invite a user to a community",
  description: "Send a user an invite to join (they accept it in their app)",
  methods: ["community_invite"],
  properties: [communityRLC(), str("npub", "User npub", { required: true, placeholder: "npub1…" })],
  async run(ctx) {
    const r = await ctx.call("community_invite", { community_id: ctx.s("communityId"), npub: ctx.s("npub") });
    return { npub: ctx.s("npub"), communityId: ctx.s("communityId"), invited: true, result: r ?? null };
  },
};

export const memberResource: ResourceDef = {
  value: "member",
  name: "Member",
  ops: [
    getAll,
    get,
    roleChange(true),
    roleChange(false),
    setRoles,
    nickname,
    timeout,
    simple("removeTimeout", "Remove Timeout", "Remove a member's timeout", "member_remove_timeout", { timedOutUntil: null }),
    simple("kick", "Kick", "Kick a member", "member_kick", { kicked: true }, "Remove a member; they can rejoin with an invite"),
    simple("ban", "Ban", "Ban a member", "member_ban", { banned: true }),
    simple("unban", "Unban", "Unban a member", "member_unban", { banned: false }),
    many("banMany", "Ban Many", "Ban many members at once", "community_ban_many", "banned"),
    many("unbanMany", "Unban Many", "Unban many members at once", "community_unban_many", "unbanned"),
    banned,
    simple("grantAdmin", "Make Admin", "Make a member an admin", "member_grant_admin", { isAdmin: true }),
    simple("revokeAdmin", "Remove Admin", "Remove a member's admin", "member_revoke_admin", { isAdmin: false }),
    can,
    invite,
  ],
};

