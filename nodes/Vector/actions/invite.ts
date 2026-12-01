import type { INodeProperties } from "n8n-workflow";
import { type OpDef, type ResourceDef, collection, communityRLC, str } from "./common";

const create: OpDef = {
  value: "create",
  name: "Create Link",
  action: "Create an invite link",
  methods: ["community_create_invite"],
  properties: [
    communityRLC(),
    collection("options", "Options", [
      { displayName: "Expires At", name: "expiresAt", type: "dateTime", default: "" } as INodeProperties,
      str("label", "Label", { description: "Shown in Member Joined events, so you can tell where people came from" }),
    ]),
  ],
  async run(ctx) {
    const o = ctx.opts();
    const r = await ctx.call("community_create_invite", {
      community_id: ctx.s("communityId"),
      expires_at_ms: o.expiresAt ? new Date(String(o.expiresAt)).getTime() : undefined,
      label: o.label || undefined,
    });
    return typeof r === "string" ? { communityId: ctx.s("communityId"), url: r } : { communityId: ctx.s("communityId"), ...r };
  },
};

const getAll: OpDef = {
  value: "getAll",
  name: "Get Many",
  action: "Get a community's invite links",
  methods: ["community_invite_links"],
  properties: [communityRLC()],
  async run(ctx) {
    return ((await ctx.call<any[]>("community_invite_links", { community_id: ctx.s("communityId") })) ?? []).map((l) => ({ communityId: ctx.s("communityId"), ...l }));
  },
};

const revoke: OpDef = {
  value: "revoke",
  name: "Revoke",
  action: "Revoke an invite link",
  methods: ["community_revoke_invite"],
  properties: [communityRLC(), str("token", "Invite Token", { required: true, description: "The token from Get Many (or the end of the link)" })],
  async run(ctx) {
    const token = ctx.s("token").split("/").pop()!;
    await ctx.call("community_revoke_invite", { community_id: ctx.s("communityId"), token });
    return { communityId: ctx.s("communityId"), token, revoked: true };
  },
};

const revokeAll: OpDef = {
  value: "revokeAll",
  name: "Revoke All",
  action: "Revoke all invite links",
  methods: ["community_revoke_all_invites"],
  properties: [communityRLC()],
  async run(ctx) {
    await ctx.call("community_revoke_all_invites", { community_id: ctx.s("communityId") });
    return { communityId: ctx.s("communityId"), revoked: "all" };
  },
};

export const inviteResource: ResourceDef = { value: "invite", name: "Invite", ops: [create, getAll, revoke, revokeAll] };
