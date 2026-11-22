// A fake Discord API for the notification suites, so they never reach the real Discord.
// It answers the five calls Foodie makes and records every request. How it answers depends on the ids:
//   OAuth code "user-<discordId>" -> that Discord user; any other code -> 400 invalid_grant
//   Discord id ending in 403 -> direct messages refused (403, code 50007, as when a user closed their DMs)
//   Discord id ending in 500 -> direct messages fail with a 500 and no body
//   Discord id ending in 777 -> joining the server refused (403, code 50013)
//   Discord id ending in 204 -> already a member of the server (204, no body)

import http from "http";
import type { AddressInfo } from "net";

export interface FakeRequest {
  method: string;
  path: string;
  auth: string;
  body: string;
}

export interface FakeDiscord {
  url: string;
  requests: FakeRequest[];
  // The direct messages delivered, in order: who to, and the JSON body posted
  messages: { to: string; body: { content?: string; allowed_mentions?: unknown } }[];
  // Milliseconds each direct message takes (to make overlapping senders observable)
  delayMs: number;
  close: () => Promise<void>;
}

export async function startFakeDiscord(): Promise<FakeDiscord> {
  const channels = new Map<string, string>(); // channel id -> Discord user id
  const fake = { requests: [] as FakeRequest[], messages: [] as FakeDiscord["messages"], delayMs: 0 };

  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", async () => {
      const path = req.url ?? "";
      const auth = String(req.headers.authorization ?? "");
      fake.requests.push({ method: req.method ?? "", path, auth, body });
      const reply = (status: number, data?: unknown) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(data === undefined ? "" : JSON.stringify(data));
      };

      if (req.method === "POST" && path === "/oauth2/token") {
        const code = new URLSearchParams(body).get("code") ?? "";
        if (!code.startsWith("user-")) return reply(400, { error: "invalid_grant" });
        return reply(200, { access_token: `tok-${code.slice(5)}`, token_type: "Bearer" });
      }
      if (req.method === "GET" && path === "/users/@me") {
        const id = auth.startsWith("Bearer tok-") ? auth.slice("Bearer tok-".length) : "";
        if (!id) return reply(401, { code: 0, message: "401: Unauthorized" });
        return reply(200, { id, username: `tst_${id.slice(-4)}` });
      }
      const join = path.match(/^\/guilds\/[^/]+\/members\/(\d+)$/);
      if (req.method === "PUT" && join) {
        if (join[1].endsWith("777")) return reply(403, { code: 50013, message: "Missing Permissions" });
        if (join[1].endsWith("204")) return reply(204);
        return reply(201, { user: { id: join[1] } });
      }
      if (req.method === "POST" && path === "/users/@me/channels") {
        const recipient = String(JSON.parse(body || "{}").recipient_id ?? "");
        const channelId = `7${recipient.slice(-17)}`;
        channels.set(channelId, recipient);
        return reply(200, { id: channelId, type: 1 });
      }
      const post = path.match(/^\/channels\/(\d+)\/messages$/);
      if (req.method === "POST" && post) {
        const to = channels.get(post[1]) ?? "";
        if (fake.delayMs) await new Promise((r) => setTimeout(r, fake.delayMs));
        if (to.endsWith("403")) return reply(403, { code: 50007, message: "Cannot send messages to this user" });
        if (to.endsWith("500")) return reply(500);
        fake.messages.push({ to, body: JSON.parse(body || "{}") });
        return reply(200, { id: String(fake.messages.length) });
      }
      reply(404, { code: 0, message: "404: Not Found" });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;

  return Object.assign(fake, {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }) as FakeDiscord;
}

// Points this process at the fake: every DISCORD_* setting is replaced, so the real secret and token are
// never sent anywhere (not even to the fake). Route handlers called in this process see the same values.
export function pointAtFakeDiscord(fake: FakeDiscord) {
  Object.assign(process.env, {
    DISCORD_API_URL: fake.url,
    DISCORD_CLIENT_ID: "test-client",
    DISCORD_CLIENT_SECRET: "test-secret",
    DISCORD_BOT_TOKEN: "test-bot-token",
    DISCORD_GUILD_ID: "123456789012345678",
    DISCORD_REDIRECT_URI: "http://localhost:3000/api/discord/callback",
  });
}
