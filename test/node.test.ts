import { test, beforeEach, after } from "node:test";
import * as assert from "node:assert/strict";
import { ALL_RESOURCES, Vector, findOp } from "../nodes/Vector/Vector.node";
import { VectorTrigger } from "../nodes/Vector/VectorTrigger.node";
import { stopAll } from "../nodes/Vector/shared/pool";
import { pending, setPost } from "../nodes/Vector/shared/waiting";
import { sendAndWaitWebhook } from "../nodes/Vector/actions/sendAndWait";
import { fromBits, toBits } from "../nodes/Vector/actions/common";
import { parseWav, voiceToWav, wavToVoice } from "../nodes/Vector/shared/audio";
import { ALICE, BOT, CHANNEL, COMMUNITY, type FakeBot, execContext, install, messageEvent, rl, tick, triggerContext } from "./fake";
// eslint-disable-next-line @typescript-eslint/no-require-imports
const NATIVE: string[] = require("../../test/native-methods.json");

let bot: FakeBot;
beforeEach(async () => {
  await stopAll();
  bot = install();
});
after(() => stopAll());

async function run(params: Record<string, unknown>, opts: Parameters<typeof execContext>[1] = {}) {
  const ctx = execContext({ authentication: "bot", ...params }, opts);
  const out = await new Vector().execute.call(ctx);
  return { out: out[0], ctx };
}

// ---- description ------------------------------------------------------------------------------------------------

test("every vector_sdk method is reachable from an operation", () => {
  const used = new Set(ALL_RESOURCES.flatMap((r) => r.ops.flatMap((o) => o.methods)));
  // Used by vector-sdk-js itself (login, event loop, DM resolution) rather than by an operation.
  const internal = new Set(["channel_kind", "channel_send_file"]);
  const missing = NATIVE.filter((m) => !used.has(m) && !internal.has(m));
  assert.deepEqual(missing, [], `methods with no operation: ${missing.join(", ")}`);
  assert.ok(used.has("*"), "Advanced → Call SDK Method reaches anything new");
});

test("operations are unique and every one is wired into the node", () => {
  const d = new Vector().description;
  for (const r of ALL_RESOURCES) {
    const values = r.ops.map((o) => o.value);
    assert.equal(new Set(values).size, values.length, `duplicate op in ${r.value}`);
    const opProp = d.properties.find((p) => p.name === "operation" && (p.displayOptions?.show?.resource as string[])?.[0] === r.value);
    assert.ok(opProp, `no operation menu for ${r.value}`);
    for (const o of r.ops) assert.ok(findOp(r.value, o.value));
  }
  // Discord node parity
  for (const [r, ops] of Object.entries({
    message: ["send", "sendAndWait", "get", "getAll", "react", "deleteMessage"],
    channel: ["create", "get", "getAll", "update", "deleteChannel"],
    member: ["getAll", "roleAdd", "roleRemove", "kick", "ban", "unban", "timeout"],
    webhook: ["send"],
  })) {
    for (const o of ops) assert.ok(findOp(r, o), `missing Discord-parity op ${r} → ${o}`);
  }
  assert.equal(d.usableAsTool, true);
});

test("permission names and bits round-trip", () => {
  assert.equal(toBits(["KickMembers", "Ban Members"]), 8 + 16);
  assert.deepEqual(fromBits(24), ["KickMembers", "BanMembers"]);
  assert.equal(toBits("40"), 40);
  assert.throws(() => toBits(["Fly"]), /Unknown permission/);
});

// ---- actions ----------------------------------------------------------------------------------------------------

test("send a message with an embed and a button", async () => {
  const { out } = await run({
    resource: "message",
    operation: "send",
    sendTo: "channel",
    channelId: rl(CHANNEL),
    content: "hello",
    embeds: { values: [{ inputMethod: "fields", title: "Build", description: "passed", color: "#00ff00" }] },
    buttons: { values: [{ label: "OK", emoji: "👍", customId: "ok" }] },
  });
  const sends = bot.called("channel_send");
  assert.equal(sends.length, 1);
  assert.equal(sends[0].id, CHANNEL);
  assert.match(sends[0].text, /hello/);
  assert.match(sends[0].text, /Build/);
  assert.ok(bot.called("channel_react").some((a) => a.emoji === "👍"), "button rendered as a reaction");
  assert.equal(out[0].json.sent, true);
  assert.equal(out[0].json.channelId, CHANNEL);
});

