import type { ICredentialType, INodeProperties } from "n8n-workflow";

/** A Vector bot account. The bot runs inside n8n, so there is no API URL: just its key. */
export class VectorBotApi implements ICredentialType {
  name = "vectorBotApi";
  displayName = "Vector Bot API";
  documentationUrl = "https://github.com/lucky-edgelord/vector-sdk-n8n#credentials";
  icon = "file:vector.svg" as const;
  properties: INodeProperties[] = [
    {
      displayName: "Log In With",
      name: "loginWith",
      type: "options",
      options: [
        { name: "Secret Key (nsec)", value: "nsec" },
        { name: "Recovery Phrase", value: "mnemonic" },
      ],
      default: "nsec",
    },
    {
      displayName: "Secret Key",
      name: "secretKey",
      type: "string",
      typeOptions: { password: true },
      default: "",
      placeholder: "nsec1…",
      description: "The bot's private key. Make a new one for each bot, never use your personal key.",
      displayOptions: { show: { loginWith: ["nsec"] } },
    },
    {
      displayName: "Recovery Phrase",
      name: "mnemonic",
      type: "string",
      typeOptions: { password: true },
      default: "",
      description: "The 12 or 24 word BIP-39 phrase for the bot's account",
      displayOptions: { show: { loginWith: ["mnemonic"] } },
    },
    {
      displayName: "Key Store Password",
      name: "password",
      type: "string",
      typeOptions: { password: true },
      default: "",
      description: "Optional. Encrypts the key saved in the bot's data folder.",
    },
    {
      displayName: "Community Invites",
      name: "invitePolicy",
      type: "options",
      options: [
        { name: "Accept Manually", value: "manual", description: "Invites arrive as trigger events; accept them with the Community node" },
        { name: "Accept All", value: "public", description: "The bot joins every community it is invited to" },
      ],
      default: "manual",
    },
    {
      displayName: "Only Accept From",
      name: "whitelist",
      type: "string",
      default: "",
      placeholder: "npub1…, npub1…",
      description: "Optional. Only take invites and DMs from these npubs (comma or space separated).",
    },
    {
      displayName: "Data Folder",
      name: "dataDir",
      type: "string",
      default: "",
      placeholder: "~/.n8n/vector/<id>",
      description:
        "Optional. Where the bot keeps its database. Leave empty for a folder under the n8n user folder. Each bot needs its own folder.",
    },
  ];
}
