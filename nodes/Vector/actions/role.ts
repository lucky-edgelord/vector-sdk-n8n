import type { IDataObject, INodeProperties } from "n8n-workflow";
import {
  type Ctx,
  type OpDef,
  type ResourceDef,
  bool,
  collection,
  communityRLC,
  fromBits,
  permissionsField,
  roleField,
  rolesField,
  str,
  toBits,
  channelRLC,
} from "./common";

export function roleInfo(r: any, communityId: string): IDataObject {
  return {
    id: r.id ?? r.role_id,
    name: r.name,
    communityId,
    color: typeof r.color === "number" ? `#${r.color.toString(16).padStart(6, "0")}` : (r.color ?? null),
    permissions: r.permissions ?? null,
    permissionNames: fromBits(r.permissions),
    shown: r.shown ?? r.hoist ?? null,
    position: r.position ?? r.index ?? null,
    channelId: r.channel_id ?? null,
    raw: r,
  };
}

const roleFields = (): INodeProperties[] => [
  str("name", "Name"),
  { displayName: "Color", name: "color", type: "color", default: "" } as INodeProperties,
  permissionsField("permissions", "Permissions"),
  bool("shown", "Show Separately", false, { description: "Whether members with this role are listed in their own group" }),
  { ...channelRLC(), required: false, displayName: "Only in Channel", description: "Make it a channel role that only applies in this channel" },
];

function spec(ctx: Ctx, f: IDataObject): IDataObject {
  const out: IDataObject = { community_id: ctx.s("communityId") };
  if (f.name !== undefined) out.name = f.name;
  if (f.color) out.color = parseInt(String(f.color).replace("#", ""), 16);
  if (f.permissions !== undefined) out.permissions = toBits(f.permissions);
  if (f.shown !== undefined) out.shown = !!f.shown;
  const ch = (f.channelId as IDataObject | undefined)?.value ?? f.channelId;
  if (ch) out.channel_id = ch;
  return out;
}

const create: OpDef = {
  value: "create",
  name: "Create",
  action: "Create a role",
  methods: ["community_create_role"],
  properties: [communityRLC(), str("name", "Name", { required: true }), collection("options", "Options", roleFields().filter((p) => p.name !== "name"))],
  async run(ctx) {
    const id = await ctx.call("community_create_role", spec(ctx, { ...ctx.opts(), name: ctx.s("name") }));
    return { id, name: ctx.s("name"), communityId: ctx.s("communityId") };
  },
};

const get: OpDef = {
  value: "get",
  name: "Get",
  action: "Get a role",
  methods: ["role_info"],
  properties: [communityRLC(), roleField()],
  async run(ctx) {
    return roleInfo(await ctx.call("role_info", { community_id: ctx.s("communityId"), role_id: ctx.s("roleId") }), ctx.s("communityId"));
  },
};

const getAll: OpDef = {
  value: "getAll",
  name: "Get Many",
  action: "Get many roles",
  methods: ["community_roles"],
  properties: [communityRLC()],
  async run(ctx) {
    return ((await ctx.call<any[]>("community_roles", { community_id: ctx.s("communityId") })) ?? []).map((r) => roleInfo(r, ctx.s("communityId")));
  },
};

const update: OpDef = {
  value: "update",
  name: "Update",
  action: "Update a role",
  methods: ["role_edit"],
  properties: [communityRLC(), roleField(), collection("updateFields", "Update Fields", roleFields(), { placeholder: "Add Field" })],
  async run(ctx) {
    await ctx.call("role_edit", { ...spec(ctx, ctx.opts("updateFields")), role_id: ctx.s("roleId") });
    return roleInfo(await ctx.call("role_info", { community_id: ctx.s("communityId"), role_id: ctx.s("roleId") }), ctx.s("communityId"));
  },
};

const del: OpDef = {
  value: "delete",
  name: "Delete",
  action: "Delete a role",
  methods: ["role_delete"],
  properties: [communityRLC(), roleField()],
  async run(ctx) {
    await ctx.call("role_delete", { community_id: ctx.s("communityId"), role_id: ctx.s("roleId") });
    return { id: ctx.s("roleId"), deleted: true };
  },
};

const holders: OpDef = {
  value: "getMembers",
  name: "Get Members",
  action: "Get the members who have a role",
  methods: ["role_holders"],
  properties: [communityRLC(), roleField()],
  async run(ctx) {
    const npubs = (await ctx.call<string[]>("role_holders", { community_id: ctx.s("communityId"), role_id: ctx.s("roleId") })) ?? [];
    return npubs.map((npub) => ({ npub, roleId: ctx.s("roleId") }));
  },
};

const reorder: OpDef = {
  value: "reorder",
  name: "Reorder",
  action: "Reorder roles",
  methods: ["community_reorder_roles"],
  properties: [communityRLC(), rolesField("roleIds", "Roles, Top First", { required: true })],
  async run(ctx) {
    const ids = ctx.p<string[]>("roleIds", []);
    await ctx.call("community_reorder_roles", { community_id: ctx.s("communityId"), top_first: ids });
    return { communityId: ctx.s("communityId"), order: ids };
  },
};

export const roleResource: ResourceDef = {
  value: "role",
  name: "Role",
  ops: [create, get, getAll, update, del, holders, reorder],
};