test("a DM goes to the npub", async () => {
  await run({ resource: "message", operation: "send", sendTo: "user", userId: rl(ALICE, "npub"), content: "hi" });
  assert.equal(bot.called("channel_send")[0].id, ALICE);
});

test("member timeout converts the unit to seconds", async () => {
  await run({ resource: "member", operation: "timeout", communityId: rl(COMMUNITY), npub: rl(ALICE), duration: 2, unit: "hours" });
  assert.deepEqual(bot.called("member_timeout")[0], { community_id: COMMUNITY, npub: ALICE, seconds: 7200 });
});

test("role create sends the permission bits and color", async () => {
  const { out } = await run({
    resource: "role",
    operation: "create",
    communityId: rl(COMMUNITY),
    name: "Helper",
    options: { permissions: ["ManageMessages", "PinMessages"], color: "#336699" },
  });
  const args = bot.called("community_create_role")[0];
  assert.equal(args.permissions, 2 ** 5 + 2 ** 11);
  assert.equal(args.color, 0x336699);
  assert.equal(out[0].json.id, "r2");
});

test("channel update makes one call per changed field", async () => {
  await run({ resource: "channel", operation: "update", channelId: rl(CHANNEL), updateFields: { name: "news", readOnly: true } });
  assert.deepEqual(bot.called("channel_rename")[0], { id: CHANNEL, name: "news" });
  assert.deepEqual(bot.called("channel_set_read_only")[0], { id: CHANNEL, read_only: true });
  assert.equal(bot.called("channel_set_topic").length, 0);
});

test("outputs drop the SDK's raw JSON except in Advanced", async () => {
  bot.handlers.message = () => messageEvent("stored").message;
  const { out } = await run({ resource: "message", operation: "get", messageId: "in1" });
  assert.equal(out[0].json.content, "stored");
  assert.equal(out[0].json.authorName, "alice");
  assert.equal("raw" in out[0].json, false);
  const adv = await run({ resource: "advanced", operation: "call", method: "community_name", args: JSON.stringify({ community_id: COMMUNITY }) });
  assert.equal(adv.out[0].json.result, "Test Community");
});

test("dissolve refuses without the confirmation", async () => {
  await assert.rejects(run({ resource: "community", operation: "dissolve", communityId: rl(COMMUNITY), confirm: false }), /confirmation/);
  assert.equal(bot.called("community_dissolve").length, 0);
});

test("voice play converts WAV to 48 kHz mono and leaves", async () => {
  const pcm = Buffer.alloc(4800 * 2); // 0.1 s at 48 kHz
  const stereo22k = voiceToWav(Buffer.alloc(2205 * 4), 22050, 2);
  const { out } = await run({ resource: "voice", operation: "play", channelId: rl("e".repeat(64)), binaryPropertyName: "data" }, { binary: { data: stereo22k } });
  const said = bot.calls.find((c) => c.method === "voice_say_and_wait")!;
  assert.equal(said.args.handle, 7);
  assert.ok(Math.abs(said.data!.length - pcm.length) <= 4, `got ${said.data!.length} bytes`);
  assert.equal(bot.called("voice_leave").length, 1);
  assert.equal(out[0].json.handle, null);
});

test("webhook send needs no bot", async () => {
  const { out, ctx } = await run({ authentication: "webhook", resource: "webhook", operation: "send", content: "deploy done", options: { username: "CI" } });
  assert.equal(bot.calls.length, 0);
  assert.equal(ctx.state.http[0].url, "https://hooks.test/api/webhooks/1/tok");
  assert.equal(ctx.state.http[0].body.username, "CI");
  assert.equal(out[0].json.id, "w1");
});

