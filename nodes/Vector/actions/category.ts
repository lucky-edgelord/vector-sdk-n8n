import {
  type OpDef,
  type ResourceDef,
  categoryField,
  communityRLC,
  num,
  permissionsField,
  str,
  toBits,
} from "./common";
import { channelInfo, overwriteTarget, target } from "./channel";

const cat = () => [communityRLC(), categoryField()];

const create: OpDef = {
  value: "create",
  name: "Create",
  action: "Create a category",
  methods: ["community_create_category"],
  properties: [communityRLC(), str("name", "Name", { required: true })],
  async run(ctx) {
    const id = await ctx.call("community_create_category", { community_id: ctx.s("communityId"), name: ctx.s("name") });
    return { id, name: ctx.s("name"), communityId: ctx.s("communityId") };
  },
};

const get: OpDef = {
  value: "get",
  name: "Get",
  action: "Get a category",
  methods: ["category_info"],
  properties: cat(),
  async run(ctx) {
    return { communityId: ctx.s("communityId"), ...(await ctx.call("category_info", { community_id: ctx.s("communityId"), category_id: ctx.s("categoryId") })) };
  },
};

const getAll: OpDef = {
  value: "getAll",
  name: "Get Many",
  action: "Get many categories",
  methods: ["community_categories"],
  properties: [communityRLC()],
  async run(ctx) {
    const list = (await ctx.call<any[]>("community_categories", { community_id: ctx.s("communityId") })) ?? [];
    return list.map((c) => ({ communityId: ctx.s("communityId"), id: c.category_id ?? c.id, ...c }));
  },
};

const channels: OpDef = {
  value: "getChannels",
  name: "Get Channels",
  action: "Get the channels in a category",
  methods: ["category_channels"],
  properties: cat(),
  async run(ctx) {
    const list = (await ctx.call<any[]>("category_channels", { community_id: ctx.s("communityId"), category_id: ctx.s("categoryId") })) ?? [];
    return list.map((c) => (typeof c === "string" ? { id: c, categoryId: ctx.s("categoryId") } : channelInfo(c, ctx.s("communityId"))));
  },
};

const rename: OpDef = {
  value: "rename",
  name: "Rename",
  action: "Rename a category",
  methods: ["category_rename"],
  properties: [...cat(), str("name", "New Name", { required: true })],
  async run(ctx) {
    await ctx.call("category_rename", { community_id: ctx.s("communityId"), category_id: ctx.s("categoryId"), name: ctx.s("name") });
    return { id: ctx.s("categoryId"), name: ctx.s("name") };
  },
};

const move: OpDef = {
  value: "move",
  name: "Move",
  action: "Move a category",
  methods: ["category_move"],
  properties: [...cat(), num("position", "Position", 0, { description: "0 is the top" })],
  async run(ctx) {
    await ctx.call("category_move", { community_id: ctx.s("communityId"), category_id: ctx.s("categoryId"), index: ctx.p("position", 0) });
    return { id: ctx.s("categoryId"), position: ctx.p("position", 0) };
  },
};

const del: OpDef = {
  value: "delete",
  name: "Delete",
  action: "Delete a category",
  description: "Its channels stay, outside any category",
  methods: ["category_delete"],
  properties: cat(),
  async run(ctx) {
    await ctx.call("category_delete", { community_id: ctx.s("communityId"), category_id: ctx.s("categoryId") });
    return { id: ctx.s("categoryId"), deleted: true };
  },
};

const setOverwrite: OpDef = {
  value: "setPermissions",
  name: "Set Permission Overwrite",
  action: "Set a category permission overwrite",
  description: "Synced channels in the category follow it",
  methods: ["category_set_overwrite"],
  properties: [...cat(), ...overwriteTarget(), permissionsField("allow", "Allow"), permissionsField("deny", "Deny")],
  async run(ctx) {
    const t = target(ctx);
    await ctx.call("category_set_overwrite", {
      community_id: ctx.s("communityId"),
      category_id: ctx.s("categoryId"),
      ...t,
      allow: toBits(ctx.p("allow", [])),
      deny: toBits(ctx.p("deny", [])),
    });
    return { categoryId: ctx.s("categoryId"), ...t, allow: ctx.p("allow", []), deny: ctx.p("deny", []) };
  },
};

export const categoryResource: ResourceDef = {
  value: "category",
  name: "Category",
  ops: [create, get, getAll, channels, rename, move, setOverwrite, del],
};
