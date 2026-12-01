# n8n-nodes-vector

**n8n nodes for [Vector](https://vectorapp.io) messenger.** Everything n8n's Discord node does, for Vector
communities, plus the rest of the Vector SDK and a trigger for every event. Built on
[vector-sdk-js](https://github.com/lucky-edgelord/vector-sdk-js), which wraps the official Rust `vector_sdk`.

Unofficial and community-maintained. Not affiliated with Vector, Discord or n8n.

## Install

In n8n: **Settings → Community Nodes → Install**, and enter `n8n-nodes-vector`.

Or with npm in a self-hosted n8n: `cd ~/.n8n/nodes && npm install n8n-nodes-vector`, then restart n8n.

The Vector SDK is native code. npm picks a prebuilt build for your platform (Linux x64/arm64 including Alpine,
which n8n's Docker image uses, macOS, and Windows x64), so nothing needs compiling. Requires Node 22.5 or newer.

## Nodes

- **Vector**: actions. Works as an AI Agent tool too.
- **Vector Trigger**: starts a workflow on Vector events.

### Vector node

| Resource | Operations |
| --- | --- |
| Message | Send, Send and Wait for Response, Get, Get Many, Edit, Delete, React, Remove Reaction, Pin, Unpin, Get Pinned, Hide, Show Typing, Download Attachments, Find by File |
| Channel | Create, Get, Get Many, Update, Delete, Get Permission Overwrites, Set Permission Overwrite, Clear Permission Overwrite, Sync Permissions, Get Member Permissions, Grant Access, Revoke Access, Get Members, Fetch History |
| Category | Create, Get, Get Many, Get Channels, Rename, Move, Set Permission Overwrite, Delete |
| Member | Get Many, Get, Add Role, Remove Role, Set Roles, Set Nickname, Timeout, Remove Timeout, Kick, Ban, Unban, Ban Many, Unban Many, Get Banned, Make Admin, Remove Admin, Check Permission, Invite |
| Role | Create, Get, Get Many, Update, Delete, Get Members, Reorder |
| Community | Get, Get Many, Create, Update, Get/Set Icon, Get/Set Banner, Join, Preview Invite Link, Get Pending Invites, Accept Invite, Get Audit Log, Manage Relays, Raid Protection, Repair, Leave, Dissolve |
| Invite | Create Link, Get Many, Revoke, Revoke All |
| User | Get Profile, Block, Unblock, Get Blocked, Set Private Nickname |
| Bot | Get Info, Update Profile, Set Status, Upload Image, Sync DMs, Generate New Key |
| Emoji | Get Many, Get Packs, Subscribe to Pack, Unsubscribe From Pack |
| Voice | Get Members, Play Audio, Record, Join, Speak, Listen, Control Call, Make Tone, Measure Loudness |
| Mini App | Send, Get, Join Session, Send to Session, Receive From Session, Get Peers, Leave Session, Send Once |
| Webhook | Send, Get/Edit/Delete Message, Get, Update, Delete (no bot needed) |
| Advanced | Call SDK Method: any `vector_sdk` method by name, with JSON arguments |

Every method of the SDK is reachable from an operation; a test checks this against the SDK's method list.

**Messages** take Markdown, `:emoji:` shortcodes, embeds, files and buttons. Vector shows a button as a reaction
under the message; when someone taps it, a Vector Trigger set to **Button Clicked** fires with the button's ID.

**Send and Wait for Response** works like the Discord node's: approval (approve, or approve and decline), free
text, or a custom form. People can answer right in Vector, by reacting ✅/❌ or by replying to the message, or
through the link in it. The links open a confirm page first, so a chat app fetching a link preview can't answer
by itself.

**Voice** plays WAV files with no extra software. Other formats need `ffmpeg` on the n8n host. Recordings come
out as one WAV item per thing said.

**Mini Apps**: send `.xdc` apps, read their manifest, and join a live session to send and receive realtime data.
A Vector Trigger can host an app: when someone opens it, the bot joins and every message becomes an event.

### Vector Trigger

Message, Slash Command, Button Clicked, Message Edited, Message Deleted, Reaction Added/Removed, Member
Joined/Left (with the invite they used), Community Invite (optionally accepted automatically), Community
Changed/Removed/Dissolved, Channel Ready, Typing, Voice Activity, Mini App Session/Data/Presence, and Connection
Lost.

Filters: anywhere / communities / DMs, community and channel IDs, authors, "starts with", "contains", mentions of
the bot, emoji, button IDs. Options: download attachments into binary fields, add display names, include the raw
SDK event.

Slash commands are set on the trigger (name, description and arguments). They stay registered until n8n
restarts.

## Credentials

**Vector Bot API**: the bot's secret key (`nsec1…`) or recovery phrase. Make a separate account for each bot;
never use your personal key. Optional: a key store password, which invites to accept, an allow list of npubs,
and a data folder.

The bot runs *inside* n8n. The first Vector node that uses a credential starts it (connecting takes a few
seconds), and every later node and trigger reuses it. Its database lives in `~/.n8n/vector/<id>` unless you set a
data folder.

**Vector Webhook**: a Discord-compatible webhook URL from vector-sdk-js's webhook server (`vector-webhooks`) or a
bot built on it. Posting through it needs no bot in n8n.

## Limits

- **One bot account per n8n process.** The Vector core keeps process-wide state, so a second credential with a
  different key is refused with a clear error. Run another n8n instance for another bot.
- **Queue mode:** every worker would start its own copy of the bot. Run Vector workflows on one instance (regular
  mode), or give each worker its own bot.
- Answers given in Vector to a "Send and Wait" message are watched by the running bot and saved in its data
  folder, so they still count after a restart once any Vector node starts the bot again.

## Development

```sh
npm install
npm run build      # compiles to dist/
npm test           # offline tests against a fake Vector bot
```

The icon is a placeholder; swap `nodes/Vector/vector.svg` for the official Vector mark if you have the rights to it.

## License

MIT
