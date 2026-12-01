import type { IDataObject, INodeExecutionData } from "n8n-workflow";
import { type Ctx, type OpDef, type ResourceDef, binaryProp, bool, num, options, str, voiceChannelRLC } from "./common";
import { isWav, voiceToWav, wavToVoice } from "../shared/audio";
import { tempFile } from "./user";

const handleField = () => num("handle", "Call Handle", 0, { required: true, description: "From a Join operation earlier in the workflow" });

async function join(ctx: Ctx): Promise<number> {
  const r = await ctx.call<{ call: number }>("channel_join_voice", { id: ctx.s("channelId") });
  return r.call;
}

/** Input audio → 48 kHz mono PCM. WAV and raw PCM need nothing; anything else uses ffmpeg. */
async function pcmOf(ctx: Ctx, prop: string): Promise<Buffer> {
  const { data, meta } = await ctx.binary(prop);
  if (isWav(data)) return wavToVoice(data);
  if (/\.(pcm|raw)$/i.test(meta.fileName ?? "") || meta.mimeType === "audio/L16") return data;
  const t = tempFile(data, meta.fileName ?? "audio");
  try {
    const r = await ctx.callRaw("voice_decode", { path: t.file });
    if (!r.bytes) throw new Error("decoder returned nothing");
    return r.bytes;
  } catch (e) {
    throw ctx.error(`Couldn't decode ${meta.fileName ?? "the audio"}`, `Use a WAV file, or install ffmpeg on the n8n host for other formats. (${(e as Error).message})`);
  } finally {
    t.done();
  }
}

const members: OpDef = {
  value: "getMembers",
  name: "Get Members",
  action: "Get who is in a voice channel",
  methods: ["channel_voice_members"],
  properties: [voiceChannelRLC()],
  async run(ctx) {
    const list = (await ctx.call<any[]>("channel_voice_members", { id: ctx.s("channelId") })) ?? [];
    return list.map((m) => (typeof m === "string" ? { npub: m } : m));
  },
};

const play: OpDef = {
  value: "play",
  name: "Play Audio",
  action: "Play audio in a voice channel",
  description: "Join, play a file (WAV, or anything ffmpeg reads), and leave",
  methods: ["channel_join_voice", "voice_say_and_wait", "voice_leave", "voice_decode"],
  properties: [
    voiceChannelRLC(),
    binaryProp(),
    bool("stay", "Stay Connected", false, { description: "Whether to stay in the channel afterwards (use the returned handle to leave)" }),
  ],
  async run(ctx) {
    const pcm = await pcmOf(ctx, ctx.s("binaryPropertyName"));
    const handle = await join(ctx);
    try {
      await ctx.call("voice_say_and_wait", { handle }, pcm);
    } finally {
      if (!ctx.p("stay", false)) await ctx.call("voice_leave", { handle }).catch(() => undefined);
    }
    return { channelId: ctx.s("channelId"), seconds: pcm.length / 2 / 48_000, handle: ctx.p("stay", false) ? handle : null };
  },
};

const record: OpDef = {
  value: "record",
  name: "Record",
  action: "Record a voice channel",
  description: "Join and record what people say for a while: one WAV item per thing said",
  methods: ["channel_join_voice", "voice_listen", "voice_set_muted", "voice_leave"],
  properties: [
    voiceChannelRLC(),
    num("seconds", "Duration (Seconds)", 30, { typeOptions: { minValue: 1 } }),
    str("binaryPropertyName", "Put Output File in Field", { default: "data", required: true }),
  ],
  async run(ctx) {
    const handle = await join(ctx);
    await ctx.call("voice_set_muted", { handle, on: true }).catch(() => undefined);
    const until = Date.now() + Number(ctx.p("seconds", 30)) * 1000;
    const out: INodeExecutionData[] = [];
    try {
      while (Date.now() < until) {
        const left = until - Date.now();
        const r = await Promise.race([ctx.callRaw("voice_listen", { handle }), new Promise<null>((res) => setTimeout(() => res(null), left))]);
        if (!r?.bytes) continue;
        const v = r.value as IDataObject;
        const n = out.length + 1;
        out.push(await ctx.fileItem({ npub: v.npub, seconds: r.bytes.length / 2 / 48_000, index: n }, voiceToWav(r.bytes), `speech-${n}.wav`, "audio/wav", ctx.p("binaryPropertyName", "data")));
      }
    } finally {
      await ctx.call("voice_leave", { handle }).catch(() => undefined);
    }
    return out.length ? out : [{ json: { channelId: ctx.s("channelId"), recorded: 0 } }];
  },
};

