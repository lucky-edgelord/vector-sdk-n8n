/** Dropdown and list-search helpers for the editor, plus the credential test. They start the bot if needed. */
import type {
  ICredentialDataDecryptedObject,
  ICredentialsDecrypted,
  ICredentialTestFunctions,
  IDataObject,
  ILoadOptionsFunctions,
  INodeCredentialTestResult,
  INodeListSearchResult,
  INodePropertyOptions,
} from "n8n-workflow";
import { type BotCredentials, type PooledBot, checkCredentials, getBot } from "./pool";
import { displayName } from "./serialize";

export function botCredentials(c: ICredentialDataDecryptedObject): BotCredentials {
  const mnemonic = c.loginWith === "mnemonic";
  return {
    secretKey: mnemonic ? "" : String(c.secretKey ?? ""),
    mnemonic: mnemonic ? String(c.mnemonic ?? "") : "",
    password: String(c.password ?? ""),
    dataDir: String(c.dataDir ?? ""),
    invitePolicy: (c.invitePolicy as "manual" | "public") ?? "manual",
    whitelist: String(c.whitelist ?? ""),
  };
}

async function bot(fn: ILoadOptionsFunctions): Promise<PooledBot> {
  return getBot(botCredentials(await fn.getCredentials("vectorBotApi")));
}

async function call<T = any>(b: PooledBot, method: string, args: IDataObject = {}): Promise<T> {
  return (await b.native.call(method, args, null)).value as T;
}

const matches = (name: string, filter?: string) => !filter || name.toLowerCase().includes(filter.toLowerCase());

/** The community in play: the Community field, or the community of the Channel field. */
async function currentCommunity(fn: ILoadOptionsFunctions, b: PooledBot): Promise<string | null> {
  const get = (n: string) => {
    try {
      return fn.getCurrentNodeParameter(n, { extractValue: true }) as string | undefined;
    } catch {
      return undefined;
    }
  };
  const community = get("communityId");
  if (community) return community;
  const channel = get("channelId");
  if (channel) return (await call<string | null>(b, "channel_community", { id: channel }).catch(() => null)) ?? null;
  return null;
}

async function channels(fn: ILoadOptionsFunctions, filter: string | undefined, view?: string): Promise<INodeListSearchResult> {
  const b = await bot(fn);
  const results = [];
  for (const community of (await call<string[]>(b, "communities")) ?? []) {
    const cname = (await call<string>(b, "community_name", { community_id: community }).catch(() => null)) ?? community.slice(0, 8);
    for (const c of (await call<any[]>(b, "community_channel_infos", { community_id: community }).catch(() => [])) ?? []) {
      if (view && (c.view ?? "chat") !== view) continue;
      const name = `${cname} › #${c.name}`;
      if (matches(name, filter)) results.push({ name, value: c.channel_id });
    }
  }
  return { results };
}

export const listSearch = {
  async communitySearch(this: ILoadOptionsFunctions, filter?: string): Promise<INodeListSearchResult> {
    const b = await bot(this);
    const results = [];
    for (const id of (await call<string[]>(b, "communities")) ?? []) {
      const name = (await call<string>(b, "community_name", { community_id: id }).catch(() => null)) ?? id;
      if (matches(name, filter)) results.push({ name, value: id });
    }
    return { results };
  },
  async channelSearch(this: ILoadOptionsFunctions, filter?: string): Promise<INodeListSearchResult> {
    return channels(this, filter);
  },
  async voiceChannelSearch(this: ILoadOptionsFunctions, filter?: string): Promise<INodeListSearchResult> {
    return channels(this, filter, "voice");
  },
  async memberSearch(this: ILoadOptionsFunctions, filter?: string): Promise<INodeListSearchResult> {
    const b = await bot(this);
    const community = await currentCommunity(this, b);
    if (!community) return { results: [] };
    const results = [];
    for (const npub of (await call<string[]>(b, "community_members", { community_id: community })) ?? []) {
      const name = (await displayName(b.native, npub)) ?? npub.slice(0, 16) + "…";
      if (matches(`${name} ${npub}`, filter)) results.push({ name: `${name} (${npub.slice(0, 12)}…)`, value: npub });
    }
    return { results: results.sort((a, b) => a.name.localeCompare(b.name)) };
  },
  /** Everyone the bot shares a community with. */
  async userSearch(this: ILoadOptionsFunctions, filter?: string): Promise<INodeListSearchResult> {
    const b = await bot(this);
    const seen = new Set<string>();
    const results = [];
    for (const community of (await call<string[]>(b, "communities")) ?? []) {
      for (const npub of (await call<string[]>(b, "community_members", { community_id: community }).catch(() => [])) ?? []) {
        if (seen.has(npub) || npub === b.npub) continue;
        seen.add(npub);
        const name = (await displayName(b.native, npub)) ?? npub.slice(0, 16) + "…";
        if (matches(`${name} ${npub}`, filter)) results.push({ name: `${name} (${npub.slice(0, 12)}…)`, value: npub });
      }
    }
    return { results: results.sort((a, b) => a.name.localeCompare(b.name)) };
  },
};

export const loadOptions = {
  async getRoles(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
    const b = await bot(this);
    const community = await currentCommunity(this, b);
    if (!community) return [];
    const roles = (await call<any[]>(b, "community_roles", { community_id: community })) ?? [];
    return roles.map((r) => ({ name: r.name ?? r.id, value: r.id ?? r.role_id }));
  },
  async getCategories(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
    const b = await bot(this);
    const community = await currentCommunity(this, b);
    if (!community) return [];
    const cats = (await call<any[]>(b, "community_categories", { community_id: community })) ?? [];
    return cats.map((c) => ({ name: c.name ?? c.id, value: c.category_id ?? c.id }));
  },
};

export const credentialTest = {
  async vectorBotTest(this: ICredentialTestFunctions, credential: ICredentialsDecrypted): Promise<INodeCredentialTestResult> {
    const c = botCredentials(credential.data ?? {});
    const problem = checkCredentials(c);
    if (problem) return { status: "Error", message: problem };
    try {
      const b = await getBot(c);
      const communities = (await call<string[]>(b, "communities").catch(() => [])) ?? [];
      return { status: "OK", message: `Connected as ${b.npub} (in ${communities.length} communities)` };
    } catch (e) {
      return { status: "Error", message: (e as Error).message };
    }
  },
};
