/** Turn the SDK's JSON into flat, predictable n8n items. Every item keeps the original under `raw`. */
import type { IDataObject } from "n8n-workflow";
import type { NativeBot } from "vector-sdk-js";

const iso = (at: unknown): string | null => {
  const n = Number(at);
  if (!Number.isFinite(n) || n <= 0) return null;
  return new Date(n < 1e12 ? n * 1000 : n).toISOString();
};

export function attachment(a: any): IDataObject {
  return {
    id: a.id,
    name: a.name || `${a.id}.${a.extension}`,
    extension: a.extension,
    size: a.size,
    url: a.url,
    width: a.img_meta?.width ?? null,
    height: a.img_meta?.height ?? null,
    miniAppTopic: a.webxdc_topic ?? null,
    raw: a,
  };
}

/**
 * A message, from an incoming event (`{chat_id, author, community_id, message}`) or a stored one (`{id, content, …}`).
 * `chatId` is passed for stored messages, which don't carry it.
 */
export function message(m: any, chatId?: string): IDataObject {
  const inner = m?.message && typeof m.message === "object" ? m.message : m;
  const chat = m?.chat_id ?? chatId ?? null;
  const author = m?.author ?? inner?.npub ?? null;
  const isDM = typeof m?.is_group === "boolean" ? !m.is_group : typeof chat === "string" && chat.startsWith("npub1");
  return {
    id: inner?.id,
    content: inner?.content ?? "",
    chatId: chat,
    channelId: isDM ? null : chat,
    communityId: m?.community_id ?? null,
    isDM,
    author,
    mine: !!inner?.mine,
    replyTo: inner?.replied_to || null,
    replyToAuthor: inner?.replied_to_npub ?? null,
    replyToContent: inner?.replied_to_content ?? null,
    attachments: (inner?.attachments ?? []).map(attachment),
    reactions: (inner?.reactions ?? []).map((r: any) => ({ emoji: r.emoji, author: r.author_id, emojiUrl: r.emoji_url ?? null })),
    edited: !!inner?.edited,
    createdAt: iso(inner?.at),
    expiresAt: iso(inner?.expiration),
    raw: m,
  };
}

/** Add display names for npub fields, from the bot's local profile cache. */
export async function withNames(bot: NativeBot, item: IDataObject, fields = ["author"]): Promise<IDataObject> {
  for (const f of fields) {
    const npub = item[f];
    if (typeof npub !== "string" || !npub.startsWith("npub1")) continue;
    item[`${f}Name`] = await displayName(bot, npub);
  }
  return item;
}

export async function displayName(bot: NativeBot, npub: string): Promise<string | null> {
  const r = await bot.call("cached_profile", { npub }, null).catch(() => null);
  const p = r?.value;
  return p?.display_name || p?.name || p?.nickname || null;
}

export function profile(npub: string, p: any): IDataObject {
  return {
    npub,
    name: p?.name ?? null,
    displayName: p?.display_name ?? p?.name ?? null,
    about: p?.about ?? null,
    avatar: p?.avatar ?? p?.picture ?? null,
    banner: p?.banner ?? null,
    status: p?.status?.title ?? p?.status ?? null,
    nip05: p?.nip05 ?? null,
    raw: p ?? null,
  };
}

/** A trigger event from the native event JSON, flattened. */
export function event(ev: any): IDataObject {
  switch (ev?.type) {
    case "message":
      return { event: "message", ...message(ev.message) };
    case "command":
      return { event: "command", command: ev.name, args: ev.args ?? {}, ...message(ev.message) };
    case "reaction_add":
      return {
        event: "reactionAdd",
        chatId: ev.chat_id,
        messageId: ev.message?.id ?? ev.reaction?.reference_id,
        emoji: ev.reaction?.emoji,
        emojiUrl: ev.reaction?.emoji_url ?? null,
        author: ev.reaction?.author_id,
        message: ev.message ? message(ev.message, ev.chat_id) : null,
        at: iso(ev.at),
        raw: ev,
      };
    case "reaction_remove":
      return { event: "reactionRemove", chatId: ev.chat_id, messageId: ev.message?.id, reactionId: ev.reaction_id, author: ev.by, at: iso(ev.at), raw: ev };
    case "message_edit":
      return { event: "messageUpdate", ...message(ev.message, ev.chat_id), at: iso(ev.at) };
    case "message_delete":
      return { event: "messageDelete", chatId: ev.chat_id, messageId: ev.message_id, deletedBy: ev.by, moderated: !!ev.moderated, at: iso(ev.at), raw: ev };
    case "member_join":
      return {
        event: "memberJoin",
        communityId: ev.community_id,
        channelId: ev.channel_id ?? null,
        npub: ev.npub,
        invitedBy: ev.invited_by ?? null,
        inviteLabel: ev.invite_label ?? null,
        raw: ev,
      };
    case "member_remove":
      return { event: "memberLeave", communityId: ev.community_id, channelId: ev.channel_id ?? null, npub: ev.npub, raw: ev };
    case "typing":
      return { event: "typing", chatId: ev.chat_id, npub: ev.npub, until: iso(ev.until), raw: ev };
    case "community_change":
      return { event: "communityChange", communityId: ev.community_id, change: ev.change, raw: ev };
    case "community_dissolve":
      return { event: "communityDissolve", communityId: ev.community_id, raw: ev };
    case "community_remove":
      return { event: "communityRemove", communityId: ev.community_id, raw: ev };
    case "community_invite":
      return { event: "communityInvite", communityId: ev.community_id, raw: ev };
    case "channel_keyed":
      return { event: "channelKeyed", communityId: ev.community_id, channelId: ev.channel_id, backfilled: ev.backfilled, raw: ev };
    case "xdc_session":
      return { event: "miniAppSession", app: ev.app, session: ev.session, raw: ev };
    case "xdc_presence":
      return { event: "miniAppPresence", chatId: ev.chat_id, topic: ev.topic, npub: ev.npub, online: !!ev.online, at: iso(ev.at), raw: ev };
    case "voice_presence":
      return { event: "voicePresence", channelId: ev.channel_id, raw: ev };
    case "ready":
      return { event: "ready", communities: ev.communities ?? [], raw: ev };
    case "disconnect":
      return { event: "disconnect", error: ev.error ?? null, raw: ev };
    default:
      return { event: ev?.type ?? "unknown", raw: ev };
  }
}
