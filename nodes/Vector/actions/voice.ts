import type { IDataObject, INodeExecutionData } from "n8n-workflow";
import { type Ctx, type OpDef, type ResourceDef, binaryProp, bool, num, options, str, voiceChannelRLC } from "./common";
import { isWav, voiceToWav, wavToStereo, wavToVoice } from "../shared/audio";
import { tempFile } from "./user";

/** Stereo and the Opus bitrate (music sounds best at 128 kbit/s or more; a call starts at 64). */
const soundProps = () => [
  bool("stereo", "Stereo", false, { description: "Whether to play a WAV file in stereo (other formats play in mono)" }),
  num("bitrate", "Bitrate (kbit/s)", 0, { description: "Opus bitrate for the call, up to 320. 0 keeps the call's current one (64 to start); 128 suits music" }),
];

/** Play `data` on the call, in stereo when asked and the file is a WAV. Returns seconds queued. */
async function sayOn(ctx: Ctx, handle: number, wait: boolean): Promise<number> {
  const kbps = Number(ctx.p("bitrate", 0));
  if (kbps > 0) await ctx.call("voice_set_bitrate", { handle, kbps });
  const { data } = await ctx.binary(ctx.s("binaryPropertyName"));
  if (ctx.p("stereo", false) && isWav(data)) {
    const pcm = wavToStereo(data);
    await ctx.call(wait ? "voice_say_stereo_and_wait" : "voice_say_stereo", { handle }, pcm);
    return pcm.length / 4 / 48_000;
  }
  const pcm = await pcmOf(ctx, ctx.s("binaryPropertyName"));
  await ctx.call(wait ? "voice_say_and_wait" : "voice_say", { handle }, pcm);
  return pcm.length / 2 / 48_000;
}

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
  methods: ["channel_join_voice", "voice_say_and_wait", "voice_say_stereo_and_wait", "voice_set_bitrate", "voice_leave", "voice_decode"],
  properties: [
    voiceChannelRLC(),
    binaryProp(),
    ...soundProps(),
    bool("stay", "Stay Connected", false, { description: "Whether to stay in the channel afterwards (use the returned handle to leave)" }),
  ],
  async run(ctx) {
    const handle = await join(ctx);
    let seconds = 0;
    try {
      seconds = await sayOn(ctx, handle, true);
    } finally {
      if (!ctx.p("stay", false)) await ctx.call("voice_leave", { handle }).catch(() => undefined);
    }
    return { channelId: ctx.s("channelId"), seconds, handle: ctx.p("stay", false) ? handle : null };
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
  methods: ["voice_say", "voice_say_and_wait", "voice_say_stereo", "voice_say_stereo_and_wait", "voice_set_bitrate", "voice_bitrate", "voice_finished", "voice_decode"],
  properties: [handleField(), binaryProp(), ...soundProps(), bool("wait", "Wait Until Finished", true)],
  async run(ctx) {
    const handle = ctx.p<number>("handle");
    const seconds = await sayOn(ctx, handle, ctx.p("wait", true));
    return { handle, seconds, bitrate: await ctx.call("voice_bitrate", { handle }).catch(() => null), queued: !ctx.p("wait", true) };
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

const playVideo: OpDef = {
  value: "playVideo",
  name: "Play Video",
  action: "Play a video in a voice channel",
  description: "Join and show a video, picture and sound, as the bot's camera (Bot TV). Needs ffmpeg",
  methods: ["channel_join_voice", "voice_play_video", "video_status", "video_stop", "voice_leave"],
  properties: [
    voiceChannelRLC(),
    str("source", "Video", { required: true, placeholder: "https://example.com/clip.mp4", description: "A file path, a link to a video file, or a stream (rtmp://, srt://, an HLS .m3u8)" }),
    bool("screen", "As Screen Share", false, { description: "Whether to share it as a screen (sharper text, fewer frames) instead of a camera" }),
    num("maxSeconds", "Stop After (Seconds)", 0, { description: "0 plays it to the end" }),
    bool("stay", "Stay Connected", false, { description: "Whether to stay in the channel afterwards (use the returned handle to leave)" }),
  ],
  async run(ctx) {
    const handle = await join(ctx);
    const r = await ctx.call<{ video: number }>("voice_play_video", { handle, source: ctx.s("source"), screen: ctx.p("screen", false) });
    const video = r.video;
    const until = Number(ctx.p("maxSeconds", 0)) > 0 ? Date.now() + Number(ctx.p("maxSeconds", 0)) * 1000 : Infinity;
    let status: any = { ended: false, frames_sent: 0 };
    try {
      while (Date.now() < until) {
        status = await ctx.call("video_status", { handle: video });
        if (status?.ended) break;
        await new Promise((res) => setTimeout(res, 1000));
      }
    } finally {
      await ctx.call("video_stop", { handle: video }).catch(() => undefined);
      if (!ctx.p("stay", false)) await ctx.call("voice_leave", { handle }).catch(() => undefined);
    }
    return { channelId: ctx.s("channelId"), framesSent: status?.frames_sent ?? 0, ended: !!status?.ended, handle: ctx.p("stay", false) ? handle : null };
  },
};

const showPicture: OpDef = {
  value: "showPicture",
  name: "Show Picture",
  action: "Show a picture as the bot's camera",
  description: "Hold an image (a PNG or JPEG from an earlier step, like a chart or a now-playing card) on the bot's camera",
  methods: ["voice_start_camera", "video_push", "video_stop"],
  properties: [
    handleField(),
    binaryProp(),
    num("seconds", "Show For (Seconds)", 30, { description: "How long to keep it up" }),
    bool("screen", "As Screen Share", false, { description: "Whether to share it as a screen (sharper text) instead of a camera" }),
  ],
  async run(ctx) {
    const handle = ctx.p<number>("handle");
    const { data } = await ctx.binary(ctx.s("binaryPropertyName"));
    const { width, height, rgba } = await toRgba(data);
    const cam = await ctx.call<{ video: number }>("voice_start_camera", { handle, width, height, screen: ctx.p("screen", false) });
    const until = Date.now() + Math.max(1, Number(ctx.p("seconds", 30))) * 1000;
    try {
      while (Date.now() < until) {
        await ctx.call("video_push", { handle: cam.video, format: "rgba" }, rgba);
        await new Promise((res) => setTimeout(res, 500)); // a still picture needs few frames
      }
    } finally {
      await ctx.call("video_stop", { handle: cam.video }).catch(() => undefined);
    }
    return { handle, width, height };
  },
};

/** Decode a PNG or JPEG to RGBA at even dimensions (what the camera takes), with ffmpeg. */
async function toRgba(img: Buffer): Promise<{ width: number; height: number; rgba: Buffer }> {
  const { execFile } = await import("node:child_process");
  const run = (args: string[], input?: Buffer) =>
    new Promise<Buffer>((res, rej) => {
      const p = execFile("ffmpeg", args, { encoding: "buffer", maxBuffer: 64 << 20 }, (e, out) => (e ? rej(e) : res(out as Buffer)));
      p.stdin?.end(input);
    });
  const probe = (await run(["-hide_banner", "-i", "pipe:0", "-f", "null", "-"], img).catch((e) => Buffer.from(String(e?.message ?? "")))).toString();
  const m = /, (\d+)x(\d+)/.exec(probe);
  let w = m ? Number(m[1]) : 640, h = m ? Number(m[2]) : 360;
  const scale = Math.min(1, 1280 / w, 720 / h);
  w = Math.max(2, Math.floor((w * scale) / 2) * 2);
  h = Math.max(2, Math.floor((h * scale) / 2) * 2);
  const rgba = await run(["-hide_banner", "-loglevel", "error", "-i", "pipe:0", "-vf", `scale=${w}:${h}`, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1"], img);
  return { width: w, height: h, rgba };
}

const visualizer: OpDef = {
  value: "visualizer",
  name: "Visualizer",
  action: "Show a music visualizer on a joined call",
  description: "A MilkDrop-style light show as the bot's camera, driven by whatever the call plays",
  methods: ["voice_start_visualizer", "visualizer_preset", "visualizer_stop", "visualizer_presets"],
  properties: [
    handleField(),
    options("visualizerAction", "Action", [
      { name: "Start", value: "start" },
      { name: "Next Look", value: "next" },
      { name: "Previous Look", value: "previous" },
      { name: "Set Look", value: "set" },
      { name: "Stop", value: "stop" },
      { name: "List Looks", value: "list" },
    ], "start"),
    str("preset", "Look", { placeholder: "Neon Bloom", description: "A look's name or number (for Start and Set Look)", displayOptions: { show: { visualizerAction: ["start", "set"] } } }),
  ],
  async run(ctx) {
    const handle = ctx.p<number>("handle");
    const action = ctx.s("visualizerAction");
    const preset = ctx.s("preset") || undefined;
    if (action === "list") return { looks: await ctx.call("visualizer_presets", {}) };
    if (action === "stop") {
      await ctx.call("visualizer_stop", { handle });
      return { handle, visualizer: null };
    }
    if (action === "start") return { handle, look: (await ctx.call<any>("voice_start_visualizer", { handle, preset }))?.preset };
    const args = action === "set" ? { handle, set: preset } : { handle, step: action };
    return { handle, look: await ctx.call("visualizer_preset", args) };
  },
};

export const voiceResource: ResourceDef = { value: "voice", name: "Voice", ops: [members, play, playVideo, record, joinOp, speak, visualizer, showPicture, listen, control, tone, level] };