// ---- send and wait ----------------------------------------------------------------------------------------------

test("send and wait: a ✅ reaction in Vector resumes the execution", async () => {
  const posted: { url: string; body: any }[] = [];
  setPost(async (url, body) => void posted.push({ url, body }));
  const { out, ctx } = await run({
    resource: "message",
    operation: "sendAndWait",
    sendTo: "channel",
    channelId: rl(CHANNEL),
    message: "Deploy to prod?",
    responseType: "approval",
    approvalOptions: { values: { approvalType: "double" } },
    options: {},
  });
  assert.ok(ctx.state.waited, "execution paused");
  assert.deepEqual(out, [{ json: {} }]);
  const text = bot.called("channel_send")[0].text as string;
  assert.match(text, /Deploy to prod\?/);
  assert.match(text, /React ✅ to approve or ❌ to decline/);
  assert.match(text, /approved=true&signature=sig/);
  const reacted = bot.called("channel_react").map((a) => a.emoji);
  assert.deepEqual(reacted, ["✅", "❌"]);

  const id = "m1";
  // the bot's own reaction doesn't count
  bot.push({ type: "reaction_add", chat_id: CHANNEL, message: { id }, reaction: { emoji: "✅", author_id: BOT, reference_id: id } });
  await tick();
  assert.equal(posted.length, 0);
  bot.push({ type: "reaction_add", chat_id: CHANNEL, message: { id }, reaction: { emoji: "❌", author_id: ALICE, reference_id: id } });
  await tick();
  assert.equal(posted.length, 1);
  assert.match(posted[0].url, /approved=false/);
  assert.deepEqual(posted[0].body, { approved: false, by: ALICE, via: "vector" });
  assert.equal(pending(await getPooled()).length, 0, "answered, so no longer waiting");
});

async function getPooled() {
  const { getBot } = await import("../nodes/Vector/shared/pool");
  const { testDir, NSEC } = await import("./fake");
  return getBot({ secretKey: NSEC, dataDir: testDir() });
}

test("send and wait: a reply answers a free-text question", async () => {
  const posted: { url: string; body: any }[] = [];
  setPost(async (url, body) => void posted.push({ url, body }));
  await run({ resource: "message", operation: "sendAndWait", sendTo: "channel", channelId: rl(CHANNEL), message: "Release notes?", responseType: "freeText", options: {} });
  assert.match(bot.called("channel_send")[0].text, /Reply to this message/);
  bot.push(messageEvent("Fixed the login bug", ALICE, { replied_to: "m1" }));
  await tick();
  assert.equal(posted.length, 1);
  assert.deepEqual(posted[0].body, { text: "Fixed the login bug", by: ALICE, via: "vector" });
});

function webhookCtx(method: string, params: Record<string, unknown>, body: unknown = {}, query: Record<string, string> = { approved: "true" }) {
  const res: any = { headers: {} as Record<string, string>, sent: "", status: (s: number) => ((res.code = s), res), setHeader: (k: string, v: string) => (res.headers[k] = v), send: (s: string) => (res.sent = s) };
  return {
    res,
    ctx: {
      getRequestObject: () => ({ method, query, headers: {} }),
      getResponseObject: () => res,
      getNodeParameter: (n: string, fb: unknown) => (params[n] ?? fb) as any,
      getBodyData: () => body,
    } as any,
  };
}

test("send and wait webhook: GET only shows a page, POST records the answer", async () => {
  const get = webhookCtx("GET", { responseType: "approval" });
  const r = await sendAndWaitWebhook.call(get.ctx);
  assert.equal(r.noWebhookResponse, true);
  assert.match(get.res.sent, /<form method="post">/);
  assert.equal(r.workflowData, undefined, "a link preview fetch must not approve");

  const post = webhookCtx("POST", { responseType: "approval" }, { by: ALICE, via: "vector" }, { approved: "false" });
  const p = await sendAndWaitWebhook.call(post.ctx);
  const data = p.workflowData![0][0].json.data as any;
  assert.equal(data.approved, false);
  assert.equal(data.respondedBy, ALICE);
  assert.equal(data.via, "vector");

  const form = webhookCtx("POST", { responseType: "customForm", formFields: { values: [{ fieldLabel: "Size", fieldType: "number" }, { fieldLabel: "Agree", fieldType: "checkbox" }] } }, { "field-0": "3", "field-1": "true" });
  const f = await sendAndWaitWebhook.call(form.ctx);
  const fd = f.workflowData![0][0].json.data as any;
  assert.equal(fd.Size, 3);
  assert.equal(fd.Agree, true);
});