const joinOp: OpDef = {
  value: "join",
  name: "Join",
  action: "Join a voice channel",
  description: "Stay in a voice channel; later nodes use the returned handle",
  methods: ["channel_join_voice"],
  properties: [voiceChannelRLC()],
  async run(ctx) {
    return { channelId: ctx.s("channelId"), handle: await join(ctx) };
  },
};

const speak: OpDef = {
  value: "speak",
  name: "Speak",
  action: "Play audio on a joined call",
  methods: ["voice_say", "voice_say_and_wait", "voice_finished", "voice_decode"],
  properties: [handleField(), binaryProp(), bool("wait", "Wait Until Finished", true)],
  async run(ctx) {
    const handle = ctx.p<number>("handle");
    const pcm = await pcmOf(ctx, ctx.s("binaryPropertyName"));
    if (ctx.p("wait", true)) await ctx.call("voice_say_and_wait", { handle }, pcm);
    else await ctx.call("voice_say", { handle }, pcm);
    return { handle, seconds: pcm.length / 2 / 48_000, queued: !ctx.p("wait", true) };
  },
};

const listen: OpDef = {
  value: "listen",
  name: "Listen",
  action: "Wait for someone to speak on a joined call",
  methods: ["voice_listen"],
  properties: [handleField(), num("timeout", "Timeout (Seconds)", 60), str("binaryPropertyName", "Put Output File in Field", { default: "data", required: true })],
  async run(ctx) {
    const handle = ctx.p<number>("handle");
    const r = await Promise.race([ctx.callRaw("voice_listen", { handle }), new Promise<null>((res) => setTimeout(() => res(null), Number(ctx.p("timeout", 60)) * 1000))]);
    if (!r?.bytes) return { handle, heard: false };
    const v = r.value as IDataObject;
    return ctx.fileItem({ handle, heard: true, npub: v.npub, seconds: r.bytes.length / 2 / 48_000 }, voiceToWav(r.bytes), "speech.wav", "audio/wav", ctx.p("binaryPropertyName", "data"));
  },
};

const control: OpDef = {
  value: "control",
  name: "Control Call",
  action: "Mute, deafen, stop, wait, check or leave a call",
  methods: ["voice_set_muted", "voice_set_deafened", "voice_hush", "voice_finished", "voice_status", "voice_leave"],
  properties: [
    handleField(),
    options(
      "callAction",
      "Action",
      [
        { name: "Get Status", value: "status" },
        { name: "Mute", value: "mute" },
        { name: "Unmute", value: "unmute" },
        { name: "Deafen", value: "deafen" },
        { name: "Undeafen", value: "undeafen" },
        { name: "Stop Playing", value: "hush" },
        { name: "Wait Until Finished", value: "finished" },
        { name: "Leave", value: "leave" },
      ],
      "status",
    ),
  ],
  async run(ctx) {
    const handle = ctx.p<number>("handle");
    const action = ctx.p<string>("callAction", "status");
    const r = await ({
      status: () => ctx.call("voice_status", { handle }),
      mute: () => ctx.call("voice_set_muted", { handle, on: true }),
      unmute: () => ctx.call("voice_set_muted", { handle, on: false }),
      deafen: () => ctx.call("voice_set_deafened", { handle, on: true }),
      undeafen: () => ctx.call("voice_set_deafened", { handle, on: false }),
      hush: () => ctx.call("voice_hush", { handle }),
      finished: () => ctx.call("voice_finished", { handle }),
      leave: () => ctx.call("voice_leave", { handle }),
    } as Record<string, () => Promise<any>>)[action]!();
    return { handle, action, ...(r && typeof r === "object" ? r : {}) };
  },
};

const tone: OpDef = {
  value: "tone",
  name: "Make Tone",
  action: "Generate a tone as a WAV file",
  methods: ["voice_tone"],
  properties: [num("hz", "Frequency (Hz)", 440), num("ms", "Length (ms)", 500), str("binaryPropertyName", "Put Output File in Field", { default: "data", required: true })],
  async run(ctx) {
    const r = await ctx.callRaw("voice_tone", { hz: ctx.p("hz", 440), ms: ctx.p("ms", 500) });
    return ctx.fileItem({ hz: ctx.p("hz", 440), ms: ctx.p("ms", 500) }, voiceToWav(r.bytes ?? Buffer.alloc(0)), "tone.wav", "audio/wav", ctx.p("binaryPropertyName", "data"));
  },
};

const level: OpDef = {
  value: "level",
  name: "Measure Loudness",
  action: "Measure how loud an audio file is",
  methods: ["voice_level"],
  properties: [binaryProp()],
  async run(ctx) {
    const pcm = await pcmOf(ctx, ctx.s("binaryPropertyName"));
    return { level: await ctx.call("voice_level", {}, pcm) };
  },
};

export const voiceResource: ResourceDef = { value: "voice", name: "Voice", ops: [members, play, record, joinOp, speak, listen, control, tone, level] };
