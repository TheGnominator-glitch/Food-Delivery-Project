// FR34, FR4, FR24, FR27: Foodie's only link to Discord (architecture diagram: "Discord API").
// Settings come from .env.local; DISCORD_API_URL is only set by the test suites, to point at a fake server.

const TIMEOUT_MS = 8000;
export const AUTHORIZE_URL = "https://discord.com/oauth2/authorize";
// identify: who the user is; guilds.join: lets the bot add them to the Foodie server, so it can message them
export const SCOPES = "identify guilds.join";

export interface DiscordConfig {
  apiUrl: string;
  clientId: string;
  clientSecret: string;
  botToken: string;
  guildId: string;
  redirectUri: string;
}

// The Discord settings, or null if any is missing (the app then keeps working, without Discord: FR35)
export function discordConfig(): DiscordConfig | null {
  const env = process.env;
  const config = {
    apiUrl: (env.DISCORD_API_URL || "https://discord.com/api/v10").replace(/\/+$/, ""),
    clientId: env.DISCORD_CLIENT_ID ?? "",
    clientSecret: env.DISCORD_CLIENT_SECRET ?? "",
    botToken: env.DISCORD_BOT_TOKEN ?? "",
    guildId: env.DISCORD_GUILD_ID ?? "",
    redirectUri: env.DISCORD_REDIRECT_URI ?? "",
  };
  const complete = config.clientId && config.clientSecret && config.botToken && config.guildId && config.redirectUri;
  return complete ? config : null;
}

// A Discord request that fails is reported with its status and Discord's own error code, if any
export class DiscordError extends Error {
  constructor(public status: number, public code: number | null, message: string) {
    super(message);
  }
}

// Every call to Discord goes through here (exported so the white-box suite can reach each of its paths)
export async function request(url: string, init: RequestInit): Promise<unknown> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    // not JSON: keep the status only
  }
  if (!res.ok) {
    const body = (data ?? {}) as { code?: unknown; message?: unknown };
    const code = typeof body.code === "number" ? body.code : null;
    throw new DiscordError(res.status, code, `Discord answered ${res.status}${code ? ` (code ${code})` : ""}`);
  }
  return data;
}

// FR34 (Connect Discord): the page Discord shows to ask the user's permission; state guards the callback
export function authorizeUrl(config: DiscordConfig, state: string): string {
  const query = new URLSearchParams({
    response_type: "code",
    client_id: config.clientId,
    scope: SCOPES,
    redirect_uri: config.redirectUri,
    state,
    prompt: "consent",
  });
  return `${AUTHORIZE_URL}?${query}`;
}

// FR34: trade the one-time code from the callback for the user's access token
export async function exchangeCode(config: DiscordConfig, code: string): Promise<string> {
  const data = (await request(`${config.apiUrl}/oauth2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: config.redirectUri,
      client_id: config.clientId,
      client_secret: config.clientSecret,
    }),
  })) as { access_token?: unknown };
  if (typeof data?.access_token !== "string") throw new DiscordError(502, null, "Discord sent no access token");
  return data.access_token;
}

// FR34: who signed in on Discord (their ID and username), read with their access token
export async function fetchDiscordUser(config: DiscordConfig, accessToken: string): Promise<{ id: string; username: string }> {
  const data = (await request(`${config.apiUrl}/users/@me`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  })) as { id?: unknown; username?: unknown };
  if (typeof data?.id !== "string" || !/^\d{1,20}$/.test(data.id)) throw new DiscordError(502, null, "Discord sent no user id");
  return { id: data.id, username: typeof data.username === "string" ? data.username.slice(0, 100) : "" };
}

// FR34: put the user in the Foodie server (a bot can only message people who share a server with it).
// Discord answers 201 when it added them and 204 when they were already a member; both are fine.
export async function addToServer(config: DiscordConfig, discordUserId: string, accessToken: string): Promise<void> {
  await request(`${config.apiUrl}/guilds/${config.guildId}/members/${discordUserId}`, {
    method: "PUT",
    headers: { Authorization: `Bot ${config.botToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ access_token: accessToken }),
  });
}

// FR4, FR24, FR27: send one direct message from the bot: open (or reuse) the DM channel, then post to it
export async function sendDirectMessage(config: DiscordConfig, discordUserId: string, content: string): Promise<void> {
  if (!/^\d{1,20}$/.test(discordUserId)) throw new DiscordError(400, null, "Not a Discord user id");
  const headers = { Authorization: `Bot ${config.botToken}`, "Content-Type": "application/json" };
  const channel = (await request(`${config.apiUrl}/users/@me/channels`, {
    method: "POST",
    headers,
    body: JSON.stringify({ recipient_id: discordUserId }),
  })) as { id?: unknown };
  // The channel id goes into a URL path, so only digits are accepted
  if (typeof channel?.id !== "string" || !/^\d{1,20}$/.test(channel.id)) throw new DiscordError(502, null, "Discord sent no channel id");
  await request(`${config.apiUrl}/channels/${channel.id}/messages`, {
    method: "POST",
    headers,
    body: JSON.stringify({ content, allowed_mentions: { parse: [] } }),
  });
}