// ---- trigger ----------------------------------------------------------------------------------------------------

test("trigger emits messages that pass the filters", async () => {
  const ctx = triggerContext({ events: ["message"], filters: { prefix: "!" }, options: {} });
  const t = await new VectorTrigger().trigger.call(ctx);
  bot.push(messageEvent("hello"));
  bot.push(messageEvent("!ping"));
  bot.push(messageEvent("!mine", BOT));
  await tick(80);
  assert.equal(ctx.emitted.length, 1);
  const item = ctx.emitted[0][0][0].json;
  assert.equal(item.event, "message");
  assert.equal(item.content, "!ping");
  assert.equal(item.channelId, CHANNEL);
  assert.equal(item.communityId, COMMUNITY);
  assert.equal(item.authorName, "alice");
  await t.closeFunction!();
  bot.push(messageEvent("!after close"));
  await tick();
  assert.equal(ctx.emitted.length, 1, "no events after deactivation");
});

test("trigger: reactions, member joins, invites and slash commands", async () => {
  const ctx = triggerContext({
    events: ["reactionAdd", "memberJoin", "communityInvite", "command"],
    commands: { values: [{ name: "/Weather", description: "Forecast", args: '[{"name":"city","type":"string","required":true}]' }] },
    filters: { emoji: "🔥" },
    options: { acceptInvites: true },
  });
  await new VectorTrigger().trigger.call(ctx);
  assert.deepEqual(bot.commands.map((c) => c.name), ["weather"]);
  bot.push({ type: "reaction_add", chat_id: CHANNEL, message: { id: "x" }, reaction: { emoji: "👍", author_id: ALICE } });
  bot.push({ type: "reaction_add", chat_id: CHANNEL, message: { id: "x" }, reaction: { emoji: "🔥", author_id: ALICE } });
  bot.push({ type: "member_join", community_id: COMMUNITY, npub: ALICE, invite_label: "twitter" });
  bot.push({ type: "community_invite", community_id: "z".repeat(64) });
  bot.push({ type: "command", name: "weather", args: { city: "Oslo" }, message: messageEvent("/weather Oslo").message });
  await tick(80);
  const events = ctx.emitted.map((e: any) => e[0][0].json);
  assert.deepEqual(events.map((e: any) => e.event), ["reactionAdd", "memberJoin", "communityInvite", "command"]);
  assert.equal(events[1].inviteLabel, "twitter");
  assert.deepEqual(events[3].args, { city: "Oslo" });
  assert.equal(bot.called("accept_invite")[0].community_id, "z".repeat(64));
});

// ---- audio ------------------------------------------------------------------------------------------------------

test("WAV conversion keeps duration", () => {
  const src = voiceToWav(Buffer.alloc(44100 * 2 * 2), 44100, 2); // 1 s stereo 44.1 kHz
  const pcm = wavToVoice(src);
  assert.equal(pcm.length, 48000 * 2);
  const back = parseWav(voiceToWav(pcm));
  assert.equal(back.rate, 48000);
  assert.equal(back.channels, 1);
});

test("a second bot account in the same process is refused clearly", async () => {
  const { getBot } = await import("../nodes/Vector/shared/pool");
  const { testDir, NSEC } = await import("./fake");
  await getBot({ secretKey: NSEC, dataDir: testDir() });
  await assert.rejects(getBot({ secretKey: "nsec1" + "y".repeat(58), dataDir: testDir() }), /one Vector bot account/);
  // the same credential is fine
  await getBot({ secretKey: NSEC, dataDir: testDir() });
});
